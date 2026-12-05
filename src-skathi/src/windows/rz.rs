//! Live-resize diagnostics (ui-port REPORT 57). Everything here is off unless one of these is set:
//!
//! - `FPUI_RZ_LOG=<file>`: one line per `WM_SIZING` (the rect the sizing loop asked for and the rect after
//!   Skathi's aspect hold), per `WM_WINDOWPOSCHANGED`, per `<sk-layer>` placement and per video present while a
//!   sizing loop runs (the chain's present count, its sync time and how DWM composed it: composed or a hardware
//!   overlay plane), with every window message of a millisecond or more (`msg`, sys.rs) and, for
//!   `WM_WINDOWPOSCHANGING`, the engine's own part of it apart from the compositor wait (`engine-changing`: growing,
//!   Skathi draws the page inside that message). Times are QPC milliseconds. Lines are kept in memory and written when the loop ends, so the
//!   handlers being measured do no I/O (a write to a pipe inside `WM_WINDOWPOSCHANGED` measurably changed which
//!   composition a commit landed in, REPORT 56).
//! - `FPUI_RZ_NOASPECT=1`: `WM_SIZING` is not handed to Skathi, so its aspect hold (`handle_sizing`) never runs.
//! - `FPUI_RZ_DRIVE=edge=br,steps=45,ms=16,dx=8,dy=5,jitter=0,at=3,reps=2`: a stand-in for the system's sizing
//!   loop, on the window's own thread, `at` seconds after the window is up: `WM_ENTERSIZEMOVE`, then per step a
//!   pointer position moved by (dx, dy) plus a deterministic jitter of up to `jitter` px, the rect it asks for sent
//!   as `WM_SIZING` and applied with `SetWindowPos`, messages pumped until the next step, `steps` out and as many
//!   back, `reps` times; `WM_EXITSIZEMOVE`. What `DefWindowProc`'s loop does with a real pointer, without moving
//!   the pointer or sending any system input. Edges: `l`, `r`, `t`, `b`, `tl`, `tr`, `bl`, `br`, or `all` (each in
//!   turn from the same rect). `first=in` runs the inward half first. A step that comes when the pointer would
//!   already be further takes the pointer's place now and skips the ones between, as the system's loop does (its
//!   mouse move is one message carrying where the pointer is when it is read, not a queue of every place it
//!   passed); `coalesce=0` applies every place in turn, however far behind (the stand-in before KNOWN-ISSUES 88).
//! - `FPUI_RZ_SYNC=0|1|2` and `FPUI_RZ_FILL=0` (mpv.rs): how the picture follows a sizing loop. 2, the default: the
//!   host places it from the window's own messages, after waiting for the compositor's frame; 1: without the
//!   wait; 0: with the page's frame, as before. `FPUI_RZ_FILL=0`: mpv's own rounding of the picture is kept.
//!   The log then has a `sync` line per box of ours, `flushed` per wait, and `(kept …)` on a placement of
//!   Skathi's that was not taken.
//! - `FPUI_NC_DRIVE="at=8;rect;hit;dbl:t;sleep:1500;rect"` (with `FPUI_RZ_LOG`): the window's border read and
//!   pressed in process (`start_nc_drive`): hit tests across each edge, a double-click on one, the window put at a
//!   rect, the stand-in loop started, the window's rect and state read.
//! - `FPUI_SHAPE_GUARD=0` (sys.rs): with a shape held, a double-click on the top or bottom border maximizes the
//!   window vertically again and a sizing loop's fit may leave the screen, as before KNOWN-ISSUES 38.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetWindowRect, MsgWaitForMultipleObjects, PeekMessageW, PostMessageW, PostQuitMessage, SendMessageW, SetWindowPos, TranslateMessage, MSG, PM_REMOVE, QS_ALLINPUT,
    SWP_NOACTIVATE, SWP_NOZORDER, WM_APP, WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE, WM_QUIT, WM_SIZING, WMSZ_BOTTOM, WMSZ_BOTTOMLEFT, WMSZ_BOTTOMRIGHT, WMSZ_LEFT, WMSZ_RIGHT, WMSZ_TOP, WMSZ_TOPLEFT, WMSZ_TOPRIGHT,
};

/// Posted to the window to start the stand-in loop on its thread.
pub const WM_RZ_DRIVE: u32 = WM_APP + 0x52;

/// `FPUI_GLASS_START_LOG=1`: the start-up trace. A `[start]` line on stderr at each step of the way from the
/// process's start to the first picture, on the clock the page's own lines use (`glass_ms`): the host's main, the
/// window's handle, mpv made and initialized, each of mpv's events that a start has (start-file, file-loaded,
/// video- and audio-reconfig, playback-restart), each swap chain made, and the layer's first presents (the first
/// three of each chain and the first after a playback-restart). The page adds its own (tauri-stub.ts).
pub fn start_log() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("FPUI_GLASS_START_LOG").is_ok_and(|v| v == "1"))
}

pub fn start_note(what: &str) {
    if start_log() {
        eprintln!("[start] {:.1} {what}", skathi::monotonic_ns() as f64 / 1e6);
    }
}

static START_PRESENTS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static START_RESTARTED: AtomicBool = AtomicBool::new(false);

/// A chain was made (its presents count from one again), mpv reported a playback-restart, the layer presented.
pub fn start_chain(w: u32, h: u32) {
    if start_log() {
        START_PRESENTS.store(0, Ordering::Relaxed);
        start_note(&format!("chain {w}x{h}"));
    }
}

pub fn start_restarted() {
    START_RESTARTED.store(true, Ordering::Relaxed);
}

