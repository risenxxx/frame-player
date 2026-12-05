//! A live resize the pointer is doing, reported to the page as version 1's
//! `frameplayer://window-resizing` (macos_chrome.rs `keep_corner_in_live_resize`): the interface's
//! `chrome.resizing`, which takes every bar and floating surface away for the length of the drag and
//! brings them back on release.
//!
//! Skathi reports no live resize, so the page kept its bars up through one, and their work cost the
//! frames: with the interface shown a 1080p resize ran at 96–107 fps with frames over 33 ms, against
//! 113–117 and none with it hidden (measured, ui-port REPORT section 33).
//!
//! AppKit also calls a fullscreen transition a live resize; as in version 1, only a resize that a
//! press began counts, and none while a fullscreen transition is under way.

use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_core_foundation::CGRect;

use crate::sys::{on_main, Id};

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    static NSWindowWillStartLiveResizeNotification: Id;
    static NSWindowDidEndLiveResizeNotification: Id;
    static NSWindowWillEnterFullScreenNotification: Id;
    static NSWindowWillExitFullScreenNotification: Id;
    static NSWindowDidEnterFullScreenNotification: Id;
    static NSWindowDidExitFullScreenNotification: Id;
}

/// NSEventTypeLeftMouseDown, NSEventTypeLeftMouseDragged.
const LEFT_DOWN: usize = 1;
const LEFT_DRAGGED: usize = 6;
/// NSWindowStyleMaskResizable.
const RESIZABLE: usize = 1 << 3;

extern "C" {
    fn fpui_fs_end_size(w: *mut f64, h: *mut f64);
}

/// The picture is laid out in the window (f64 bits of its unit's `k`, 0: it is a film).
static LAID_OUT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The demo's backdrop is up, or gone (app.rs `fs_laid_out`).
pub fn set_laid_out(unit: f64) {
    LAID_OUT.store(if unit > 0.0 { unit.to_bits() } else { 0 }, Ordering::Relaxed);
    crate::child::set_fills(unit > 0.0);
}

/// What to hold through a transition from `from` to `to` (device pixels) for a picture that is laid
/// out in the window from its middle, in a unit of `min(h, k * w)`: the size of the drawable to hold,
/// to be shown filling the moving box.
///
/// Two sizes of such a picture are one picture at two scales about the middle, the scale being the
/// ratio of their units. A held frame that fills a box (the larger of the two ratios, centred, the
/// overhang cropped) is scaled by its height's ratio exactly when the box is no wider in shape than
/// the frame; so where the unit is the height at both ends, the frame held is one of the start's
/// height and of the wider of the two shapes, and filling is the right scale at every moment of the
/// way and at its end, with no bars to remove and no step when the next size draws. The same with
/// the axes exchanged where the unit is the width at both ends. A transition between the two cases
/// (an upright window to a wide screen) has no frame that fills to the right scale: `None`, and the
/// film's hold is what it gets.
///
/// Fitted, as a film is, the held frame was the right size too but stood between bars the next
/// frame did not have (20 pt each side from a 1100x706 window to a 1728x1084 screen, measured).
pub fn similar_hold(from: (f64, f64), to: (f64, f64), k: f64) -> Option<(u32, u32)> {
    if from.0 < 1.0 || from.1 < 1.0 || to.0 < 1.0 || to.1 < 1.0 || k <= 0.0 {
        return None;
    }
    let by_height = |s: (f64, f64)| k * s.0 >= s.1;
    let (a0, a1) = (from.0 / from.1, to.0 / to.1);
    if by_height(from) && by_height(to) {
        Some(((from.1 * a0.max(a1)).round() as u32, from.1.round() as u32))
    } else if !by_height(from) && !by_height(to) {
        Some((from.0.round() as u32, (from.0 / a0.min(a1)).round() as u32))
    } else {
        None
    }
}

