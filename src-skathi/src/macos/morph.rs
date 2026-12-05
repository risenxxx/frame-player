//! The mini player's way in and out as one animated change of the window's frame (task 15; morph.m).
//!
//! Until beta.72 the way in and out was the frame in one call, the page laid out at the other mode in the
//! same turn, and Skathi's panel swapped in or out around it. On a real Mac the owner saw the stages that
//! leaves room for: the picture squeezed in the mini player, then a window of the wrong shape with the old
//! picture in its middle, then the picture stretched, then the right frame; and a mini player that landed
//! past the screen's edge. Here the window goes from one frame to the other in steps of one display frame,
//! while the picture is mpv's last drawable held and scaled with the window (child.rs `freeze`, as for the
//! fullscreen transition) and the page's views are hidden: there is no page frame to lay out mid-way, so
//! nothing but the picture shows, at its own shape, every frame. At the end the page is shown again
//! (`thaw`), laid out at the frame it has, and mpv draws at the window's size.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::json;

extern "C" {
    fn fpui_morph(
        win: *mut std::ffi::c_void,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        corner: std::ffi::c_int,
        pad: f64,
        ms: f64,
        step: extern "C" fn(),
        done: extern "C" fn(),
        out: *mut f64,
    ) -> std::ffi::c_int;
    fn fpui_morph_busy() -> std::ffi::c_int;
    fn fpui_window_frame(win: *mut std::ffi::c_void, out: *mut f64) -> std::ffi::c_int;
    fn fpui_morph_install();
    fn fpui_edges_install();
}

/// Skathi's panel takes the frame it is ordered in at, unconstrained by AppKit (morph.m `fp_constrain`), and its
/// edges show the resize cursor while another application is active (edges.m). Once, at start;
/// `FPUI_PANEL_CONSTRAIN=1` and `FPUI_EDGES_OFF=1` leave AppKit's own ways, for measuring against.
pub fn install() {
    let _ = main(|| unsafe {
        fpui_morph_install();
        // And the mini player's resize cursor while another application is active (edges.m).
        fpui_edges_install();
    });
}

/// The picture is held for a way (from `start` until `done`).
static HELD: AtomicBool = AtomicBool::new(false);

#[no_mangle]
extern "C" fn fpui_morph_window() -> *mut std::ffi::c_void {
    crate::child::window().cast()
}

extern "C" fn step() {
    crate::child::follow();
}

extern "C" fn done() {
    if HELD.swap(false, Ordering::Relaxed) {
        crate::child::thaw();
    }
}

fn main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    if unsafe { libc::pthread_main_np() } != 0 {
        return Some(work());
    }
    crate::sys::on_main(Duration::from_millis(500), work)
}

/// The window's frame to `x, y, w, h` (CSS px, `y` down from the primary screen's top: Skathi's
/// `getBounds`), or to the bottom right corner of its screen's visible frame `pad` in (`corner`), over
/// `ms`. `grow`: the picture is drawn at the size the window ends at from the start (the way out), else
/// at the size it has (the way in: a larger drawable scaled down). The answer is the frame it goes to,
/// inside its screen's visible frame, or null when there is no window to move.
#[allow(clippy::too_many_arguments)]
pub fn start(x: f64, y: f64, w: f64, h: f64, corner: bool, pad: f64, ms: f64, grow: bool) -> serde_json::Value {
    let answer = main(move || unsafe {
        let win = crate::child::window();
        if win.is_null() {
            return None;
        }
        let animate = ms > 0.0;
        if animate && !HELD.swap(true, Ordering::Relaxed) {
            let s = crate::child::scale();
            let target = grow.then(|| ((w * s).round().max(1.0) as u32, (h * s).round().max(1.0) as u32));
            // Fill on the way in: a window with bars around the picture shrinks to the picture's shape, and
            // filling crops the bars, never the picture. Fit on the way out, as the window it grows to shows it.
            crate::child::freeze(target, !grow);
        }
        let mut out = [0f64; 4];
        let r = fpui_morph(win.cast(), x, y, w, h, i32::from(corner), pad, ms, step, done, out.as_mut_ptr());
        if r != 1 && HELD.swap(false, Ordering::Relaxed) {
            crate::child::thaw();
        }
        (r != 0).then_some(out)
    })
    .flatten();
    match answer {
        Some([x, y, w, h]) => json!({ "x": x, "y": y, "width": w, "height": h }),
        None => serde_json::Value::Null,
    }
}

/// A way runs.
pub fn busy() -> bool {
    main(|| unsafe { fpui_morph_busy() != 0 }).unwrap_or(false)
}

/// The frame of the window the picture is in (CSS px, `y` down from the primary screen's top) and its
/// screen's scale, or null with no window. Not Skathi's `getBounds()`, which answers the window whose frame
/// is being committed: in a click on a menu's row, the menu's own window.
pub fn frame() -> serde_json::Value {
    let answer = main(|| unsafe {
        let win = crate::child::window();
        let mut out = [0f64; 5];
        (!win.is_null() && fpui_window_frame(win.cast(), out.as_mut_ptr()) != 0).then_some(out)
    })
    .flatten();
    match answer {
        Some([x, y, w, h, scale]) => json!({ "x": x, "y": y, "width": w, "height": h, "scale": scale }),
        None => serde_json::Value::Null,
    }
}
