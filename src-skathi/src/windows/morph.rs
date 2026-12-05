//! The mini player's way in and out, its change of shape and the fit to a picture's shape, as one animated change
//! of the window's frame by the host (task 15; the Windows side of macOS's `morph.m`, KNOWN-ISSUES 83).
//!
//! Before, the frame was set in one call (the way in and out) or glided by Skathi from the page's own frames (a
//! fit): each step of a glide was a full layout of the page at the step's size, 14-44 steps a second with holds
//! of over 100 ms. Here a thread of ours steps `SetWindowPos` once per compositor frame (the wait for the frame is
//! the one `size_jump` already does in WM_WINDOWPOSCHANGING), eased by the time the step will be shown. For each
//! step the video's box is the new client area, committed with the window's rect (`SkVisual::jump_to`), and the
//! chain's picture is scaled to where mpv will put it in that box (`fit`), so it keeps its shape every frame. The
//! engine is not told of the size until the end (`WITHHELD`: its WM_SIZE is kept from it), so the page is not laid
//! out at any step, and a cover over the page (`Cover`, KNOWN-ISSUES 80) shows only the picture on black until the
//! page's first frame at the end size has been presented.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromRect, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetWindowRect, IsIconic, IsZoomed, SendMessageW, SetWindowPos, SIZE_RESTORED, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER, WM_SIZE,
};

use crate::mpv::SkVisual;

/// A way runs: from `start` until the engine has been told of the end size.
static BUSY: AtomicBool = AtomicBool::new(false);

/// The engine's WM_SIZE is kept from it (sys.rs `resizing_proc`): the window's steps are not the page's.
pub static WITHHELD: AtomicBool = AtomicBool::new(false);

/// A step of ours is being applied (around `SetWindowPos`).
static STEPPING: AtomicBool = AtomicBool::new(false);

/// A change of the window's size that is not a step of ours came during a way (a `setBounds` of the page's, the
/// system's, another program's): the way is given up where it is, and the engine hears of that change and every
/// later one, so that it never lays the page out at a size the window no longer has.
static GIVEN_UP: AtomicBool = AtomicBool::new(false);

/// In WM_WINDOWPOSCHANGING, for a change of size, before anything else sees it (sys.rs). On the window's thread.
pub fn foreign_size_change() {
    if WITHHELD.load(Ordering::Relaxed) && !STEPPING.load(Ordering::Relaxed) {
        WITHHELD.store(false, Ordering::Relaxed);
        GIVEN_UP.store(true, Ordering::Relaxed);
        if log_on() {
            eprintln!("[frameplayer morph] given up: a size change not of ours");
        }
    }
}

/// `FPUI_MORPH=0`: no host way on Windows; the page takes the frame in one call, as before.
fn on() -> bool {
    static M: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *M.get_or_init(|| !std::env::var("FPUI_MORPH").is_ok_and(|v| v == "0"))
}

/// `FPUI_MORPH_SYNC=handler`: each step waits for the compositor inside its WM_WINDOWPOSCHANGING, as a one-step
/// change does (`size_jump`), rather than on our thread before the step is sent (the default, `worker`).
pub fn worker_sync() -> bool {
    static M: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *M.get_or_init(|| !std::env::var("FPUI_MORPH_SYNC").is_ok_and(|v| v == "handler"))
}

/// `FPUI_MORPH_LOG=1`: every step on stderr (when it was asked for, the rect, how long `SetWindowPos` took).
fn log_on() -> bool {
    static M: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *M.get_or_init(|| std::env::var("FPUI_MORPH_LOG").is_ok_and(|v| v == "1"))
}