/// `similar_hold` for the transition now starting, if the picture is one laid out in the window.
unsafe fn laid_out_hold(window: Id) -> Option<(u32, u32)> {
    let k = f64::from_bits(LAID_OUT.load(Ordering::Relaxed));
    if k <= 0.0 {
        return None;
    }
    let scale: f64 = msg_send![window, backingScaleFactor];
    let view: Id = msg_send![window, contentView];
    let b: CGRect = msg_send![view, bounds];
    let (mut w, mut h) = (0.0, 0.0);
    fpui_fs_end_size(&mut w, &mut h);
    similar_hold((b.size.width * scale, b.size.height * scale), (w * scale, h * scale), k)
}

static TRANSITION: AtomicBool = AtomicBool::new(false);
static RESIZING: AtomicBool = AtomicBool::new(false);
/// A live resize started in process by the test step `sweep:…:drag` (fullscreen.m), which has no event: it
/// counts as one a press began, so the page hears it as it hears a drag of an edge.
static TEST_DRAG: AtomicBool = AtomicBool::new(false);

/// fullscreen.m: the next live resizes are the test step's stand-in for a drag (until called with 0).
#[no_mangle]
pub extern "C" fn fp_live_resize_test_drag(on: i32) {
    TEST_DRAG.store(on != 0, Ordering::Relaxed);
}
/// The window's content size in device pixels before fullscreen (w << 32 | h).
static WINDOWED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub type Report = Arc<dyn Fn(bool) + Send + Sync>;

/// Observes every resizable window of the app; `report` hears each change of state.
pub fn watch(report: Report) {
    on_main(Duration::ZERO, move || unsafe {
        let center: Id = msg_send![class!(NSNotificationCenter), defaultCenter];
        let observe = |name: Id, block: &RcBlock<dyn Fn(NonNull<AnyObject>)>| {
            let token: Id = msg_send![center, addObserverForName: name, object: std::ptr::null_mut::<AnyObject>(),
                queue: std::ptr::null_mut::<AnyObject>(), usingBlock: &**block];
            // Kept for the life of the app.
            let _: Id = msg_send![token, retain];
        };
        let say = {
            let report = report.clone();
            move |on: bool| {
                if RESIZING.swap(on, Ordering::Relaxed) != on {
                    report(on);
                }
            }
        };
        let start: RcBlock<dyn Fn(NonNull<AnyObject>)> = RcBlock::new({
            let say = say.clone();
            move |note: NonNull<AnyObject>| {
                let window: Id = msg_send![note.as_ptr(), object];
                let mask: usize = msg_send![window, styleMask];
                if mask & RESIZABLE == 0 || TRANSITION.load(Ordering::Relaxed) {
                    return;
                }
                if TEST_DRAG.load(Ordering::Relaxed) {
                    say(true);
                    return;
                }
                // The press that began it is the event being handled as this is sent.
                let event: Id = msg_send![window, currentEvent];
                if event.is_null() {
                    return;
                }
                let kind: usize = msg_send![event, type];
                if kind == LEFT_DOWN || kind == LEFT_DRAGGED {
                    say(true);
                }
            }
        });
        let end: RcBlock<dyn Fn(NonNull<AnyObject>)> = RcBlock::new({
            let say = say.clone();
            move |_| say(false)
        });
        let enter: RcBlock<dyn Fn(NonNull<AnyObject>)> =
            RcBlock::new(|note: NonNull<AnyObject>| fs_will(msg_send![note.as_ptr(), object], true));
        let exit: RcBlock<dyn Fn(NonNull<AnyObject>)> =
            RcBlock::new(|note: NonNull<AnyObject>| fs_will(msg_send![note.as_ptr(), object], false));
        let settled: RcBlock<dyn Fn(NonNull<AnyObject>)> =
            RcBlock::new(|note: NonNull<AnyObject>| fs_did(msg_send![note.as_ptr(), object]));
        observe(NSWindowWillStartLiveResizeNotification, &start);
        observe(NSWindowDidEndLiveResizeNotification, &end);
        observe(NSWindowWillEnterFullScreenNotification, &enter);
        observe(NSWindowWillExitFullScreenNotification, &exit);
        observe(NSWindowDidEnterFullScreenNotification, &settled);
        observe(NSWindowDidExitFullScreenNotification, &settled);
    });
}

