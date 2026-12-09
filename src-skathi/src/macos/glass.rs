//! The glass bar's switches (`FPUI_GLASS`) and the present stats (`FPUI_GLASS_STATS`).
//!
//! The bar itself is the page's: `liquid-plus` (`app/shaders/liquid-plus.slang`) with mpv's picture as the
//! video layer's picture (backdrop.rs), or `backdrop-filter` for `css`. The native prototypes that once lived
//! here (`native`, an NSVisualEffectView or NSGlassEffectView at the bar's box, and `mpv`, a blur drawn into
//! mpv's drawable) were never a viewer's choice and are gone.
//! FPUI_GLASS_STATS=1 prints the present command buffers' GPU time and the presented-time gaps (present_stats.m).

use std::ffi::c_void;
use std::sync::OnceLock;

extern "C" {
    fn fp_glass_track(cb: *mut c_void);
    fn fp_glass_track_drawable(d: *mut c_void, hz: f64);
    fn fp_glass_take(out: *mut i64);
}

/// The glass bar's mode (`FPUI_GLASS`). Unset: `slang`, the default glass (Overrides.svelte's
/// `liquid-plus` over the video, mpv's picture as the video layer's picture, backdrop.rs). `off`, `none` or `0`: no glass,
/// and so do the retired `native` and `mpv`: the page would draw their panel with nothing behind it and without the
/// bar's scrim.
pub fn mode() -> &'static str {
    static M: OnceLock<String> = OnceLock::new();
    M.get_or_init(|| match std::env::var("FPUI_GLASS") {
        Err(_) => "slang".into(),
        Ok(v) if matches!(v.as_str(), "off" | "none" | "0" | "native" | "mpv") => String::new(),
        Ok(v) => v,
    })
}

fn stats_on() -> bool {
    static S: OnceLock<bool> = OnceLock::new();
    *S.get_or_init(|| std::env::var("FPUI_GLASS_STATS").is_ok_and(|v| v == "1"))
}

fn env_f(name: &str, d: f32) -> f32 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

/// Render thread, in `present_after`: the backdrop's hand-over and the stats hooks.
pub fn on_present(cb: *mut c_void, drawable: *mut c_void, texture: *mut c_void) {
    crate::backdrop::on_present(cb, texture);
    if crate::mpv::bench::on() {
        crate::mpv::bench::on_drawable(drawable);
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
            "[fpui glass] present cbs {} gpu avg {:.3} ms max {:.3} ms | presented {} dropped {} gaps(0..9+) {:?}",
            o[0], avg, o[2] as f64 / 1e6, o[3], o[14], &o[4..14],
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
