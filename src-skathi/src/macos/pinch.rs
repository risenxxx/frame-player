//! A trackpad pinch is the window's size, as in version 1 (window_shape.rs `pinch_frame`,
//! macos_chrome.rs `watch_pinch`): the arithmetic here, the monitor that feeds it in pinch.m.
//!
//! Each step is the frame the gesture began with, scaled about its own center by the scale the
//! gesture has accumulated, never the previous step scaled a little more: spread and brought back,
//! the fingers put the window exactly where it was, and a step lost to a busy main thread costs
//! nothing. The page's own handler did the opposite (the stub's `wheel` listener, still the path
//! with `FPUI_PINCH=page`): every event scaled the bounds Skathi last published, which are a frame
//! or more old, and the frame it asked for was set a turn of the main loop later. Two events inside
//! one frame started from the same size, so the first was lost; the corner was moved by half of the
//! growth asked for whether or not the size was granted, so at a limit the window slid sideways; and
//! each step rounded on top of the last. Measured, pinch-resize notes.
//!
//! Whole points, and never a frame the window already has: version 1's three crashes inside
//! AppKit's `_setFrameCommon:` came from a fractional frame at the height the window already had.

use std::ffi::c_int;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use crate::sys::on_main;

/// A rectangle in AppKit's screen coordinates (points, y up).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where a pinch has taken the window, and how far it really went.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pinched {
    pub frame: Frame,
    /// The scale the window took: `scale` as asked, or where the floor or the ceiling stopped it,
    /// before rounding. The gesture carries this one on, not the one it asked for: at the limit the
    /// fingers keep spreading while the window stands, and with that surplus banked, closing them
    /// first paid it back before the window moved. Before rounding, or a slow pinch under half a
    /// point a step would be dropped at every step and never add up.
    pub scale: f64,
}

/// `start` scaled about its own center by `scale`, in `start`'s shape, no smaller than `min` and no
/// larger than `max` (each as a size of that shape, not per axis; a zero is no limit), no larger than
/// `area` and inside it, on whole points.
///
/// Inside the area means that it grows about its center until an edge stops it, and away from that
/// edge from then on: the mini player in a corner grows out of the corner, one in the middle of the
/// screen grows as the window does until it reaches an edge.
///
/// `hold` (the mini player): an edge of the area the window began the gesture at is kept on the way
/// down as well, so one in a corner shrinks into the corner instead of away from it, and its snap has
/// nothing to pull back. A window as wide as the area keeps its center on that axis.
///
/// The area is at least where the window already is: one put past the margin (the green button, an
/// edge drag) is not pulled back, it grows no further and shrinks in place; `max` likewise is at least
/// the start's size. The area wins over the minimum where the two disagree. A scale that is not a
/// positive finite number leaves the window where the gesture found it.
pub fn pinch_frame(start: Frame, scale: f64, min: (f64, f64), max: (f64, f64), hold: bool, area: Frame) -> Pinched {
    if !scale.is_finite() || scale <= 0.0 || start.w <= 0.0 || start.h <= 0.0 {
        return Pinched { frame: start, scale: 1.0 };
    }
    let area = {
        let x = area.x.min(start.x);
        let y = area.y.min(start.y);
        Frame { x, y, w: (area.x + area.w).max(start.x + start.w) - x, h: (area.y + area.h).max(start.y + start.h) - y }
    };
    let mut scale = scale;
    let cap = f64::min(
        if max.0 > 0.0 { max.0.max(start.w) / (start.w * scale) } else { f64::INFINITY },
        if max.1 > 0.0 { max.1.max(start.h) / (start.h * scale) } else { f64::INFINITY },
    );
    if cap < 1.0 {
        scale *= cap;
    }
    let floor = f64::max(
        if min.0 > 0.0 { min.0 / (start.w * scale) } else { 0.0 },
        if min.1 > 0.0 { min.1 / (start.h * scale) } else { 0.0 },
    );
    if floor > 1.0 {
        scale *= floor;
    }
    let ceiling = f64::min(area.w / (start.w * scale), area.h / (start.h * scale));
    if ceiling < 1.0 && ceiling > 0.0 {
        scale *= ceiling;
    }
    // The size first and the corner from the center it keeps, each rounded on its own: rounding four
    // edges lets a size and a corner round apart, and a still edge tick.
    let w = (start.w * scale).round();
    let h = (start.h * scale).round();
    let mut x = (start.x + start.w / 2.0 - w / 2.0).round();
    let mut y = (start.y + start.h / 2.0 - h / 2.0).round();
    if hold {
        // Whole points either side, so an edge put there by a rounding counts.
        let near = |a: f64, b: f64| (a - b).abs() < 1.0;
        let (left, right) = (near(start.x, area.x), near(start.x + start.w, area.x + area.w));
        let (bottom, top) = (near(start.y, area.y), near(start.y + start.h, area.y + area.h));
        if left != right {
            x = if left { start.x } else { start.x + start.w - w };
        }
        if bottom != top {
            y = if bottom { start.y } else { start.y + start.h - h };
        }
    }
    // Inside the area, the far edge first and the near one last: where the window is wider than the
    // area by a rounding, the near edge is the one to keep.
    if x + w > area.x + area.w {
        x = area.x + area.w - w;
    }
    if y + h > area.y + area.h {
        y = area.y + area.h - h;
    }
    if x < area.x {
        x = area.x;
    }
    if y < area.y {
        y = area.y;
    }
    Pinched { frame: Frame { x, y, w, h }, scale }
}