/// A fullscreen transition starts: AppKit's `Will` notification, or fullscreen.m's own call for the
/// kind without a Space. Through it (fullscreen.rs `mode`, not the fade) mpv's drawable keeps a size
/// and Core Animation scales the live layer (child.rs `freeze`); the stub hides the interface
/// (`data-fs-anim`). FPUI_FS_HOLD: `old` (default) the size before, `final` the size after, `none`
/// no hold. Main thread.
pub fn fs_will(window: Id, entering: bool) {
    log_uptime("will");
    TRANSITION.store(true, Ordering::Relaxed);
    let anim = crate::fullscreen::mode() != crate::fullscreen::Mode::Fade;
    let hold = std::env::var("FPUI_FS_HOLD").unwrap_or_default();
    // The demo's backdrop: its own hold, both ways (`similar_hold`). The film's path is below, as it was.
    let similar = if anim && hold.is_empty() { unsafe { laid_out_hold(window) } } else { None };
    if !entering {
        let w = WINDOWED.load(Ordering::Relaxed);
        if let Some(target) = similar {
            crate::child::freeze(Some(target), true);
        } else if anim && hold != "none" {
            crate::child::freeze((hold == "final" && w != 0).then_some(((w >> 32) as u32, w as u32)), true);
        }
        return;
    }
    unsafe {
        let scale: f64 = msg_send![window, backingScaleFactor];
        let view: Id = msg_send![window, contentView];
        let b: CGRect = msg_send![view, bounds];
        WINDOWED.store(((b.size.width * scale) as u64) << 32 | (b.size.height * scale) as u64, Ordering::Relaxed);
        let screen: Id = msg_send![window, screen];
        let sf: CGRect = if screen.is_null() { b } else { msg_send![screen, frame] };
        let target = ((sf.size.width * scale) as u32, (sf.size.height * scale) as u32);
        if let Some(target) = similar {
            crate::child::freeze(Some(target), true);
        } else if anim && hold != "none" {
            crate::child::freeze((hold == "final").then_some(target), false);
        }
    }
}

/// The transition is over (`Did`, either way, either kind): the one real resize. Main thread.
// What the video does around `Did` on the way in (measured with FPUI_VIDEO_LOG and a window
// capture, M3 Max, macOS 26, 1080p24 and 2160p60): the system shows none of the window's
// updates for 130-280 ms, from about 50-100 ms after `Did` (at times from just before it):
// the frames presented then never reach the screen, and Core Animation gives them no
// presented time. The way out has no such hole. Bare mpv in a window of its own has the
// same one with native fullscreen (132-213 ms, 4 entries of 4) and none without a Space
// (`--native-fs=no`: no gap over two frame intervals, 4 of 4), so it is the fullscreen
// Space's, not ours, and the glass's hold has no part in it (the same with
// FPUI_GLASS_SYNC=0). Tried and not kept, for no gain beyond the runs' spread: thawing
// 70-80 ms later, so that the drawables are remade inside the hole instead of in front
// of it; the drawable at the screen's size from the start (FPUI_FS_HOLD=final); the page
// left shown (FPUI_FS_PAGE=1). What does remove it is not entering a Space at all: fullscreen.m's
// kind without one (the same build and clips, 6 entries each: the longest gap on screen 50-75 ms
// against 175-250 at 1080p24, 33-67 against 175-217 at 2160p60, and no hole in a window capture).
pub fn fs_did(window: Id) {
    log_uptime("did");
    log_geometry(window, "at did");
    if std::env::var_os("FPUI_FS_LOG").is_some() {
        let w = window as usize;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(900));
            on_main(Duration::from_secs(1), move || log_geometry(w as Id, "did+900ms"));
        });
    }
    TRANSITION.store(false, Ordering::Relaxed);
    if crate::fullscreen::mode() != crate::fullscreen::Mode::Fade {
        crate::child::thaw();
    }
}

