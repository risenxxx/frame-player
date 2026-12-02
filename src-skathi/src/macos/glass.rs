//! Prototype: what a glass control bar costs (FPUI_GLASS). The page (tauri-stub.ts, Overrides.svelte)
//! styles the bar as a rounded translucent panel for every mode; this module serves the two modes
//! the page cannot draw itself, through `<sk-layer name="glass">` placed inside the bar:
//!
//! - `native`: an NSVisualEffectView (within-window blending) between mpv's layer and the page, at
//!   the bar's box. Core Animation blurs whatever lies under it, mpv's layer included.
//! - `mpv`: no view; the box goes to the render thread, which blurs that region of each drawable
//!   in the command buffer that presents it (glass.m).
//!
//! `css` (`backdrop-filter`) and `lens` (`--shading: lens(…)`) are the page's alone.
//! FPUI_GLASS_STATS=1 prints the present command buffers' GPU time and the presented-time gaps.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering};
use std::sync::OnceLock;

use objc2::runtime::AnyObject;
use objc2::{class, msg_send};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_quartz_core::CATransaction;
use raw_window_handle::RawWindowHandle;

extern "C" {
    fn fp_glass_encode(cb: *mut c_void, dst: *mut c_void, x: i32, y: i32, w: i32, h: i32, down: i32, sigma: f32) -> i64;
    fn fp_glass_track(cb: *mut c_void);
    fn fp_glass_track_drawable(d: *mut c_void, hz: f64);
    fn fp_glass_take(out: *mut i64);
}

/// The glass bar's mode (`FPUI_GLASS`). Unset: `slang`, the default glass (Overrides.svelte's
/// `liquid-plus` over the video, mpv's picture as the video layer's picture, backdrop.rs). `off`, `none` or `0`: no glass.
pub fn mode() -> &'static str {
    static M: OnceLock<String> = OnceLock::new();
    M.get_or_init(|| match std::env::var("FPUI_GLASS") {
        Err(_) => "slang".into(),
        Ok(v) if matches!(v.as_str(), "off" | "none" | "0") => String::new(),
        Ok(v) => v,
    })
}

fn stats_on() -> bool {
    static S: OnceLock<bool> = OnceLock::new();
    *S.get_or_init(|| std::env::var("FPUI_GLASS_STATS").is_ok_and(|v| v == "1"))
}

/// The bar's box in device px (x, y, w, h), and its opacity ×1000; `SHOWN` false when placed nowhere.
static RECT: [AtomicI32; 4] = [AtomicI32::new(0), AtomicI32::new(0), AtomicI32::new(0), AtomicI32::new(0)];
static OPACITY: AtomicU32 = AtomicU32::new(0);
static SHOWN: AtomicBool = AtomicBool::new(false);
static SCRATCH: AtomicU64 = AtomicU64::new(0);
static ENCODED: AtomicU64 = AtomicU64::new(0);

static GLASS_VIEW: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn env_f(name: &str, d: f32) -> f32 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