/// What bounds a pinch besides the screen: the window's minimum, the most it may be (0: none), and
/// whether the edges it began at are kept (`hold`, nonzero). See [`pinch_frame`].
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub min_w: f64,
    pub min_h: f64,
    pub max_w: f64,
    pub max_h: f64,
    pub hold: c_int,
}

/// [`pinch_frame`] for pinch.m.
#[unsafe(no_mangle)]
extern "C" fn fpui_pinch_frame(start: Frame, scale: f64, limits: Limits, area: Frame) -> Pinched {
    pinch_frame(start, scale, (limits.min_w, limits.min_h), (limits.max_w, limits.max_h), limits.hold != 0, area)
}

extern "C" {
    fn fpui_pinch_install(report: extern "C" fn(c_int), native: c_int);
    fn fpui_pinch_mode(resize: c_int, max_share: f64, hold: c_int);
}

/// Whether the host takes the pinch (the default). `FPUI_PINCH=page` leaves it to the page's own
/// handler, as before 2.0.0-beta.41, for measuring against.
pub fn native() -> bool {
    std::env::var("FPUI_PINCH").map_or(true, |v| v != "page")
}

/// The page's last word on what a pinch does (`window_pinch_mode`): the window's size, or whatever
/// the page makes of it (the zoom), and the most of the screen's visible area the window may take
/// each way (the mini player's half; 0 for none), and whether the edges a gesture begins at are kept
/// (`hold`, the mini player's corner). `false` when the page has to see to it itself. Any thread.
pub fn set_mode(resize: bool, max_share: f64, hold: bool) -> bool {
    if !native() {
        return false;
    }
    let share = if max_share.is_finite() && max_share > 0.0 { max_share } else { 0.0 };
    unsafe { fpui_pinch_mode(c_int::from(resize), share, c_int::from(hold)) };
    true
}

pub type Report = Arc<dyn Fn(bool) + Send + Sync>;

static REPORT: OnceLock<Report> = OnceLock::new();

extern "C" fn report(on: c_int) {
    if let Some(r) = REPORT.get() {
        r(on != 0);
    }
}