/// Cubic ease in and out, as the Mac's way.
fn ease(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

/// A frame (x, y, w, h) moved whole into `area` and no larger than it, each axis on its own (as the page's
/// `insideArea`), by the outer frame, its invisible border included, as the edge snap counts it.
fn inside(f: [i32; 4], area: RECT) -> [i32; 4] {
    let (aw, ah) = (area.right - area.left, area.bottom - area.top);
    let (w, h) = (f[2].min(aw).max(1), f[3].min(ah).max(1));
    let x = f[0].max(area.left).min(area.right - w);
    let y = f[1].max(area.top).min(area.bottom - h);
    [x, y, w, h]
}

/// The step of a way from `a` to `b` at eased fraction `e`.
fn between(a: [i32; 4], b: [i32; 4], e: f64) -> [i32; 4] {
    let mut r = [0; 4];
    for i in 0..4 {
        r[i] = (f64::from(a[i]) + (f64::from(b[i]) - f64::from(a[i])) * e).round() as i32;
    }
    r
}

unsafe fn work_area(monitor: windows::Win32::Graphics::Gdi::HMONITOR) -> Option<RECT> {
    let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    GetMonitorInfoW(monitor, &mut info).as_bool().then_some(info.rcWork)
}

/// The compositor's refresh period (DWM's timing), 1/60 s when unknown.
fn refresh_period() -> Duration {
    use windows::Win32::Graphics::Dwm::{DwmGetCompositionTimingInfo, DWM_TIMING_INFO};
    let mut t = DWM_TIMING_INFO { cbSize: std::mem::size_of::<DWM_TIMING_INFO>() as u32, ..Default::default() };
    // SAFETY: an out parameter; the null window asks for the desktop's composition.
    let ok = unsafe { DwmGetCompositionTimingInfo(HWND::default(), &mut t) }.is_ok();
    if ok && t.rateRefresh.uiNumerator > 0 && t.rateRefresh.uiDenominator > 0 {
        let hz = f64::from(t.rateRefresh.uiNumerator) / f64::from(t.rateRefresh.uiDenominator);
        if (20.0..=1000.0).contains(&hz) {
            return Duration::from_secs_f64(1.0 / hz);
        }
    }
    Duration::from_secs_f64(1.0 / 60.0)
}

/// The window's frame to `x, y, w, h` (CSS px of the virtual screen, the outer frame, as `host/window.ts` divides
/// physical px by the scale), or to the bottom right corner of the work area of the monitor the window is on,
/// `pad` CSS px in (`corner`), over `ms`, kept inside that work area. `grow`: the chain is made at the end size from
/// the start (the way out: the picture is sharp at the end), else it keeps its size until the end. The answer is
/// the frame it goes to, in the same CSS px, or null where the host does not do it (the page takes the old path).
#[allow(clippy::too_many_arguments)]
pub fn start(sk: &Arc<Mutex<SkVisual>>, hwnd: isize, x: f64, y: f64, w: f64, h: f64, corner: bool, pad: f64, ms: f64, grow: bool) -> Value {
    if !on() || hwnd == 0 || BUSY.load(Ordering::Relaxed) || !(w > 0.0 && h > 0.0) {
        return Value::Null;
    }
    let win = HWND(hwnd as *mut _);
    // SAFETY: queries about our own window and its monitor; out parameters.
    let (k, from, area, client) = unsafe {
        if IsIconic(win).as_bool() || IsZoomed(win).as_bool() {
            return Value::Null;
        }
        let k = f64::from(GetDpiForWindow(win).max(96)) / 96.0;
        let mut r = RECT::default();
        if GetWindowRect(win, &mut r).is_err() {
            return Value::Null;
        }
        let mut c = RECT::default();
        let _ = GetClientRect(win, &mut c);
        let from = [r.left, r.top, r.right - r.left, r.bottom - r.top];
        let (tw, th) = ((w * k).round() as i32, (h * k).round() as i32);
        let monitor = if corner {
            MonitorFromWindow(win, MONITOR_DEFAULTTONEAREST)
        } else {
            let asked = RECT { left: (x * k).round() as i32, top: (y * k).round() as i32, right: (x * k).round() as i32 + tw, bottom: (y * k).round() as i32 + th };
            MonitorFromRect(&asked, MONITOR_DEFAULTTONEAREST)
        };
        let Some(area) = work_area(monitor) else { return Value::Null };
        (k, from, area, (c.right - c.left, c.bottom - c.top))
    };
    let (tw, th) = ((w * k).round() as i32, (h * k).round() as i32);
    let p = (pad * k).round() as i32;
    let asked = if corner { [area.right - tw - p, area.bottom - th - p, tw, th] } else { [(x * k).round() as i32, (y * k).round() as i32, tw, th] };
    let to = inside(asked, area);
    let answer = json!({ "x": f64::from(to[0]) / k, "y": f64::from(to[1]) / k, "width": f64::from(to[2]) / k, "height": f64::from(to[3]) / k });
    if ms <= 0.0 || to == from {
        return Value::Null;
    }
    // The end's client size: the frame's own border is the same at both ends.
    let end_client = ((to[2] - (from[2] - client.0)).max(1) as u32, (to[3] - (from[3] - client.1)).max(1) as u32);
    // SAFETY: on the page's thread, with the composition objects the layer owns.
    if !unsafe { sk.lock().unwrap().morph_begin(hwnd, grow.then_some(end_client)) } {
        return Value::Null;
    }
    BUSY.store(true, Ordering::Relaxed);
    GIVEN_UP.store(false, Ordering::Relaxed);
    WITHHELD.store(true, Ordering::Relaxed);
    let sk = sk.clone();
    let ms = Duration::from_secs_f64(ms / 1000.0);
    std::thread::spawn(move || run(sk, hwnd, from, to, ms));
    answer
}

/// A way runs.
pub fn busy() -> bool {
    BUSY.load(Ordering::Relaxed)
}

/// The steps, on a thread of ours: `SetWindowPos` is sent to the window's thread and returns once it has been
/// handled there, after the compositor's frame (`size_jump`'s wait), so one step goes with each desktop frame.
fn run(sk: Arc<Mutex<SkVisual>>, hwnd: isize, from: [i32; 4], to: [i32; 4], ms: Duration) {
    let win = HWND(hwnd as *mut _);
    let period = refresh_period();
    // The way out: the chain at the end size is made, drawn and taken before the first step (at most 150 ms). Made
    // while the steps ran, it held them 29-50 ms at the start of every way out (measured), a stop in the motion; here
    // the picture stands at its place with the page covered, and the way that follows is even.
    let waited = Instant::now();
    while waited.elapsed() < Duration::from_millis(150) && !sk.lock().unwrap().morph_ready() {
        std::thread::sleep(Duration::from_millis(2));
    }
    if log_on() {
        eprintln!("[frameplayer morph] chain ready after {:.1} ms", waited.elapsed().as_secs_f64() * 1000.0);
    }
    let begun = Instant::now();
    let mut last = from;
    let mut steps = 0u32;
    let worker = worker_sync();
    loop {
        if worker {
            // Each step is sent as a compositor frame begins, so that the window's thread has the frame to apply it
            // and commit the picture's box with it.
            // SAFETY: no arguments; returns when the compositor has finished a frame.
            let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
        }
        // Eased by when the step will be on screen: the next compositor frame.
        let t = ((begun.elapsed() + period).as_secs_f64() / ms.as_secs_f64()).min(1.0);
        let r = if t >= 1.0 { to } else { between(from, to, ease(t)) };
        if GIVEN_UP.load(Ordering::Relaxed) {
            break;
        }
        let asked = Instant::now();
        if r != last {
            STEPPING.store(true, Ordering::Relaxed);
            // SAFETY: our own window; the call is sent to its thread and waits for it.
            let _ = unsafe { SetWindowPos(win, None, r[0], r[1], r[2], r[3], SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER) };
            STEPPING.store(false, Ordering::Relaxed);
            steps += 1;
        }
        let took = asked.elapsed();
        if log_on() {
            eprintln!("[frameplayer morph] {:.1} step {r:?} set {:.2} ms", begun.elapsed().as_secs_f64() * 1000.0, took.as_secs_f64() * 1000.0);
        }
        // A step that only moved the window (or none) did not wait for the compositor: wait here. (A step that
        // changed the size waited in its WM_WINDOWPOSCHANGING; one that came back at once had come at the end of a
        // frame, and a second wait here lost the next one: 105-130 steps a second at 240 Hz, measured.)
        if !worker && (r[2], r[3]) == (last[2], last[3]) {
            // SAFETY: no arguments; returns when the compositor has finished a frame.
            let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
        }
        last = r;
        if t >= 1.0 || begun.elapsed() > ms + Duration::from_secs(1) {
            break;
        }
    }
    // SAFETY: the layer's own objects, under its lock.
    unsafe { sk.lock().unwrap().morph_end() };
    let given_up = GIVEN_UP.swap(false, Ordering::Relaxed);
    WITHHELD.store(false, Ordering::Relaxed);
    // The engine hears of the end size once: one layout of the page, at the frame it is for. (Given up, it has
    // already heard of the change that ended the way.)
    let mut c = RECT::default();
    // SAFETY: our own window; an out parameter; a message to our own window, handled on its thread.
    unsafe {
        let _ = GetClientRect(win, &mut c);
        if !given_up {
            let size = ((c.bottom as u32 & 0xffff) << 16) | (c.right as u32 & 0xffff);
            SendMessageW(win, WM_SIZE, Some(WPARAM(SIZE_RESTORED as usize)), Some(LPARAM(size as isize)));
        }
    }
    if log_on() {
        eprintln!("[frameplayer morph] end after {:.1} ms, {steps} steps, client {}x{}", begun.elapsed().as_secs_f64() * 1000.0, c.right, c.bottom);
    }
    BUSY.store(false, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_way_is_eased_from_one_end_to_the_other() {
        assert_eq!(ease(0.0), 0.0);
        assert_eq!(ease(1.0), 1.0);
        assert!((ease(0.5) - 0.5).abs() < 1e-9);
        assert!(ease(0.25) < 0.25 && ease(0.75) > 0.75);
        assert_eq!(between([0, 0, 100, 50], [100, 50, 300, 150], 0.5), [50, 25, 200, 100]);
    }

    #[test]
    fn the_frame_ends_whole_inside_the_work_area() {
        let area = RECT { left: 0, top: 0, right: 3840, bottom: 2100 };
        assert_eq!(inside([3500, 1900, 640, 360], area), [3200, 1740, 640, 360]);
        assert_eq!(inside([-30, -5, 640, 360], area), [0, 0, 640, 360]);
        assert_eq!(inside([10, 10, 5000, 3000], area), [0, 0, 3840, 2100]);
    }
}