pub fn start_present(w: u32, h: u32) {
    if !start_log() {
        return;
    }
    let n = START_PRESENTS.fetch_add(1, Ordering::Relaxed) + 1;
    let after = START_RESTARTED.swap(false, Ordering::Relaxed);
    if n <= 3 || after {
        start_note(&format!("present {n} of chain {w}x{h}{}", if after { " (first after playback-restart)" } else { "" }));
    }
}

/// Sets this thread's own key state for the left button (sys.rs): wparam 1 down, 0 up.
pub const WM_RZ_BUTTON: u32 = WM_APP + 0x55;

/// `FPUI_TOP_PRESS=0` (sys.rs): a press on the top border goes to the page first again and the border's corners
/// are the system's, as before KNOWN-ISSUES 47.
pub fn top_press() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| !std::env::var("FPUI_TOP_PRESS").is_ok_and(|v| v == "0"))
}

/// Asks the subclass whether a shape is held for the window (sys.rs `shape_held`); the answer is 1 or 0.
pub const WM_RZ_HELD: u32 = WM_APP + 0x53;

/// Asks the subclass which cursor the window takes now (sys.rs); the answer is the cursor's handle.
pub const WM_RZ_CURSOR: u32 = WM_APP + 0x54;

/// `FPUI_PTR_TEST=1`: the pointer fed in process and the window's own cursor read back; what `ptrtest.m` is on
/// macOS. `kind`: 0 move, 1 press, 2 release, 3 drag (a move with the button down), 4 leave, 5 nothing sent (the
/// cursor of a pointer that has not moved, after the page changed under it), 6 the release that ends a drag (`dragup`:
/// on Windows the same release as 2, which already carries the press's click count); `x`, `y` in CSS px of
/// the window. The event is posted to the window as the system posts a mouse message (no system input: the real
/// pointer and the other windows hear nothing), so Skathi's hit test, hover and cursor all see it. The cursor
/// the window takes is read 40, 150 and 400 ms later (`WM_RZ_CURSOR`) and logged as `[ptr]` lines on stderr, by
/// the system cursor's name. A cursor is not the topmost element's computed style: this is the one the window
/// would show.
pub fn test_pointer(hwnd: isize, kind: i32, x: f64, y: f64, tag: String) {
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::WindowsAndMessaging::{WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE};
    // "1": each event posted and the cursor read back after it; "2": posted only, for a drive of thousands of
    // moves (`vdrag` of the page's dev sequence), where three read-backs a move would load the page's thread.
    static MODE: OnceLock<u8> = OnceLock::new();
    let mode = *MODE.get_or_init(|| match std::env::var("FPUI_PTR_TEST").as_deref() {
        Ok("1") => 1,
        Ok("2") => 2,
        _ => 0,
    });
    if mode == 0 || hwnd == 0 {
        return;
    }
    const MK_LBUTTON: usize = 1;
    const WM_MOUSELEAVE: u32 = 0x02A3;
    if kind == 7 {
        sweep(hwnd, &tag);
        return;
    }
    let names = ["move", "down", "up", "drag", "exit", "read", "dragup"];
    let Some(name) = names.get(kind as usize).copied() else { return };
    // Posted here, on the caller's thread, so a burst of moves reaches the window in the order it was sent; posting
    // from the read-back threads below let them race (measured: moves 9.8 8.5 7.2 5.9 4.6 read as 9 5 7 8 3 2).
    // SAFETY: a message to our own window; reading its DPI.
    unsafe {
        let window = HWND(hwnd as *mut _);
        let k = GetDpiForWindow(window) as f64 / 96.0;
        let (px, py) = ((x * k).round() as i32, (y * k).round() as i32);
        if kind != 5 {
            *FED.lock().unwrap() = (kind != 4).then_some((px, py));
        }
        let (msg, keys) = match kind {
            0 => (WM_MOUSEMOVE, 0),
            1 => (WM_LBUTTONDOWN, MK_LBUTTON),
            2 | 6 => (WM_LBUTTONUP, 0),
            3 => (WM_MOUSEMOVE, MK_LBUTTON),
            _ => (WM_MOUSELEAVE, 0),
        };
        let lparam = if msg == WM_MOUSELEAVE { LPARAM(0) } else { at(px, py) };
        if kind != 5 {
            let _ = PostMessageW(Some(window), msg, WPARAM(keys), lparam);
        }
    }
    if mode == 2 {
        return;
    }
    std::thread::spawn(move || {
        let hwnd = HWND(hwnd as *mut _);
        // SAFETY: messages to our own window.
        unsafe {
            let mut waited = 0;
            for (i, at_ms) in [40u64, 150, 400].into_iter().enumerate() {
                std::thread::sleep(Duration::from_millis(at_ms - waited));
                waited = at_ms;
                let cursor = cursor_name(SendMessageW(hwnd, WM_RZ_CURSOR, None, None).0);
                if i == 0 {
                    eprintln!("[ptr] feed t={:.1} {name} {tag} at {x:.1},{y:.1} cursor {cursor}", skathi::monotonic_ns() as f64 / 1e6);
                } else {
                    eprintln!("[ptr] after t={:.1} {name} {tag} +{at_ms} cursor {cursor}", skathi::monotonic_ns() as f64 / 1e6);
                }
            }
        }
    });
}