/// Watches the trackpad for a pinch and takes it when it is the window's. `report` hears a resize
/// by pinch begin and end (main thread), as live_resize.rs reports one by the pointer.
pub fn watch(f: Report) {
    let _ = REPORT.set(f);
    on_main(Duration::ZERO, || unsafe { fpui_pinch_install(report, c_int::from(native())) });
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESK: Frame = Frame { x: 0.0, y: 0.0, w: 1728.0, h: 1000.0 };
    const NO_FLOOR: (f64, f64) = (0.0, 0.0);
    const NO_CAP: (f64, f64) = (0.0, 0.0);

    fn frame(x: f64, y: f64, w: f64, h: f64) -> Frame {
        Frame { x, y, w, h }
    }

    fn center(f: Frame) -> (f64, f64) {
        (f.x + f.w / 2.0, f.y + f.h / 2.0)
    }

    /// A gesture as pinch.m runs it: the scale carried on is the one the window took.
    fn gesture(start: Frame, steps: &[f64], min: (f64, f64), hold: bool, area: Frame) -> Vec<Frame> {
        let mut scale = 1.0;
        steps
            .iter()
            .map(|m| {
                scale *= 1.0 + m;
                let p = pinch_frame(start, scale, min, NO_CAP, hold, area);
                scale = p.scale;
                p.frame
            })
            .collect()
    }

    #[test]
    fn a_pinch_scales_about_the_center() {
        let start = frame(400.0, 300.0, 800.0, 450.0);
        let out = pinch_frame(start, 1.5, NO_FLOOR, NO_CAP, false, DESK).frame;
        assert_eq!(out, frame(200.0, 188.0, 1200.0, 675.0));
        let (cx, cy) = center(out);
        assert!((cx - 800.0).abs() <= 0.5 && (cy - 525.0).abs() <= 0.5);
    }

    #[test]
    fn a_round_trip_returns_to_the_start() {
        // Out to 1.4 and back in 120 uneven steps each way: the product is 1, the frame the start.
        let start = frame(295.0, 213.0, 1137.0, 640.0);
        let n = 120;
        let mut steps = Vec::new();
        let mut at = 1.0_f64;
        for k in 1..=2 * n {
            let t = k as f64 / n as f64;
            let wobble = 1.0 + 0.004 * ((k * 37 % 11) as f64 - 5.0);
            let to = if k == 2 * n { 1.0 } else { (1.0 + 0.4 * (1.0 - (t - 1.0).abs())) * wobble };
            steps.push(to / at - 1.0);
            at = to;
        }
        let frames = gesture(start, &steps, NO_FLOOR, false, DESK);
        assert_eq!(*frames.last().unwrap(), start);
        // And no step on the way is off the start's center by more than a rounding.
        for f in &frames {
            let (cx, cy) = center(*f);
            assert!((cx - 863.5).abs() <= 0.5 && (cy - 533.0).abs() <= 0.5, "{f:?}");
        }
    }

    #[test]
    fn steps_in_one_direction_never_go_back() {
        let start = frame(295.0, 213.0, 1137.0, 640.0);
        let frames = gesture(start, &[0.003; 150], NO_FLOOR, false, DESK);
        for pair in frames.windows(2) {
            assert!(pair[1].w >= pair[0].w && pair[1].h >= pair[0].h);
            assert!(pair[1].x <= pair[0].x && pair[1].y <= pair[0].y);
        }
        // A slow pinch, under half a point a step, still adds up.
        assert!(frames.last().unwrap().w > 1700.0);
    }

    #[test]
    fn whole_points_whatever_the_scale() {
        let start = frame(401.0, 299.0, 801.0, 451.0);
        for scale in [0.37, 0.75, 0.999, 1.001, 1.0625, 1.3333, 1.9] {
            let out = pinch_frame(start, scale, NO_FLOOR, NO_CAP, false, DESK).frame;
            for v in [out.x, out.y, out.w, out.h] {
                assert_eq!(v, v.round(), "{scale}: {out:?}");
            }
        }
        assert_eq!(pinch_frame(start, 1.0, NO_FLOOR, NO_CAP, false, DESK).frame, start);
    }

    #[test]
    fn the_minimum_is_a_size_of_the_shape() {
        // 800x450 pinched down to a tenth; the minimum is 480x320, which is not 16:9: the height
        // decides, and the width follows the shape.
        let out = pinch_frame(frame(400.0, 300.0, 800.0, 450.0), 0.1, (480.0, 320.0), NO_CAP, false, DESK);
        assert_eq!((out.frame.w, out.frame.h), (569.0, 320.0));
        assert!((out.scale - 320.0 / 450.0).abs() < 1e-12);
        assert!((center(out.frame).0 - 800.0).abs() <= 0.5);
    }

    #[test]
    fn the_area_stops_it_and_keeps_it_inside() {
        let out = pinch_frame(frame(400.0, 300.0, 800.0, 450.0), 3.0, NO_FLOOR, NO_CAP, false, DESK).frame;
        assert_eq!((out.w, out.h), (1728.0, 972.0));
        assert!(out.x >= DESK.x && out.x + out.w <= DESK.x + DESK.w);
        assert!(out.y >= DESK.y && out.y + out.h <= DESK.y + DESK.h);
        // Near a corner: it grows, and is moved inside rather than cut.
        let near = pinch_frame(frame(1500.0, 800.0, 200.0, 112.0), 3.0, NO_FLOOR, NO_CAP, false, DESK).frame;
        assert_eq!((near.w, near.h), (600.0, 336.0));
        assert_eq!((near.x + near.w, near.y + near.h), (1728.0, 1000.0));
    }

    #[test]
    fn at_a_limit_the_window_stands_and_answers_at_once() {
        let start = frame(400.0, 300.0, 800.0, 450.0);
        let min = (480.0, 270.0);
        // Spread far past the ceiling, then closed a little: it moves with the first step back.
        let at_limit = pinch_frame(start, 5.0, min, NO_CAP, false, DESK);
        let further = pinch_frame(start, at_limit.scale * 1.2, min, NO_CAP, false, DESK);
        assert_eq!(further.frame, at_limit.frame);
        let back = pinch_frame(start, further.scale * 0.95, min, NO_CAP, false, DESK).frame;
        assert!(back.w < at_limit.frame.w);
        // The same at the floor, and nothing slides while it stands.
        let floor = pinch_frame(start, 0.01, min, NO_CAP, false, DESK);
        let lower = pinch_frame(start, floor.scale * 0.5, min, NO_CAP, false, DESK);
        assert_eq!(lower.frame, floor.frame);
        assert_eq!((floor.frame.w, floor.frame.h), (480.0, 270.0));
        assert_eq!(center(floor.frame), center(start));
        assert!(pinch_frame(start, lower.scale * 1.05, min, NO_CAP, false, DESK).frame.w > 480.0);
    }

    #[test]
    fn a_window_past_the_margin_is_not_pulled_back() {
        let margin = frame(24.0, 24.0, 1680.0, 952.0);
        let zoomed = frame(0.0, 14.0, 1728.0, 972.0);
        assert_eq!(pinch_frame(zoomed, 1.0, NO_FLOOR, NO_CAP, false, margin).frame, zoomed);
        assert_eq!(pinch_frame(zoomed, 1.3, NO_FLOOR, NO_CAP, false, margin).frame, zoomed);
        let smaller = pinch_frame(zoomed, 0.9, NO_FLOOR, NO_CAP, false, margin).frame;
        assert!(smaller.w < zoomed.w && (center(smaller).0 - center(zoomed).0).abs() <= 0.5);
    }

    #[test]
    fn a_mini_player_in_a_corner_grows_out_of_it() {
        // The mini player's place: the bottom-right corner of the margin (AppKit's y is up).
        let margin = frame(24.0, 24.0, 1680.0, 952.0);
        let start = frame(1704.0 - 420.0, 24.0, 420.0, 236.0);
        let frames = gesture(start, &[0.01; 30], NO_FLOOR, false, margin);
        for f in &frames {
            assert_eq!((f.x + f.w, f.y), (1704.0, 24.0), "{f:?}");
        }
        assert!(frames.last().unwrap().w > 500.0);
    }

    #[test]
    fn away_from_the_edges_it_grows_about_its_center_until_one_stops_it() {
        let margin = frame(24.0, 24.0, 1680.0, 952.0);
        // 100 points from the right edge, far from the others.
        let start = frame(1704.0 - 100.0 - 400.0, 400.0, 400.0, 225.0);
        let frames = gesture(start, &[0.01; 60], NO_FLOOR, false, margin);
        let (cx, cy) = center(start);
        let mut met = false;
        for f in &frames {
            if f.x + f.w < 1704.0 {
                assert!(!met, "it left the edge it met: {f:?}");
                assert!((center(*f).0 - cx).abs() <= 0.5, "{f:?}");
            } else {
                met = true;
                assert_eq!(f.x + f.w, 1704.0);
            }
            // Vertically it stays about its center all the way.
            assert!((center(*f).1 - cy).abs() <= 0.5, "{f:?}");
        }
        assert!(met);
    }

    #[test]
    fn the_most_it_may_take_is_a_size_of_the_shape() {
        let start = frame(1284.0, 24.0, 420.0, 236.0);
        // Half of a 1728x1000 screen each way: the width decides for a 16:9 picture.
        let out = pinch_frame(start, 4.0, NO_FLOOR, (864.0, 500.0), false, DESK);
        assert_eq!((out.frame.w, out.frame.h), (864.0, 485.0));
        assert!((out.scale - 864.0 / 420.0).abs() < 1e-12);
        // At the limit it answers the first step back.
        assert!(pinch_frame(start, out.scale * 0.95, NO_FLOOR, (864.0, 500.0), false, DESK).frame.w < 864.0);
        // Larger already (an edge drag): it grows no further and shrinks in place.
        let big = frame(400.0, 300.0, 1000.0, 562.0);
        assert_eq!(pinch_frame(big, 1.3, NO_FLOOR, (864.0, 500.0), false, DESK).frame, big);
        assert!(pinch_frame(big, 0.9, NO_FLOOR, (864.0, 500.0), false, DESK).frame.w < 1000.0);
    }

    #[test]
    fn a_held_corner_is_kept_on_the_way_down_too() {
        let margin = frame(24.0, 24.0, 1680.0, 952.0);
        let start = frame(1704.0 - 546.0, 24.0, 546.0, 307.0);
        // Down and back up in one gesture: the corner never moves, and the round trip ends at the start.
        let mut steps = vec![-0.01; 20];
        steps.extend(std::iter::repeat_n(1.0 / 0.99 - 1.0, 20));
        let frames = gesture(start, &steps, NO_FLOOR, true, margin);
        for f in &frames {
            assert_eq!((f.x + f.w, f.y), (1704.0, 24.0), "{f:?}");
        }
        assert_eq!(*frames.last().unwrap(), start);
        // Unheld, the same window shrinks about its center, as the window does.
        let free = pinch_frame(start, 0.8, NO_FLOOR, NO_CAP, false, margin).frame;
        assert!(free.x + free.w < 1704.0 && free.y > 24.0);
        // Away from every edge, holding changes nothing.
        let mid = frame(600.0, 300.0, 420.0, 236.0);
        assert_eq!(pinch_frame(mid, 0.8, NO_FLOOR, NO_CAP, true, margin), pinch_frame(mid, 0.8, NO_FLOOR, NO_CAP, false, margin));
        // As wide as the area: the center on that axis.
        let wide = frame(24.0, 24.0, 1680.0, 945.0);
        let down = pinch_frame(wide, 0.5, NO_FLOOR, NO_CAP, true, margin).frame;
        assert_eq!(down.x, 444.0);
    }

    #[test]
    fn nonsense_leaves_the_window_alone() {
        let start = frame(400.0, 300.0, 800.0, 450.0);
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(pinch_frame(start, scale, NO_FLOOR, NO_CAP, false, DESK), Pinched { frame: start, scale: 1.0 });
        }
    }
}
