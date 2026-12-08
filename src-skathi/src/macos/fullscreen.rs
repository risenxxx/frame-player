//! Fullscreen on macOS: one path for every way in, and the transition it takes (ui-port REPORT
//! sections 33 and 35).
//!
//! Every way in reaches the page's `toggleFullscreen`/`exitFullscreen` (chrome.svelte.ts): the
//! double-click, F, Esc, the player's menu item, and now also the green button and AppKit's own menu
//! item and shortcut, whose `toggleFullScreen:` (fullscreen.m) is handed to the page as the `fullscreen`
//! event. The page hides the interface and asks the stub, which asks Skathi; that call has no sender and
//! goes through.
//!
//! `FPUI_FS_ANIM`: `0` Skathi's fade through black (beta.5's default); `1` AppKit's animation both
//! ways with mpv's drawable held (child.rs `freeze`); `custom`, the default, the live window's frame
//! animated by us both ways through AppKit's custom-window hooks, with no snapshot, as bare mpv does
//! (`FPUI_FS_EXIT=system`: AppKit's way out). The ~1 s holds once blamed on our way out came from the
//! measurement's own screen grabs (REPORT s36).

use std::ffi::{c_char, c_int, c_void, CStr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use objc2::runtime::AnyObject;
use objc2::{class, msg_send};

use crate::sys::on_main;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Fade,
    System,
    Custom,
}

pub fn mode() -> Mode {
    static MODE: OnceLock<Mode> = OnceLock::new();
    *MODE.get_or_init(|| match std::env::var("FPUI_FS_ANIM").as_deref() {
        Ok("0") => Mode::Fade,
        Ok("1") => Mode::System,
        Ok("custom") => Mode::Custom,
        _ => DEFAULT,
    })
}

/// What an installed beta does.
const DEFAULT: Mode = Mode::Custom;

/// Where fullscreen happens. `FPUI_FULLSCREEN=native`: a fullscreen Space of the window's own, macOS'
/// way; `window`: the window fills the screen in the Space it is in (fullscreen.m, "without a Space"),
/// which is what the picture does not freeze for. Unset: the viewer's setting (`set_space`), whose
/// default is `window`. Needs a transition of ours (`mode` not the fade): the fade is Skathi's own
/// `setFullscreen`, which knows the Space only.
pub fn kind_env() -> Option<bool> {
    match std::env::var("FPUI_FULLSCREEN").as_deref() {
        Ok("native") => Some(true),
        Ok("window") => Some(false),
        _ => None,
    }
}

/// The setting: a Space or not, for the next way in (a window already fullscreen leaves the way it
/// came). The environment's word stands over it.
pub fn set_space(on: bool) {
    SPACE.store(on, Ordering::Relaxed);
    on_main(Duration::ZERO, || unsafe { fpui_fs_kind(c_int::from(!space())) });
}

static SPACE: AtomicBool = AtomicBool::new(false);

fn space() -> bool {
    kind_env().unwrap_or_else(|| SPACE.load(Ordering::Relaxed))
}

/// fullscreen.m's own transition (no Space, so no notification of AppKit's) tells live_resize.rs what
/// AppKit's notifications tell it: 0 will enter, 1 will exit, 2 did.
#[no_mangle]
extern "C" fn fpui_fs_phase(window: *mut c_void, phase: c_int) {
    match phase {
        0 | 1 => crate::live_resize::fs_will(window.cast(), phase == 0),
        _ => crate::live_resize::fs_did(window.cast()),
    }
}

extern "C" {
    fn object_getClass(obj: *const AnyObject) -> *const c_void;
    fn class_getName(cls: *const c_void) -> *const c_char;
    fn fpui_fs_install(window: *mut c_void, request: extern "C" fn(), step: extern "C" fn(), custom: c_int);
    fn fpui_fs_want(on: c_int);
    fn fpui_fs_target() -> c_int;
    fn fpui_fs_busy() -> c_int;
    fn fpui_fs_owns_size() -> c_int;
    fn fpui_fs_kind(window: c_int);
    fn fpui_fs_on_bar(event: extern "C" fn(c_int));
    fn fpui_fs_logfile(path: *const c_char);
    fn fpui_own_window(what: c_int) -> c_int;
    fn fpui_player_keys(what: c_int) -> c_int;
    fn fpui_cursor_rest() -> c_int;
}

/// A window of the page's own beside the player's (the settings'): `front` brings it forward with the
/// keyboard, `raise` puts it in front of its level without the keyboard (fullscreen.m `fpui_own_window`). On the main thread, after the caller's turn.
pub fn own_window(what: &str) -> bool {
    let what: c_int = match what {
        "front" => 1,
        "raise" => 2,
        _ => return false,
    };
    on_main(Duration::ZERO, move || unsafe {
        fpui_own_window(what);
    });
    true
}