/// Kind 7 of `test_pointer`: a held button swept back and forth at a mouse's own rate, which the page's timers (a few
/// ms apart at best) cannot give. `tag` is `x0:x1:y:sweep_ms:dur_ms:every_us` (CSS px of the window): from x0 to x1
/// and back, `sweep_ms` each way, a move every `every_us` for `dur_ms`, on a thread of its own and its own clock
/// (Skathi's, so the page can say where the pointer was at any moment from the `[ptr] sweep start` line's time),
/// then released where it is. Each move is posted, none coalesced: a busier queue than a real mouse's, whose moves
/// the system folds together until the window reads them.
fn sweep(hwnd: isize, tag: &str) {
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::WindowsAndMessaging::{WM_LBUTTONUP, WM_MOUSEMOVE};
    let p: Vec<f64> = tag.split(':').filter_map(|s| s.parse().ok()).collect();
    let [x0, x1, y, sweep_ms, dur_ms, every_us] = p[..] else {
        eprintln!("[ptr] sweep bad spec {tag}");
        return;
    };
    std::thread::spawn(move || {
        let window = HWND(hwnd as *mut _);
        // SAFETY: reading our own window's DPI.
        let k = unsafe { GetDpiForWindow(window) } as f64 / 96.0;
        let start = Instant::now();
        eprintln!("[ptr] sweep start t={:.3} {x0}:{x1}:{y}:{sweep_ms}:{dur_ms}:{every_us}", skathi::monotonic_ns() as f64 / 1e6);
        let every = Duration::from_micros(every_us as u64);
        let (mut n, mut x) = (0u32, x0);
        loop {
            let t = start.elapsed().as_secs_f64() * 1000.0;
            if t >= dur_ms {
                break;
            }
            let ph = (t / sweep_ms) % 2.0;
            x = x0 + (x1 - x0) * if ph < 1.0 { ph } else { 2.0 - ph };
            let (px, py) = ((x * k).round() as i32, (y * k).round() as i32);
            *FED.lock().unwrap() = Some((px, py));
            // SAFETY: a message to our own window.
            unsafe {
                let _ = PostMessageW(Some(window), WM_MOUSEMOVE, WPARAM(1), at(px, py));
            }
            n += 1;
            if let Some(wait) = (every * n).checked_sub(start.elapsed()) {
                std::thread::sleep(wait);
            }
        }
        let (px, py) = ((x * k).round() as i32, (y * k).round() as i32);
        // SAFETY: a message to our own window.
        unsafe {
            let _ = PostMessageW(Some(window), WM_LBUTTONUP, WPARAM(0), at(px, py));
        }
        eprintln!("[ptr] sweep end t={:.3} moves {n}", skathi::monotonic_ns() as f64 / 1e6);
    });
}

/// Where `test_pointer` last put the pointer (client px), while it is on the window.
static FED: Mutex<Option<(i32, i32)>> = Mutex::new(None);

/// The pointer's place as the test fed it, for what would otherwise ask the system where the pointer is.
pub fn fed_point() -> Option<(i32, i32)> {
    *FED.lock().unwrap()
}

/// A cursor handle by the system cursor it is (the window's cursors are the system's own, loaded once).
unsafe fn cursor_name(handle: isize) -> String {
    use windows::Win32::UI::WindowsAndMessaging::{
        LoadCursorW, IDC_APPSTARTING, IDC_ARROW, IDC_CROSS, IDC_HAND, IDC_HELP, IDC_IBEAM, IDC_NO, IDC_SIZEALL, IDC_SIZENESW, IDC_SIZENS, IDC_SIZENWSE, IDC_SIZEWE, IDC_WAIT,
    };
    if handle == 0 {
        return "none".into();
    }
    for (id, name) in [
        (IDC_ARROW, "arrow"),
        (IDC_HAND, "hand"),
        (IDC_NO, "no"),
        (IDC_IBEAM, "ibeam"),
        (IDC_SIZEWE, "size-we"),
        (IDC_SIZENS, "size-ns"),
        (IDC_SIZENWSE, "size-nwse"),
        (IDC_SIZENESW, "size-nesw"),
        (IDC_SIZEALL, "size-all"),
        (IDC_CROSS, "cross"),
        (IDC_WAIT, "wait"),
        (IDC_APPSTARTING, "app-starting"),
        (IDC_HELP, "help"),
    ] {
        if LoadCursorW(None, id).is_ok_and(|c| c.0 as isize == handle) {
            return name.into();
        }
    }
    format!("{handle:#x}")
}

/// `FPUI_SHAPE_GUARD=0`: with a shape held, a double-click on the top or bottom border maximizes the window
/// vertically and a sizing loop's fit may leave the screen, as before (sys.rs).
pub fn shape_guard() -> bool {
    static N: OnceLock<bool> = OnceLock::new();
    *N.get_or_init(|| !std::env::var("FPUI_SHAPE_GUARD").is_ok_and(|v| v == "0"))
}

/// Inside a sizing loop (the system's or the stand-in): between `WM_ENTERSIZEMOVE` and `WM_EXITSIZEMOVE`.
pub static SIZING: AtomicBool = AtomicBool::new(false);

fn log_file() -> Option<&'static str> {
    static F: OnceLock<Option<String>> = OnceLock::new();
    F.get_or_init(|| std::env::var("FPUI_RZ_LOG").ok().filter(|v| !v.is_empty())).as_deref()
}

pub fn log_on() -> bool {
    log_file().is_some()
}

pub fn no_aspect() -> bool {
    static N: OnceLock<bool> = OnceLock::new();
    *N.get_or_init(|| std::env::var("FPUI_RZ_NOASPECT").is_ok_and(|v| v == "1"))
}

fn freq() -> i64 {
    static F: OnceLock<i64> = OnceLock::new();
    *F.get_or_init(|| {
        let mut f = 0;
        // SAFETY: an out parameter.
        let _ = unsafe { QueryPerformanceFrequency(&mut f) };
        f.max(1)
    })
}

pub fn qpc() -> i64 {
    let mut c = 0;
    // SAFETY: an out parameter.
    let _ = unsafe { QueryPerformanceCounter(&mut c) };
    c
}