/// `FPUI_FS_LOG`: the window's frame, its content view and the video layer, to follow sizes across
/// fullscreen round trips (KNOWN-ISSUES 29).
fn log_geometry(window: Id, when: &str) {
    if std::env::var_os("FPUI_FS_LOG").is_none() || window.is_null() {
        return;
    }
    unsafe {
        let f: CGRect = msg_send![window, frame];
        let view: Id = msg_send![window, contentView];
        let b: CGRect = msg_send![view, bounds];
        eprintln!(
            "[fpui fs] {when}: window {:.0},{:.0} {:.0}x{:.0} content {:.0}x{:.0} {}",
            f.origin.x, f.origin.y, f.size.width, f.size.height, b.size.width, b.size.height, crate::child::geometry()
        );
    }
}

/// The fullscreen notifications on the system's uptime clock, for lining up captures.
fn log_uptime(what: &str) {
    if std::env::var_os("FPUI_FS_LOG").is_none() {
        return;
    }
    let t: f64 = unsafe {
        let pi: Id = msg_send![class!(NSProcessInfo), processInfo];
        msg_send![pi, systemUptime]
    };
    eprintln!("[fpui fs] {what} fullscreen at uptime {t:.3}");
}

#[cfg(test)]
mod tests {
    use super::similar_hold;

    /// Filling `held` into `layer` scales by the larger ratio; the picture's own scale is its units'.
    fn fill_is_the_unit_ratio(held: (u32, u32), layer: (f64, f64), k: f64) -> bool {
        let unit = |w: f64, h: f64| h.min(k * w);
        let fill = (layer.0 / held.0 as f64).max(layer.1 / held.1 as f64);
        let want = unit(layer.0, layer.1) / unit(held.0 as f64, held.1 as f64);
        (fill / want - 1.0).abs() < 1e-3
    }

    #[test]
    fn a_wide_window_to_a_wide_screen_holds_the_wider_shape_at_its_own_height() {
        // The grown onboarding window into the screen below the menu bar, device pixels.
        let (from, to) = ((2200.0, 1412.0), (3456.0, 2168.0));
        let held = similar_hold(from, to, 0.75).unwrap();
        assert_eq!(held, (2251, 1412));
        // Right at the start, at the end and half-way.
        for layer in [from, to, (2828.0, 1790.0)] {
            assert!(fill_is_the_unit_ratio(held, layer, 0.75), "{layer:?}");
        }
        // And back: the screen's frame is already the wider shape, so it is held as it is.
        let back = similar_hold(to, from, 0.75).unwrap();
        assert_eq!(back, (3456, 2168));
        for layer in [to, from, (2828.0, 1790.0)] {
            assert!(fill_is_the_unit_ratio(back, layer, 0.75), "{layer:?}");
        }
    }

    #[test]
    fn a_window_wider_than_the_screen_is_held_as_it_is_on_the_way_in_and_wider_on_the_way_out() {
        let (window, screen) = ((2200.0, 1322.0), (3456.0, 2168.0));
        assert_eq!(similar_hold(window, screen, 0.75), Some((2200, 1322)));
        let out = similar_hold(screen, window, 0.75).unwrap();
        assert_eq!(out, (3608, 2168));
        for layer in [screen, window] {
            assert!(fill_is_the_unit_ratio(out, layer, 0.75), "{layer:?}");
        }
    }

    #[test]
    fn two_upright_shapes_exchange_the_axes() {
        let held = similar_hold((1000.0, 1800.0), (1200.0, 2400.0), 0.75).unwrap();
        assert_eq!(held, (1000, 2000));
        for layer in [(1000.0, 1800.0), (1200.0, 2400.0)] {
            assert!(fill_is_the_unit_ratio(held, layer, 0.75), "{layer:?}");
        }
    }

    #[test]
    fn an_upright_window_to_a_wide_screen_is_left_to_the_film_s_hold() {
        assert_eq!(similar_hold((1000.0, 1800.0), (3456.0, 2168.0), 0.75), None);
        assert_eq!(similar_hold((2200.0, 1412.0), (0.0, 0.0), 0.75), None);
        assert_eq!(similar_hold((2200.0, 1412.0), (3456.0, 2168.0), 0.0), None);
    }
}