/// The keyboard across the mini player's way in and out (fullscreen.m `fpui_player_keys`): `begin` notes
/// whether this application has it, `end` (once the way's panel swap has landed) gives it to the window the
/// player is in now, activating the application when that is an ordinary window. On the main thread; true
/// for `begin` when the application had it, for `end` when it was given.
pub fn player_keys(what: &str) -> bool {
    let what: c_int = match what {
        "begin" => 1,
        "end" => 2,
        _ => return false,
    };
    let work = move || unsafe { fpui_player_keys(what) != 0 };
    if unsafe { libc::pthread_main_np() } != 0 {
        return work();
    }
    on_main(Duration::from_millis(500), work).unwrap_or(false)
}

/// The cursor hidden until the mouse moves, where the pointer rests over the player's key window
/// (fullscreen.m `fpui_cursor_rest`): what a key press does, for the page's idle rule, which `cursor: none`
/// cannot carry out on a Mac. Whether it hid the cursor.
pub fn cursor_rest() -> bool {
    let work = || unsafe { fpui_cursor_rest() != 0 };
    if unsafe { libc::pthread_main_np() } != 0 {
        return work();
    }
    on_main(Duration::from_millis(200), work).unwrap_or(false)
}

static BAR: OnceLock<Box<dyn Fn(bool) + Send + Sync>> = OnceLock::new();

extern "C" fn bar(on: c_int) {
    if let Some(f) = BAR.get() {
        f(on != 0);
    }
}

/// `f` runs when the title bar of fullscreen without a Space comes and goes (fullscreen.m, "The title
/// bar"; main thread): the page keeps its interface, and so the window buttons, up meanwhile.
pub fn on_bar(f: Box<dyn Fn(bool) + Send + Sync>) {
    let _ = BAR.set(f);
    on_main(Duration::ZERO, || unsafe { fpui_fs_on_bar(bar) });
}

static REQUEST: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

/// Each step of the custom animation: mpv's view follows the window in the same frame.
extern "C" fn step() {
    crate::child::follow();
}

extern "C" fn request() {
    if let Some(r) = REQUEST.get() {
        r();
    }
}

/// The page's wanted state (the stub's `setFullscreen`), applied now or after the transition under way
/// (fullscreen.m `fpui_fs_want`). Main thread, asynchronously.
pub fn want(on: bool) {
    on_main(Duration::ZERO, move || unsafe { fpui_fs_want(c_int::from(on)) });
}

/// The state the window is heading to while a transition runs or a request waits, `None` when idle
/// (fullscreen.m `fpui_fs_target`). Read from the calling thread: the page's JavaScript runs on the main
/// thread, where a hop to it would wait for itself (it timed out, measured); the state is written on the
/// main thread only.
pub fn target() -> Option<bool> {
    match unsafe { fpui_fs_target() } {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

/// A transition under way or a request waiting (fullscreen.m `fpui_fs_busy`). Not `target().is_some()`:
/// at rest in fullscreen without a Space the target is still `Some(true)`. Read from the calling thread, as
/// `target`.
pub fn busy() -> bool {
    unsafe { fpui_fs_busy() != 0 }
}

/// Whether fullscreen has the window's size now: a request waiting, a transition under way, or the window
/// in it, either kind (fullscreen.m `fpui_fs_owns_size`). Read from the calling thread, as `target`.
pub fn owns_size() -> bool {
    unsafe { fpui_fs_owns_size() != 0 }
}

/// `request` runs when the green button or AppKit's menu asks for fullscreen (main thread). The main
/// window is the app's first `GPUIWindow` (Skathi's window class); setup runs once it exists.
pub fn install(request_fn: Box<dyn Fn() + Send + Sync>) {
    let _ = REQUEST.set(request_fn);
    // Setup runs before the window is in `NSApp.windows`: look for it a few times.
    std::thread::spawn(|| {
        for _ in 0..50 {
            let done = on_main(Duration::from_secs(2), || unsafe {
                let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let windows: *mut AnyObject = msg_send![app, windows];
                let n: usize = msg_send![windows, count];
                for i in 0..n {
                    let w: *mut AnyObject = msg_send![windows, objectAtIndex: i];
                    let name = CStr::from_ptr(class_getName(object_getClass(w)));
                    if std::env::var_os("FPUI_FS_LOG").is_some() {
                        eprintln!("[fpui fs] window class {:?}", name);
                    }
                    if name.to_bytes().ends_with(b"GPUIWindow") {
                        // What the menu bar and the Dock did around fullscreen without a Space (fullscreen.m).
                        if let Ok(path) = std::ffi::CString::new(crate::commands::data_dir().join("fullscreen.log").to_string_lossy().as_bytes()) {
                            fpui_fs_logfile(path.as_ptr());
                        }
                        fpui_fs_install(w.cast(), request, step, c_int::from(mode() == Mode::Custom));
                        fpui_fs_kind(c_int::from(!space()));
                        return true;
                    }
                }
                false
            });
            if done == Some(true) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        eprintln!("[fpui fs] no GPUIWindow to install on");
    });
}