/// A QPC value in milliseconds.
pub fn ms(q: i64) -> f64 {
    q as f64 * 1000.0 / freq() as f64
}

static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// One line, kept in memory (`flush` writes them).
pub fn line(s: String) {
    if let Ok(mut l) = LINES.lock() {
        if l.len() < 200_000 {
            l.push(s);
        }
    }
}

/// Append the kept lines to the log file. Called when a sizing loop ends, outside the handlers being measured.
pub fn flush() {
    let Some(path) = log_file() else { return };
    let lines = std::mem::take(&mut *LINES.lock().unwrap());
    if lines.is_empty() {
        return;
    }
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{}", lines.join("\n"));
    }
}

/// `FPUI_FS_LOG=<file>`: the fullscreen transition's trace. One line per window message that moves, sizes or
/// restyles the window (sys.rs), per `fs_enter`/`fs_exit`/`fs_landed`, per layer placement and per commit of
/// ours (mpv.rs). Times are QPC milliseconds. Lines are kept in memory; a thread of its own writes them every
/// two seconds, so nothing being traced does I/O.
fn fs_file() -> Option<&'static str> {
    static F: OnceLock<Option<String>> = OnceLock::new();
    F.get_or_init(|| {
        let f = std::env::var("FPUI_FS_LOG").ok().filter(|v| !v.is_empty());
        if let Some(path) = f.clone() {
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(2));
                let lines = std::mem::take(&mut *FS_LINES.lock().unwrap());
                if lines.is_empty() {
                    continue;
                }
                use std::io::Write;
                if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
                    let _ = writeln!(f, "{}", lines.join("\n"));
                }
            });
        }
        f
    })
    .as_deref()
}

static FS_LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn fs_on() -> bool {
    fs_file().is_some()
}

/// One line of the fullscreen trace, built only when the trace is on.
pub fn fs(s: impl FnOnce() -> String) {
    if fs_on() {
        let l = format!("{:.3} {}", ms(qpc()), s());
        if let Ok(mut v) = FS_LINES.lock() {
            if v.len() < 400_000 {
                v.push(l);
            }
        }
    }
}

fn r(rc: &RECT) -> String {
    format!("{},{},{},{}", rc.left, rc.top, rc.right, rc.bottom)
}

/// `WM_SIZING` in the subclass: `before` is the rect the loop asked for, `after` the rect after Skathi.
pub fn sizing(edge: usize, before: &RECT, after: &RECT) {
    line(format!("{:.3} sizing {edge} in {} out {}", ms(qpc()), r(before), r(after)));
}

pub fn pos_changed(rc: &RECT) {
    line(format!("{:.3} poschanged {}", ms(qpc()), r(rc)));
}

pub fn enter_exit(enter: bool) {
    SIZING.store(enter, Ordering::Relaxed);
    line(format!("{:.3} {}", ms(qpc()), if enter { "enter" } else { "exit" }));
    if !enter {
        flush();
    }
}

struct Drive {
    edge: String,
    steps: i32,
    ms: u64,
    dx: i32,
    dy: i32,
    jitter: i32,
    at: f64,
    reps: i32,
    inward: bool,
    coalesce: bool,
}

fn drive() -> Option<Drive> {
    let v = std::env::var("FPUI_RZ_DRIVE").ok()?;
    let mut d = Drive { edge: "br".into(), steps: 45, ms: 16, dx: 8, dy: 5, jitter: 0, at: 3.0, reps: 2, inward: false, coalesce: true };
    for kv in v.split(',') {
        let Some((k, x)) = kv.split_once('=') else { continue };
        match k {
            "edge" => d.edge = x.into(),
            "steps" => d.steps = x.parse().unwrap_or(d.steps),
            "ms" => d.ms = x.parse().unwrap_or(d.ms),
            "dx" => d.dx = x.parse().unwrap_or(d.dx),
            "dy" => d.dy = x.parse().unwrap_or(d.dy),
            "jitter" => d.jitter = x.parse().unwrap_or(d.jitter),
            "at" => d.at = x.parse().unwrap_or(d.at),
            "reps" => d.reps = x.parse().unwrap_or(d.reps),
            "first" => d.inward = x == "in",
            "coalesce" => d.coalesce = x != "0",
            _ => {}
        }
    }
    Some(d)
}

/// `FPUI_RZ_DRIVE`: post the start to the window `at` seconds from now.
pub fn start_drive(hwnd: isize) {
    let Some(d) = drive() else { return };
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs_f64(d.at));
        // SAFETY: a message posted to our own window.
        let _ = unsafe { PostMessageW(Some(HWND(hwnd as *mut _)), WM_RZ_DRIVE, WPARAM(0), LPARAM(0)) };
    });
}

/// Pump the thread's messages until `until`, as a modal loop does.
unsafe fn pump(until: Instant) -> bool {
    loop {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            if msg.message == WM_QUIT {
                PostQuitMessage(msg.wParam.0 as i32);
                return false;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return true;
        }
        let _ = MsgWaitForMultipleObjects(None, false, left.as_millis().max(1) as u32, QS_ALLINPUT);
    }
}