/// Render thread, in `present_after`: the blur (mode `mpv`, bar shown) and the stats hooks.
pub fn on_present(cb: *mut c_void, drawable: *mut c_void, texture: *mut c_void) {
    crate::backdrop::on_present(cb, texture);
    if crate::mpv::bench::on() {
        crate::mpv::bench::on_drawable(drawable);
    }
    if mode() == "mpv" && SHOWN.load(Ordering::Relaxed) {
        let op = OPACITY.load(Ordering::Relaxed) as f32 / 1000.0;
        // A fading bar: the blur's radius follows its opacity (a blit cannot be faded).
        let sigma = env_f("FPUI_GLASS_SIGMA", 8.0) * op;
        if sigma >= 0.5 {
            let r: Vec<i32> = RECT.iter().map(|a| a.load(Ordering::Relaxed)).collect();
            let down = env_f("FPUI_GLASS_DOWN", 4.0) as i32;
            let bytes = unsafe { fp_glass_encode(cb, texture, r[0], r[1], r[2], r[3], down, sigma) };
            if bytes >= 0 {
                SCRATCH.store(bytes as u64, Ordering::Relaxed);
                ENCODED.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    if stats_on() {
        unsafe {
            fp_glass_track(cb);
            fp_glass_track_drawable(drawable, env_f("FPUI_GLASS_HZ", 120.0) as f64);
        }
    }
}

/// FPUI_GLASS_STATS=1: one line every 2 s.
pub fn start_stats() {
    if !stats_on() {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let mut o = [0i64; 15];
        unsafe { fp_glass_take(o.as_mut_ptr()) };
        let avg = if o[0] > 0 { o[1] as f64 / o[0] as f64 / 1e6 } else { 0.0 };
        eprintln!(
            "[fpui glass] shown {} opacity {:.2} | present cbs {} gpu avg {:.3} ms max {:.3} ms | presented {} dropped {} gaps(0..9+) {:?} | blurred {} scratch {} KiB",
            SHOWN.load(Ordering::Relaxed),
            OPACITY.load(Ordering::Relaxed) as f32 / 1000.0,
            o[0], avg, o[2] as f64 / 1e6, o[3], o[14], &o[4..14],
            ENCODED.swap(0, Ordering::Relaxed),
            SCRATCH.load(Ordering::Relaxed) / 1024
        );
        if crate::backdrop::enabled() {
            let (by, ms) = crate::backdrop::hold_stats();
            eprintln!(
                "[fpui backdrop] held: by page {} fallback {} superseded {} | held avg {:.2} ms max {:.2} ms | ring {} KiB",
                by[0], by[1], by[2], ms[0], ms[1], crate::backdrop::ring_bytes() / 1024
            );
        }
    });
}

/// `<sk-layer name="glass">`.
pub struct GlassLayer {
    /// The NSVisualEffectView (mode `native`), retained by us.
    view: usize,
}

impl GlassLayer {
    pub fn new() -> Self {
        GlassLayer { view: 0 }
    }
}

impl skathi::Layer for GlassLayer {
    fn attach(&mut self, host: &skathi::LayerHost) {
        let Some(RawWindowHandle::AppKit(a)) = host.handle else { return };
        eprintln!("[fpui glass] attach, mode {}", mode());
        let play_native = std::env::var("FPUI_GLASS_PLAY").is_ok_and(|p| p == "native");
        if mode() != "native" && !play_native {
            return;
        }
        let skview = a.ns_view.as_ptr() as *mut AnyObject;
        unsafe {
            let superview: *mut AnyObject = msg_send![skview, superview];
            if superview.is_null() {
                return;
            }
            if self.view == 0 {
                // FPUI_GLASS_KIND=glass: macOS 26's NSGlassEffectView (Liquid Glass), style from
                // FPUI_GLASS_STYLE (0 regular, 1 clear); otherwise the NSVisualEffectView below.
                let use_glass = std::env::var("FPUI_GLASS_KIND").is_ok_and(|k| k == "glass")
                    && objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some();
                if use_glass {
                    let cls = objc2::runtime::AnyClass::get(c"NSGlassEffectView").unwrap();
                    let g: *mut AnyObject = msg_send![cls, alloc];
                    let g: *mut AnyObject = msg_send![g, initWithFrame: CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1.0, 1.0))];
                    let style = env_f("FPUI_GLASS_STYLE", 1.0) as isize;
                    let _: () = msg_send![g, setStyle: style];
                    // FPUI_GLASS_TINT="r,g,b,a" (0..1): the glass's own tint colour.
                    if let Ok(t) = std::env::var("FPUI_GLASS_TINT") {
                        let c: Vec<f64> = t.split(',').filter_map(|x| x.trim().parse().ok()).collect();
                        if c.len() == 4 {
                            let col: *mut AnyObject = msg_send![class!(NSColor), colorWithSRGBRed: c[0], green: c[1], blue: c[2], alpha: c[3]];
                            let _: () = msg_send![g, setTintColor: col];
                        }
                    }
                    let _: () = msg_send![g, setWantsLayer: true];
                    // glass2 (measurement only, private API): the subdued look AppKit gives the glass of
                    // a window that is not key. FPUI_GLASS_SUBDUED=0 forces it off, to capture the
                    // active look without taking focus.
                    let sel = objc2::sel!(_subduedState);
                    let responds: bool = msg_send![g, respondsToSelector: sel];
                    if responds {
                        let before: isize = msg_send![g, _subduedState];
                        if let Ok(v) = std::env::var("FPUI_GLASS_SUBDUED") {
                            let v: isize = v.parse().unwrap_or(0);
                            let _: () = msg_send![g, set_subduedState: v];
                        }
                        let after: isize = msg_send![g, _subduedState];
                        eprintln!("[fpui glass] subduedState {before} -> {after}");
                    }
                    GLASS_VIEW.store(true, Ordering::Relaxed);
                    self.view = g as usize;
                    eprintln!("[fpui glass] NSGlassEffectView, style {style}");
                }
                let v: *mut AnyObject = if use_glass { std::ptr::null_mut() } else { msg_send![class!(NSVisualEffectView), alloc] };
                if !use_glass {
                let v: *mut AnyObject = msg_send![v, initWithFrame: CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1.0, 1.0))];
                // NSVisualEffectMaterial: HUDWindow 13, FullScreenUI 15, UnderWindowBackground 21.
                let material = env_f("FPUI_GLASS_MATERIAL", 13.0) as isize;
                let _: () = msg_send![v, setMaterial: material];
                let _: () = msg_send![v, setBlendingMode: 1isize]; // withinWindow
                let _: () = msg_send![v, setState: 1isize]; // active, whether or not the window is key
                let _: () = msg_send![v, setWantsLayer: true];
                // FPUI_GLASS_APPEARANCE: dark (default), light, or system (inherit the window's).
                let look = std::env::var("FPUI_GLASS_APPEARANCE").unwrap_or_else(|_| "dark".into());
                let cname: Option<&std::ffi::CStr> = match look.as_str() {
                    "light" => Some(c"NSAppearanceNameAqua"),
                    "system" => None,
                    _ => Some(c"NSAppearanceNameDarkAqua"),
                };
                if let Some(cname) = cname {
                    let name: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: cname.as_ptr()];
                    let app: *mut AnyObject = msg_send![class!(NSAppearance), appearanceNamed: name];
                    let _: () = msg_send![v, setAppearance: app];
                }
                self.view = v as usize;
                }
            }
            let v = self.view as *mut AnyObject;
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            let old: *mut AnyObject = msg_send![v, superview];
            if !old.is_null() {
                let _: () = msg_send![v, removeFromSuperview];
            }
            // Placements are measured from the top: keep the top margin when the superview resizes
            // before the next placement (NSViewMinYMargin), or a non-flipped superview moves the view.
            let _: () = msg_send![v, setAutoresizingMask: 8usize];
            // Directly under the page's view: above mpv's view, which was put there first.
            let _: () = msg_send![superview, addSubview: v, positioned: -1isize, relativeTo: skview];
            let _: () = msg_send![v, setHidden: true];
            CATransaction::commit();
        }
    }

    fn place(&mut self, placement: Option<skathi::LayerPlacement>) {
        if std::env::var("FPUI_GLASS_LOG").is_ok() {
            match &placement {
                Some(p) => eprintln!("[fpui glass] t={:.1} place y {:.0} opacity {:.3}", crate::child::ms(), p.bounds[1], p.opacity),
                None => eprintln!("[fpui glass] t={:.1} place none", crate::child::ms()),
            }
        }
        let Some(p) = placement else {
            SHOWN.store(false, Ordering::Relaxed);
            if self.view != 0 {
                unsafe {
                    CATransaction::begin();
                    CATransaction::setDisableActions(true);
                    let _: () = msg_send![self.view as *mut AnyObject, setHidden: true];
                    CATransaction::commit();
                }
            }
            crate::child::kick();
            return;
        };
        let [x, y, w, h] = p.bounds.map(|v| v.round() as i32);
        let changed = (RECT[0].swap(x, Ordering::Relaxed) != x)
            | (RECT[1].swap(y, Ordering::Relaxed) != y)
            | (RECT[2].swap(w, Ordering::Relaxed) != w)
            | (RECT[3].swap(h, Ordering::Relaxed) != h)
            | (OPACITY.swap((p.opacity * 1000.0) as u32, Ordering::Relaxed) != (p.opacity * 1000.0) as u32)
            | !SHOWN.swap(true, Ordering::Relaxed);
        if self.view != 0 {
            let v = self.view as *mut AnyObject;
            unsafe {
                let sup: *mut AnyObject = msg_send![v, superview];
                if sup.is_null() {
                    return;
                }
                let sb: CGRect = msg_send![sup, bounds];
                let flipped: bool = msg_send![sup, isFlipped];
                let s = p.scale.max(0.01) as f64;
                let [x, y, w, h] = p.bounds.map(|v| v as f64 / s);
                let fy = if flipped { y } else { sb.size.height - y - h };
                CATransaction::begin();
                CATransaction::setDisableActions(true);
                let _: () = msg_send![v, setFrame: CGRect::new(CGPoint::new(x, fy), CGSize::new(w.max(0.0), h.max(0.0)))];
                let _: () = msg_send![v, setHidden: false];
                let _: () = msg_send![v, setAlphaValue: p.opacity as f64 * env_f("FPUI_GLASS_ALPHA", 1.0) as f64];
                let layer: *mut AnyObject = msg_send![v, layer];
                if !layer.is_null() {
                    // Radii arrive in device pixels, scaled once (Skathi #128; they used
                    // to arrive with the scale applied twice).
                    let r = p.radii[0] as f64 / s;
                    if GLASS_VIEW.load(Ordering::Relaxed) {
                        let _: () = msg_send![v, setCornerRadius: r];
                        // glass2 measurement (private API): see where the view is made.
                        let before: isize = msg_send![v, _subduedState];
                        if let Ok(want) = std::env::var("FPUI_GLASS_SUBDUED") {
                            let want: isize = want.parse().unwrap_or(0);
                            if before != want {
                                let _: () = msg_send![v, set_subduedState: want];
                            }
                        }
                        if std::env::var("FPUI_GLASS_LOG").is_ok() {
                            eprintln!("[fpui glass] place: subduedState was {before}");
                        }
                    }
                    let _: () = msg_send![layer, setCornerRadius: r];
                    let _: () = msg_send![layer, setMasksToBounds: r > 0.0];
                }
                CATransaction::commit();
            }
        } else if changed && mode() == "mpv" {
            // A paused picture is not drawn again by itself.
            crate::child::kick();
        }
    }
}