/// The stand-in sizing loop (`WM_RZ_DRIVE`, on the window's thread).
pub unsafe fn run_drive(hwnd: HWND) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    let Some(d) = drive() else { return };
    if RUNNING.swap(true, Ordering::Relaxed) {
        return;
    }
    let mut seed: u32 = 0x2545_f491;
    let mut jit = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        if d.jitter <= 0 { 0 } else { (seed % (2 * d.jitter as u32 + 1)) as i32 - d.jitter }
    };
    let edges: Vec<&str> = if d.edge == "all" { vec!["l", "r", "t", "b", "tl", "tr", "bl", "br"] } else { vec![d.edge.as_str()] };
    let mut home = RECT::default();
    let _ = GetWindowRect(hwnd, &mut home);
    for name in edges {
        let (edge, wmsz): ((i32, i32), u32) = match name {
            "r" => ((1, 0), WMSZ_RIGHT),
            "b" => ((0, 1), WMSZ_BOTTOM),
            "l" => ((-1, 0), WMSZ_LEFT),
            "t" => ((0, -1), WMSZ_TOP),
            "tl" => ((-1, -1), WMSZ_TOPLEFT),
            "tr" => ((1, -1), WMSZ_TOPRIGHT),
            "bl" => ((-1, 1), WMSZ_BOTTOMLEFT),
            _ => ((1, 1), WMSZ_BOTTOMRIGHT),
        };
        // Each edge starts from the same rect, so one run compares them.
        let _ = SetWindowPos(hwnd, None, home.left, home.top, home.right - home.left, home.bottom - home.top, SWP_NOZORDER | SWP_NOACTIVATE);
        let mut r0 = RECT::default();
        let _ = GetWindowRect(hwnd, &mut r0);
        // The pointer starts on the dragged edge or corner.
        let (mut cx, mut cy) = (if edge.0 < 0 { r0.left } else { r0.right }, if edge.1 < 0 { r0.top } else { r0.bottom });
        line(format!("{:.3} drive edge {name} start {} steps {} ms {} d {},{} jitter {}", ms(qpc()), r(&r0), d.steps, d.ms, d.dx, d.dy, d.jitter));
        // Every place the pointer passes, one per `ms`: `reps` times out and back (`first=in`: back and out, a
        // drag that only shrinks the window it found).
        let mut places = Vec::new();
        for _ in 0..d.reps {
            for dir in if d.inward { [-1, 1] } else { [1, -1] } {
                for _ in 0..d.steps {
                    cx += if edge.0 != 0 { dir * d.dx.abs() * edge.0 + jit() } else { 0 };
                    cy += if edge.1 != 0 { dir * d.dy.abs() * edge.1 + jit() } else { 0 };
                    places.push((cx, cy));
                }
            }
        }
        let _ = SendMessageW(hwnd, WM_ENTERSIZEMOVE, None, None);
        let start = Instant::now();
        let mut alive = true;
        let mut i = 0;
        while i < places.len() {
            // The place the pointer has reached by now (coalesced), or the next one in turn.
            let due = (start.elapsed().as_millis() as u64 / d.ms.max(1)) as usize;
            let skipped = if d.coalesce { due.min(places.len() - 1).saturating_sub(i) } else { 0 };
            i += skipped;
            let (cx, cy) = places[i];
            i += 1;
            if skipped > 0 {
                line(format!("{:.3} skipped {skipped}", ms(qpc())));
            }
            let mut rc = r0;
            if edge.0 > 0 {
                rc.right = cx;
            } else if edge.0 < 0 {
                rc.left = cx;
            }
            if edge.1 > 0 {
                rc.bottom = cy;
            } else if edge.1 < 0 {
                rc.top = cy;
            }
            line(format!("{:.3} cursor {cx},{cy}", ms(qpc())));
            let _ = SendMessageW(hwnd, WM_SIZING, Some(WPARAM(wmsz as usize)), Some(LPARAM(&mut rc as *mut RECT as isize)));
            let q0 = qpc();
            let _ = SetWindowPos(hwnd, None, rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top, SWP_NOZORDER | SWP_NOACTIVATE);
            line(format!("{:.3} swp {:.1} ms", ms(q0), ms(qpc() - q0)));
            // Until the pointer reaches its next place.
            if !pump(start + Duration::from_millis(d.ms * i as u64)) {
                alive = false;
                break;
            }
        }
        let _ = SendMessageW(hwnd, WM_EXITSIZEMOVE, None, None);
        if !alive {
            break;
        }
    }
    let _ = SendMessageW(hwnd, WM_EXITSIZEMOVE, None, None);
    RUNNING.store(false, Ordering::Relaxed);
}

/// `FPUI_NC_DRIVE="at=8;rect;hit;dbl:t;sleep:1500;rect"` (with `FPUI_RZ_LOG`): the window's border read and pressed
/// from inside the process, no system input. Steps, in order, on a thread of their own:
/// - `rect`: the window's rect, its client area, whether it is maximized or arranged (snapped, or maximized
///   vertically), and its monitor's work area;
/// - `hit`: `WM_NCHITTEST` across each edge, from 14 px inside to 14 px outside;
/// - `grid` (`grid:t`, `grid:tlrb`): what a pointer gets along the edges and corners, point by point (`nc_grid`);
/// - `press:t,3,40` (edge, px inside it, px dragged outwards): a press that is let run, a drag and a release (`nc_press`);
/// - `dbl:t` (`b`, `l`, `r`): the hit-test code 2 px inside that edge, then `WM_NCLBUTTONDBLCLK` with that code
///   posted to the window, and the button's release;
/// - `pos:x,y,w,h`: `SetWindowPos` to that rect, as a snap layout leaves a window (not the system's arranged state);
/// - `drive`: the stand-in sizing loop of `FPUI_RZ_DRIVE`;
/// - `sleep:ms`.
pub fn start_nc_drive(hwnd: isize) {
    let Ok(script) = std::env::var("FPUI_NC_DRIVE") else { return };
    std::thread::spawn(move || {
        let hwnd = HWND(hwnd as *mut _);
        for step in script.split(';') {
            let (name, arg) = step.split_once([':', '=']).unwrap_or((step, ""));
            // SAFETY: messages and queries on our own window; out parameters.
            unsafe {
                match name {
                    "at" => std::thread::sleep(Duration::from_secs_f64(arg.parse().unwrap_or(3.0))),
                    "sleep" => std::thread::sleep(Duration::from_millis(arg.parse().unwrap_or(500))),
                    "rect" => nc_rect(hwnd),
                    "hit" => nc_hit(hwnd),
                    "grid" => nc_grid(hwnd, arg),
                    "press" => nc_press(hwnd, arg),
                    "dbl" => nc_dbl(hwnd, arg),
                    "pos" => {
                        let v: Vec<i32> = arg.split(',').filter_map(|x| x.parse().ok()).collect();
                        if let [x, y, w, h] = v[..] {
                            let _ = SetWindowPos(hwnd, None, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
                        }
                    }
                    "drive" => {
                        let _ = PostMessageW(Some(hwnd), WM_RZ_DRIVE, WPARAM(0), LPARAM(0));
                    }
                    _ => {}
                }
            }
            flush();
        }
    });
}

unsafe fn nc_rect(hwnd: HWND) {
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsWindowArranged, IsZoomed};
    let (mut w, mut c) = (RECT::default(), RECT::default());
    let _ = GetWindowRect(hwnd, &mut w);
    let _ = GetClientRect(hwnd, &mut c);
    let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    let _ = GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut mi);
    line(format!(
        "{:.3} nc rect {} size {}x{} client {}x{} zoomed {} arranged {} held {} work {}",
        ms(qpc()),
        r(&w),
        w.right - w.left,
        w.bottom - w.top,
        c.right,
        c.bottom,
        IsZoomed(hwnd).as_bool(),
        IsWindowArranged(hwnd).as_bool(),
        SendMessageW(hwnd, WM_RZ_HELD, None, None).0,
        r(&mi.rcWork)
    ));
}

fn at(x: i32, y: i32) -> LPARAM {
    LPARAM(((x as u16 as u32) | ((y as u16 as u32) << 16)) as isize)
}

/// The screen point `inset` px inside the client area's edge `edge` (negative: outside), at its middle.
unsafe fn edge_point(hwnd: HWND, edge: &str, inset: i32) -> (i32, i32) {
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::GetClientRect;
    let mut c = RECT::default();
    let _ = GetClientRect(hwnd, &mut c);
    let mut o = windows::Win32::Foundation::POINT::default();
    let _ = ClientToScreen(hwnd, &mut o);
    match edge {
        "t" => (o.x + c.right / 2, o.y + inset),
        "b" => (o.x + c.right / 2, o.y + c.bottom - 1 - inset),
        "l" => (o.x + inset, o.y + c.bottom / 2),
        _ => (o.x + c.right - 1 - inset, o.y + c.bottom / 2),
    }
}

unsafe fn nc_hit(hwnd: HWND) {
    use windows::Win32::UI::WindowsAndMessaging::WM_NCHITTEST;
    for edge in ["t", "b", "l", "r"] {
        let codes: Vec<String> = (-14..=14)
            .rev()
            .map(|inset| {
                let (x, y) = edge_point(hwnd, edge, inset);
                format!("{}:{}", inset, SendMessageW(hwnd, WM_NCHITTEST, None, Some(at(x, y))).0)
            })
            .collect();
        line(format!("{:.3} nc hit {edge} (px inside the client edge:code) {}", ms(qpc()), codes.join(" ")));
    }
}

/// A probe is pressing (`nc_grid`): the subclass notes what the press starts and lets no system loop begin.
static PROBING: AtomicBool = AtomicBool::new(false);
static PROBE_NOTES: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn probing() -> bool {
    PROBING.load(Ordering::Relaxed)
}

/// The probe lets the loops its press starts run (`nc_press`).
static PROBE_RUNS: AtomicBool = AtomicBool::new(false);

pub fn probe_runs() -> bool {
    PROBE_RUNS.load(Ordering::Relaxed)
}

/// `press:t,3,40`: a press `inset` px inside the client area's edge at its middle (`tl`, `tr`: 3 px from that
/// end of the top edge instead), let run: the thread's own key state says the button is down (so the engine's
/// "is the button still held" answers yes, as under a real press), the press is posted as the system posts it
/// for the hit-test answer there, then three moves that take the pointer `drag` px outwards, then the release.
/// The line has what the window heard meanwhile (the subclass's notes: which loops were asked for, entered and
/// left, `WM_SIZING` and `WM_MOVING`) and the window's rect before, after the drag and after the release. No
/// system input: the real pointer and button are not touched, and a loop that outlives the release is ended with
/// `WM_CANCELMODE`. Whether the system's loop follows posted moves is itself part of what is read here.
unsafe fn nc_press(hwnd: HWND, arg: &str) {
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::WindowsAndMessaging::{WM_CANCELMODE, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCHITTEST, WM_NCLBUTTONDOWN};
    let v: Vec<&str> = arg.split(',').collect();
    let edge = v.first().copied().unwrap_or("t");
    let inset: i32 = v.get(1).and_then(|x| x.parse().ok()).unwrap_or(3);
    let drag: i32 = v.get(2).and_then(|x| x.parse().ok()).unwrap_or(40);
    let (mut x, y) = edge_point(hwnd, &edge[..1], inset);
    let mut c = RECT::default();
    let _ = windows::Win32::UI::WindowsAndMessaging::GetClientRect(hwnd, &mut c);
    if edge == "tl" {
        x -= c.right / 2 - 3;
    } else if edge == "tr" {
        x += c.right / 2 - 4;
    }
    let (dx, dy) = match edge {
        "t" => (0, -drag),
        "tl" => (-drag, -drag),
        "tr" => (drag, -drag),
        "b" => (0, drag),
        "l" => (-drag, 0),
        _ => (drag, 0),
    };
    let rect = || {
        let mut w = RECT::default();
        let _ = GetWindowRect(hwnd, &mut w);
        r(&w)
    };
    let before = rect();
    let code = SendMessageW(hwnd, WM_NCHITTEST, None, Some(at(x, y))).0;
    let to_client = |sx: i32, sy: i32| {
        let mut p = windows::Win32::Foundation::POINT { x: sx, y: sy };
        let _ = ScreenToClient(hwnd, &mut p);
        at(p.x, p.y)
    };
    PROBE_NOTES.lock().unwrap().clear();
    PROBE_RUNS.store(true, Ordering::Relaxed);
    PROBING.store(true, Ordering::Relaxed);
    let _ = SendMessageW(hwnd, WM_RZ_BUTTON, Some(WPARAM(1)), None);
    let _ = if code == 1 { PostMessageW(Some(hwnd), WM_LBUTTONDOWN, WPARAM(1), to_client(x, y)) } else { PostMessageW(Some(hwnd), WM_NCLBUTTONDOWN, WPARAM(code as usize), at(x, y)) };
    std::thread::sleep(Duration::from_millis(350));
    let pressed = PROBE_NOTES.lock().unwrap().join(", ");
    PROBE_NOTES.lock().unwrap().clear();
    for i in 1..=3 {
        let _ = PostMessageW(Some(hwnd), WM_MOUSEMOVE, WPARAM(1), to_client(x + dx * i / 3, y + dy * i / 3));
        std::thread::sleep(Duration::from_millis(120));
    }
    let dragged = PROBE_NOTES.lock().unwrap().join(", ");
    PROBE_NOTES.lock().unwrap().clear();
    let mid = rect();
    let _ = PostMessageW(Some(hwnd), WM_RZ_BUTTON, WPARAM(0), LPARAM(0));
    let _ = PostMessageW(Some(hwnd), WM_LBUTTONUP, WPARAM(0), to_client(x + dx, y + dy));
    std::thread::sleep(Duration::from_millis(300));
    let released = PROBE_NOTES.lock().unwrap().join(", ");
    PROBE_NOTES.lock().unwrap().clear();
    let _ = PostMessageW(Some(hwnd), WM_CANCELMODE, WPARAM(0), LPARAM(0));
    std::thread::sleep(Duration::from_millis(250));
    let cancelled = PROBE_NOTES.lock().unwrap().join(", ");
    PROBING.store(false, Ordering::Relaxed);
    PROBE_RUNS.store(false, Ordering::Relaxed);
    let _ = SendMessageW(hwnd, WM_RZ_BUTTON, Some(WPARAM(0)), None);
    let or = |s: String| if s.is_empty() { "-".to_string() } else { s };
    line(format!("{:.3} nc press {edge} inset {inset} drag {dx},{dy} hit {} | press: {} | drag: {} | release: {} | cancel: {} | rect {before} -> {mid} -> {}", ms(qpc()), hit_name(code), or(pressed), or(dragged), or(released), or(cancelled), rect()));
    flush();
}

pub fn probe_note(s: String) {
    PROBE_NOTES.lock().unwrap().push(s);
}

fn hit_name(code: isize) -> String {
    match code {
        0 => "nowhere".into(),
        1 => "client".into(),
        2 => "caption".into(),
        8 => "min".into(),
        9 => "max".into(),
        10 => "left".into(),
        11 => "right".into(),
        12 => "top".into(),
        13 => "topleft".into(),
        14 => "topright".into(),
        15 => "bottom".into(),
        16 => "bottomleft".into(),
        17 => "bottomright".into(),
        20 => "close".into(),
        other => format!("code{other}"),
    }
}

/// `grid`: what a pointer gets along the window's edges and at its corners, point by point, with no system input.
/// For every point: the answer to `WM_NCHITTEST`; the cursor the window takes there (a move posted as the system
/// would post it, then `WM_SETCURSOR` with that hit code, read and put back); and what a press starts. The press
/// is posted as the system posts it for that hit code (`WM_NCLBUTTONDOWN`, or `WM_LBUTTONDOWN` in the client
/// area) and goes through the whole window procedure; the subclass notes what follows and stops it there:
/// - `system 0xf00N`: the window procedure left the press to the system, whose `WM_SYSCOMMAND` (a size loop on
///   edge N, `0xf012` a move by the caption) is noted and swallowed, so no loop begins;
/// - `page-resize N` / `page-move`: the page took the press and asked the engine for a loop (its posted request;
///   the engine starts it only while the real button is down, which it is not here);
/// - nothing: the press ended in the page and started nothing.
///
/// Not pressed: over the caption buttons (a press and release there is a click on one), and points more than
/// 14 px inside the edge (a click on whatever the page has). Presses are a double-click's time apart. Points are px inside the client area's edge (negative: outside it).
unsafe fn nc_grid(hwnd: HWND, arg: &str) {
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP};
    const WM_NCMOUSEMOVE: u32 = 0x00A0;
    let sides = if arg.is_empty() { "tlrbc" } else { arg };
    let mut c = RECT::default();
    let _ = GetClientRect(hwnd, &mut c);
    let mut o = windows::Win32::Foundation::POINT::default();
    let _ = ClientToScreen(hwnd, &mut o);
    let (w, h) = (c.right, c.bottom);
    let k = windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd) as f64 / 96.0;
    let px = |css: f64| (css * k).round() as i32;
    // (name, client x, client y, px from the nearest client edge)
    let mut points: Vec<(String, i32, i32, i32)> = Vec::new();
    let insets = [-9, -3, 0, 1, 3, 5, 7, 9, 11, 13, 16, 22];
    if sides.contains('t') {
        // Along the top: past the left corner, a quarter, the middle (the title), left of the caption buttons, and
        // over each of the three (48 CSS px each from the right).
        for (name, x) in [("left", px(30.0)), ("quarter", w / 4), ("middle", w / 2), ("before-buttons", w - px(144.0) - px(20.0)), ("min", w - px(120.0)), ("max", w - px(72.0)), ("close", w - px(24.0))] {
            for i in insets {
                points.push((format!("top {name} {i}"), x, i, i));
            }
        }
    }
    for (side, on) in [("left", 'l'), ("right", 'r'), ("bottom", 'b')] {
        if !sides.contains(on) {
            continue;
        }
        for (name, f) in [("middle", 0.5), ("far", 0.85)] {
            for i in insets {
                let (x, y) = match side {
                    "left" => (i, (h as f64 * f) as i32),
                    "right" => (w - 1 - i, (h as f64 * f) as i32),
                    _ => ((w as f64 * f) as i32, h - 1 - i),
                };
                points.push((format!("{side} {name} {i}"), x, y, i));
            }
        }
    }
    if sides.contains('c') {
        for (corner, sx, sy) in [("topleft", 0, 0), ("topright", 1, 0), ("bottomleft", 0, 1), ("bottomright", 1, 1)] {
            for (ix, iy) in [(-6, -6), (-3, 2), (2, -3), (0, 0), (2, 2), (5, 5), (8, 8), (11, 11), (14, 14), (18, 18), (3, 12), (12, 3)] {
                let x = if sx == 0 { ix } else { w - 1 - ix };
                let y = if sy == 0 { iy } else { h - 1 - iy };
                points.push((format!("{corner} {ix},{iy}"), x, y, ix.min(iy)));
            }
        }
    }
    line(format!("{:.3} nc grid client {w}x{h} scale {k:.2} points {}", ms(qpc()), points.len()));
    let apart = Duration::from_millis(crate::sys::double_click_ms() as u64 + 150);
    let mut last_press = Instant::now() - apart;
    for (name, x, y, inset) in points {
        let screen = at(o.x + x, o.y + y);
        let code = SendMessageW(hwnd, WM_NCHITTEST, None, Some(screen)).0;
        let client = code == 1;
        // The move, as the system posts it for that answer; the engine's cursor follows its own hit test of it.
        *FED.lock().unwrap() = Some((x, y));
        let _ = if client { PostMessageW(Some(hwnd), WM_MOUSEMOVE, WPARAM(0), at(x, y)) } else { PostMessageW(Some(hwnd), WM_NCMOUSEMOVE, WPARAM(code as usize), screen) };
        std::thread::sleep(Duration::from_millis(90));
        let cursor = cursor_name(SendMessageW(hwnd, WM_RZ_CURSOR, Some(WPARAM(code as usize)), None).0);
        // The top-right corner inside the client area is the close button.
        let buttons = ["top min ", "top max ", "top close "].iter().any(|b| name.starts_with(b)) || (name.starts_with("topright ") && client);
        let pressed = !buttons && !matches!(code, 8 | 9 | 20 | 0) && (-3..=14).contains(&inset);
        let mut started = String::from("not pressed");
        if pressed {
            // Two presses within the double-click time at one place are a double-click.
            std::thread::sleep(apart.saturating_sub(last_press.elapsed()));
            last_press = Instant::now();
            PROBE_NOTES.lock().unwrap().clear();
            PROBING.store(true, Ordering::Relaxed);
            let _ = if client { PostMessageW(Some(hwnd), WM_LBUTTONDOWN, WPARAM(1), at(x, y)) } else { PostMessageW(Some(hwnd), WM_NCLBUTTONDOWN, WPARAM(code as usize), screen) };
            std::thread::sleep(Duration::from_millis(120));
            let _ = PostMessageW(Some(hwnd), WM_LBUTTONUP, WPARAM(0), at(x, y));
            if !client {
                let _ = PostMessageW(Some(hwnd), WM_NCLBUTTONUP, WPARAM(code as usize), screen);
            }
            std::thread::sleep(Duration::from_millis(110));
            PROBING.store(false, Ordering::Relaxed);
            let notes = PROBE_NOTES.lock().unwrap().join(", ");
            started = if notes.is_empty() { "nothing".into() } else { notes };
        }
        line(format!("{:.3} nc grid {name} at {x},{y} hit {} cursor {cursor} press {started}", ms(qpc()), hit_name(code)));
        flush();
    }
    *FED.lock().unwrap() = None;
}

unsafe fn nc_dbl(hwnd: HWND, arg: &str) {
    use windows::Win32::UI::WindowsAndMessaging::{WM_LBUTTONUP, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONUP};
    // `dbl:t` 2 px inside the client edge; `dbl:t,-4` 4 px outside it (the native border).
    let (edge, inset) = arg.split_once(',').map_or((arg, 2), |(e, i)| (e, i.parse().unwrap_or(2)));
    let (x, y) = edge_point(hwnd, edge, inset);
    let code = SendMessageW(hwnd, WM_NCHITTEST, None, Some(at(x, y))).0;
    line(format!("{:.3} nc dbl {edge} inset {inset} at {x},{y} hit {code}", ms(qpc())));
    let _ = PostMessageW(Some(hwnd), WM_NCLBUTTONDBLCLK, WPARAM(code as usize), at(x, y));
    // The release, as each reader takes it: the system's own wait after a press on the border reads the client
    // message from the queue (it holds the capture), the window procedure the non-client one.
    std::thread::sleep(Duration::from_millis(80));
    let _ = PostMessageW(Some(hwnd), WM_LBUTTONUP, WPARAM(0), at(0, 0));
    let _ = PostMessageW(Some(hwnd), WM_NCLBUTTONUP, WPARAM(code as usize), at(x, y));
}
