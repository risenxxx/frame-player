//! libmpv behind the `native:mpv` module, in the shape `tauri-plugin-libmpv` gives the interface:
//! `init` (options + observed properties), `command`, `set_property`, `get_property`, and every
//! mpv event as one JSON object (`{ event: "property-change", name, data, id }`, …) on the
//! module's `event` event, which the JS bridge re-emits as Tauri's `mpv-event-main`.
//!
//! The Windows picture path is the prototype's D3D11 producer (measured in the port's reports 4, 33, 40):
//! mpv's render API on a D3D11 device of our own (on Skathi's adapter), into a ring of shared
//! half-float textures, each with a shared fence, handed to `<sk-surface name="video">` with
//! `present_shared_fenced`. Routes (`FPUI_ROUTE`; `sklayer` unless it says otherwise):
//! - `split`: the picture as in `video`; subtitles and mpv's OSD go to
//!   `<sk-surface name="overlay">` above it, drawn for the element's size. Needs a libmpv with
//!   `MPV_RENDER_PARAM_D3D11_OVERLAY_FBO` (`patches/mpv-d3d11-overlay.diff`, gpu-next renderer);
//!   with any other libmpv the route falls back to `video` at the first frame.
//! - `video`: a ring of 2; the element's whole layout rendered at about the video's own pixel
//!   count (never above the element's), shown stretched over the element. Subtitles and mpv's
//!   OSD are in the picture, so they are scaled with it.
//! - `element`: the same ring at the element's size (sharp subtitles, more memory).
//! - `layer` (REPORT 45): no `<sk-surface>` frames at all. mpv renders into the back buffer of a flip swap
//!   chain of our own, in a top-level window that Skathi's window is made the owned window of, so that it
//!   lies directly under it; the page is transparent over it (`backdrop: transparent`). The swap chain is
//!   HDR10 (R10G10B10A2, ST 2084 / BT.2020) while the element's display is in HDR, with mpv's SDR white at the
//!   desktop's SDR white level, and 8-bit sRGB otherwise (the viewer's SDR output, `hdr_choice.rs`, and
//!   `FPUI_LAYER_SDR=1` force that); it is made anew when the display's mode or that choice changes. Skathi's window stays 8-bit. No ring, no copy, no overlay pass (the
//!   picture is the element's size, so the text in it is sharp).
//! - `sklayer` (default; REPORT 45.11): as `layer`, with the swap chain a visual in Skathi's own
//!   composition underlay (`<sk-layer name="video">`, `skathi::Layer`) instead of a window of ours.
//!
//! There is no ring while there is no picture (no file, or a file without video): mpv's frames are
//! then skipped, as they are for a hidden window. `FPUI_IDLE_RING=1` keeps the ring from the start.
//!
//! The overlay (REPORT 42): mpv lays subtitles and OSD out for the element and draws the rows the
//! overlay element covers into an 8-bit texture of ours (premultiplied, sRGB-encoded); one D3D11
//! pass divides by alpha into a shared texture (Skathi composites straight alpha), which is
//! presented right before the picture of the same render. Only while the picture is scaled: at
//! the element's own size the text stays in the picture. The element is the bottom third of the
//! video's (`FPUI_OVL_BAND=0`: all of it) and grows to all of it while something is drawn above
//! that; the host follows whatever size the element has. Nothing is drawn or presented while the
//! text does not change, and both textures are freed `FPUI_OVL_DROP` ms (2000; 0: never) after
//! the last text.
//!
//! Pacing (`FPUI_SYNC`): `resample` (default) is the prototype's recipe: `video-sync=
//! display-resample`, mpv's repeats skipped, `report_swap` right after the present. `audio` is
//! the macOS port's `video-sync=audio`.
//!
//! Threads: the caller's (options, commands, properties), a render thread that owns the D3D11
//! immediate context for mpv and calls only `mpv_render_*`, mpv's event loop, and a control
//! thread that keeps `target-peak` on the element's headroom and reads the video's size.

/// The preview core: a second libmpv for the frame under a resting cursor (ROADMAP-v2 V2-12).
#[path = "preview.rs"]
pub mod preview;
/// When there is a preview core, and on which file (V2-12).
#[path = "preview_host.rs"]
pub mod preview_host;
/// The layer under `<sk-layer name="preview">` (V2-12).
#[path = "preview_layer.rs"]
pub mod preview_layer;
/// The storyboard's HDR cells tone-mapped as mpv maps the picture (V2-12, step 5).
#[path = "tonemap.rs"]
pub mod tonemap;
/// Which of the drivers' video processors (`d3d11vpp`'s vendor extensions) the adapter accepts (V2-28).
#[path = "upscalers.rs"]
pub mod upscalers;

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use skathi::{SharedTexture, SurfaceError, SurfaceFormat, SurfaceHandle};
use windows::core::{Interface, PCSTR, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, GENERIC_ALL, HANDLE, HMODULE, WAIT_OBJECT_0};
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Direct3D12::ID3D12Device;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::DirectComposition::{IDCompositionDevice, IDCompositionRectangleClip, IDCompositionTarget, IDCompositionVisual};
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::UI::WindowsAndMessaging::*;

/// The ring (`FPUI_RING` overrides): REPORT 33, a ring of 2 loses no frame and saves a texture.
const RING: usize = 2;
/// How long a texture's release may take before the frame is given up.
const SLOT_TIMEOUT_MS: u32 = 1000;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Route {
    /// REPORT 45.11: as `layer`, with the swap chain as a visual in Skathi's own composition underlay
    /// (`<sk-layer name="video">`, `skathi::Layer`) instead of a window of ours under Skathi's.
    SkLayer,
    Layer,
    Split,
    Video,
    Element,
}

impl Route {
    pub fn from_env() -> Self {
        match std::env::var("FPUI_ROUTE").as_deref() {
            Ok("element") => Route::Element,
            Ok("video") => Route::Video,
            Ok("layer") => Route::Layer,
            Ok("split") => Route::Split,
            _ => Route::SkLayer,
        }
    }
}

/// The picture is laid out in the window rather than fitted into it: the onboarding demo's backdrop (`unit` > 0,
/// the page's `window_picture_laid_out`), which mpv stretches over any box (`keepaspect=no`) and whose shader
/// draws a disc of a radius in `min(h, unit * w)` about a centre counted from the box's middle in that same
/// measure. Two sizes of the box are then one picture at two scales about their middles. 0: a film.
///
/// While the box changes size the swap chain keeps its own (a fullscreen change animates the visual, a sizing
/// loop resizes the chain once it has settled), and a chain stretched to the box, as `keepaspect=no` is for a film,
/// showed the sun 13 % wider than tall by the end of the way into fullscreen and 29 % through a drag of the right
/// edge by 480 px (measured in every desktop frame, KNOWN-ISSUES 44). So a laid-out picture's chain is shown at one
/// scale, the ratio of the two measures, middle on middle (`laid_fit`), which is the picture the new size will
/// draw; and so that this leaves nothing of the box uncovered, the chain is made wider than the box: as wide as the
/// screen's shape at the box's height, and wider again by a quarter in a sizing loop (`laid_chain`). At rest that
/// chain is shown at scale 1, the box a window on its middle, pixel for pixel what a chain of the box's size holds.
static LAID_UNIT: AtomicU32 = AtomicU32::new(0);
/// The screen's width over its height, for `laid_chain`.
static LAID_WIDE: AtomicU32 = AtomicU32::new(0);

/// `unit` > 0: the picture is laid out in the window (see `LAID_UNIT`); `screen`: the shape of the screen the
/// window is on. The next render makes the chain the new state wants.
pub fn set_laid_out(unit: f64, screen: f64) {
    LAID_WIDE.store((screen as f32).to_bits(), Ordering::Relaxed);
    LAID_UNIT.store((unit.max(0.0) as f32).to_bits(), Ordering::Relaxed);
    kick_sk();
}

/// The layout's unit and the screen's shape while a laid-out picture is up.
fn laid_out() -> Option<(f64, f64)> {
    let unit = f32::from_bits(LAID_UNIT.load(Ordering::Relaxed)) as f64;
    (unit > 0.0).then(|| (unit, f32::from_bits(LAID_WIDE.load(Ordering::Relaxed)) as f64))
}

/// The measure a laid-out picture is drawn in, for a box of that size.
fn laid_unit(k: f64, w: f64, h: f64) -> f64 {
    h.min(k * w)
}

/// A laid-out picture's chain for a fullscreen change between a box whose measure is its width and one whose
/// measure is its height (a window narrower than `1 / k` going to the screen, or back).
///
/// No chain drawn the ordinary way serves both ends: measured by its height it is too short for the narrow
/// box, measured by its width too narrow for the wide one (`laid_chain`), and the one chain a transition holds
/// was the narrow window's, shown large enough to cover the screen: the sun a third too big and off its place
/// through the way in and until the chain was remade (measured, KNOWN-ISSUES 50). The picture is the same
/// picture at any measure, though: every length the shader draws is its radius or its centre's offset, both
/// given in the measure (`sun_r`, `sun_x`, `sun_y`). So a chain of any shape can hold the picture for a
/// measure of our choosing, if those three are given scaled by that measure over the chain's own. The span is
/// such a chain: as wide, in measures, as the wider box and as tall as the taller, drawn with the three options
/// scaled, shown at the ratio of the box's measure to its own. It is exact for every box of the way.
///
/// The options and the chain change together or the picture is wrong for a frame: the options are set from
/// the interface's thread while this thread starts no frame (`LAID_HOLD`), and the chain is made at once.
#[derive(Clone, Debug, PartialEq)]
pub struct Span {
    /// The chain's size.
    pub chain: (u32, u32),
    /// The measure its picture is drawn for, in its pixels.
    pub unit: f64,
    /// `glsl-shader-opts` as the page had them, and as they are for this chain.
    pub was: String,
    pub set: String,
    at: Instant,
}

static LAID_SPAN: Mutex<Option<Span>> = Mutex::new(None);
/// The render thread starts no frame: the options and the chain they belong to are being changed.
static LAID_HOLD: AtomicBool = AtomicBool::new(false);
/// The render thread has taken a buffer to draw into and has not come round again: a frame is being drawn.
static LAID_TURN: AtomicBool = AtomicBool::new(false);

/// No frame is started from here on, and the one being drawn, if any, is let finish (it reads mpv's options
/// as it goes: one drawn into the old chain with the new options was the sun a third too large for a frame,
/// measured). At most a tenth of a second.
fn laid_hold() {
    LAID_HOLD.store(true, Ordering::Release);
    kick_sk();
    let since = Instant::now();
    while LAID_TURN.load(Ordering::Acquire) && since.elapsed() < Duration::from_millis(100) {
        std::thread::sleep(Duration::from_micros(300));
    }
}

/// The chain the picture now wants is made at once, not after the settle time.
static LAID_NOW: AtomicBool = AtomicBool::new(false);
/// The span's end is under way (once).
static LAID_ENDING: AtomicBool = AtomicBool::new(false);
/// Ends a span from a thread of its own: the page's options back, then the ordinary chain (app.rs).
pub static SPAN_END: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>> = std::sync::OnceLock::new();

fn span() -> Option<Span> {
    LAID_SPAN.lock().unwrap().clone()
}

/// The measure a chain's picture is drawn for: the span's own, or what its size makes it.
fn laid_chain_unit(k: f64, chain: (u32, u32)) -> f64 {
    match &*LAID_SPAN.lock().unwrap() {
        Some(span) if span.chain == chain => span.unit,
        _ => laid_unit(k, chain.0 as f64, chain.1 as f64),
    }
}

/// The span for a change between boxes `a` and `b`: the chain's size, its measure, and what the shader's
/// three lengths are multiplied by. `None` when an ordinary chain serves both.
fn span_for(k: f64, a: (f64, f64), b: (f64, f64)) -> Option<((u32, u32), f64, f64)> {
    let (ua, ub) = (laid_unit(k, a.0, a.1), laid_unit(k, b.0, b.1));
    if ua <= 0.0 || ub <= 0.0 {
        return None;
    }
    // In measures: how wide and how tall the picture has to be for either box. Along the way from one to the
    // other both stay between the ends' values.
    let wide = (a.0 / ua).max(b.0 / ub);
    let tall = (a.1 / ua).max(b.1 / ub);
    if wide <= 1.0 / k + 0.002 || tall <= 1.002 {
        return None;
    }
    // No coarser than half the larger box's measure (what a windowed chain is to the screen it grows to),
    // no finer than it needs, and no more than 12 million pixels.
    let unit = ua.min(ub).max(ua.max(ub) / 2.0).min((12.0e6 / (wide * tall)).sqrt());
    let (cw, ch) = ((wide * unit).ceil() as u32 + 2, (tall * unit).ceil() as u32 + 2);
    let own = laid_unit(k, cw as f64, ch as f64);
    Some(((cw, ch), unit, unit / own))
}

/// `glsl-shader-opts` with the sun's radius and its centre's offset multiplied by `f`.
fn span_opts(opts: &str, f: f64) -> String {
    let mut radius = false;
    let mut out: Vec<String> = opts
        .split(',')
        .filter(|kv| !kv.is_empty())
        .map(|kv| match kv.split_once('=') {
            Some((name @ ("sun_x" | "sun_y" | "sun_r"), v)) => {
                radius |= name == "sun_r";
                v.trim().parse::<f64>().map_or_else(|_| kv.to_string(), |v| format!("{name}={:.6}", v * f))
            }
            _ => kv.to_string(),
        })
        .collect();
    if !radius {
        // The shader's own default (onboarding-sun.glsl `sun_r`).
        out.push(format!("sun_r={:.6}", 0.37 * f));
    }
    out.join(",")
}

/// A fullscreen change of a laid-out picture is about to start, between boxes `a` and `b` (px): the span for
/// it, if it needs one. On the interface's thread, with mpv's options read and set through `get` and `set`.
pub fn span_begin(a: (f64, f64), b: (f64, f64), get: impl Fn() -> Option<String>, set: impl Fn(&str) -> bool) {
    let Some((k, _)) = laid_out() else { return };
    let Some((chain, unit, f)) = span_for(k, a, b) else { return };
    // A span still up (the way out asked before the way in had ended): the page's options are its `was`.
    let was = match span() {
        Some(old) => old.was,
        None => match get() {
            Some(o) => o,
            None => return,
        },
    };
    let scaled = span_opts(&was, f);
    laid_hold();
    let ok = set(&scaled);
    if ok {
        *LAID_SPAN.lock().unwrap() = Some(Span { chain, unit, was, set: scaled, at: Instant::now() });
        LAID_ENDING.store(false, Ordering::Relaxed);
        LAID_NOW.store(true, Ordering::Relaxed);
        eprintln!("[frameplayer mpv] laid-out span: {a:?} <-> {b:?}, chain {chain:?} for a measure of {unit:.1} px, lengths x {f:.4}");
    }
    LAID_HOLD.store(false, Ordering::Release);
    kick_sk();
}

/// The change is over and settled: the page's options back and the ordinary chain, together. On a thread
/// that is neither the interface's nor the render thread (`SPAN_END`).
pub fn span_end(get: impl Fn() -> Option<String>, set: impl Fn(&str) -> bool) {
    let Some(sp) = span() else { return };
    laid_hold();
    // Only our own options are taken back: the page may have set others since.
    if get().is_some_and(|now| now == sp.set) {
        set(&sp.was);
    }
    *LAID_SPAN.lock().unwrap() = None;
    LAID_NOW.store(true, Ordering::Relaxed);
    LAID_HOLD.store(false, Ordering::Release);
    kick_sk();
}

/// The scale a chain holding a laid-out picture is shown at in a box of `w` x `h`: the ratio of the two measures
/// (`exact`), which is the picture a chain of the box's own size would draw, and the scale the chain is really
/// shown at, never less than what covers the box. The two differ only while a chain that the box has outrun is
/// being replaced: for those frames a picture a little too large is shown rather than black at the box's sides
/// (the black was measured: KNOWN-ISSUES 46).
fn laid_scale(k: f64, chain: (u32, u32), w: f64, h: f64) -> Option<(f64, f64)> {
    let (cw, ch) = (chain.0 as f64, chain.1 as f64);
    let from = laid_chain_unit(k, chain);
    if from <= 0.0 || w <= 0.0 || h <= 0.0 {
        return None;
    }
    let exact = laid_unit(k, w, h) / from;
    Some((exact, exact.max(w / cw).max(h / ch)))
}

/// How a chain holding a laid-out picture is shown in the box `b`: one scale, middle on middle.
fn laid_fit(k: f64, chain: (u32, u32), b: [f64; 4]) -> Fit {
    let (cw, ch) = (chain.0 as f64, chain.1 as f64);
    let Some((_, s)) = laid_scale(k, chain, b[2], b[3]) else { return [1.0, 1.0, b[0] as f32, b[1] as f32] };
    [s as f32, s as f32, (b[0] + (b[2] - s * cw) / 2.0) as f32, (b[1] + (b[3] - s * ch) / 2.0) as f32]
}

/// Whether that chain covers a box of `w` x `h` at the scale the two measures call for.
fn laid_covers(k: f64, chain: (u32, u32), w: u32, h: u32) -> bool {
    laid_scale(k, chain, w as f64, h as f64).is_some_and(|(s, _)| s * chain.0 as f64 >= w as f64 - 0.5 && s * chain.1 as f64 >= h as f64 - 0.5)
}

/// The chain a laid-out picture wants for a box of `w` x `h`.
///
/// A box whose measure is its height (at least `1 / k` wide for its height): the box's height, and the width of
/// the wider of the box's shape and the screen's (`wide`), so that the chain still covers the box when it has
/// grown to the screen (the way into fullscreen) or come back from it; in a sizing loop a quarter wider than the
/// box, so that a drag outwards does not outrun it at once.
///
/// A narrower box, whose measure is its width: a chain measured by its height is too short for it at that scale
/// (it showed black above and below the picture while a side was dragged inwards, KNOWN-ISSUES 46), and one
/// measured by its width is too narrow for any wider box, so no one chain serves both and the kind changes where
/// the box crosses that shape (`target_visual` does not wait for a chain that does not cover). Here the chain is
/// the box's own size, and in a sizing loop a quarter taller, for a side dragged further in or the bottom out.
fn laid_chain(k: f64, wide: f64, w: u32, h: u32, sizing: bool) -> (u32, u32) {
    if w == 0 || h == 0 {
        return (w, h);
    }
    // The box's own parity in the padded direction, so that the box's window on the chain starts on a whole pixel.
    if k * (w as f64) < h as f64 {
        let ch = (h as f64 * if sizing { 1.25 } else { 1.0 }).ceil() as u32;
        return (w, (ch + ((ch ^ h) & 1)).max(h));
    }
    let shape = w as f64 / h as f64;
    let want = wide.max(shape * if sizing { 1.25 } else { 1.0 });
    let cw = (h as f64 * want).ceil() as u32;
    let cw = cw + ((cw ^ w) & 1);
    (cw.max(w), h)
}

/// The part of the chain that `laid_fit` shows in a box of `w` x `h` (chain pixels: x, y, width, height).
fn laid_visible(k: f64, chain: (u32, u32), w: u32, h: u32) -> [u32; 4] {
    let Some((_, s)) = laid_scale(k, chain, w as f64, h as f64) else { return [0, 0, chain.0, chain.1] };
    let (vw, vh) = (((w as f64 / s).round() as u32).clamp(1, chain.0), ((h as f64 / s).round() as u32).clamp(1, chain.1));
    [(chain.0 - vw) / 2, (chain.1 - vh) / 2, vw, vh]
}

/// The layer's presents since mpv last said a file's playback began (its playback-restart after a start-file):
/// 0 until the file's first frame has been presented. What the page asks before it lets a start's cover go and
/// the demo's sound in (`picture_presents`, tauri-stub.ts): mpv reports the restart when the frame is queued,
/// and the frame is on screen only after this thread has rendered it, a shader's first compile later.
static PICTURE_RESTARTED: AtomicBool = AtomicBool::new(false);
static PICTURE_PRESENTS: AtomicU32 = AtomicU32::new(0);

pub fn picture_presents() -> u32 {
    PICTURE_PRESENTS.load(Ordering::Relaxed)
}

/// `FPUI_SYNC=audio`: the macOS port's sync mode. Default: the prototype's display-resample recipe.
pub(crate) fn resample() -> bool {
    !std::env::var("FPUI_SYNC").is_ok_and(|v| v == "audio")
}

/// The video's display size after rotation (control thread → render thread), 0 when unknown.
#[derive(Default)]
struct VideoGeo {
    w: AtomicU32,
    h: AtomicU32,
}

/// What mpv needs to place the picture in a target of any size (video/out/aspect.c, `keepaspect`): the
/// control thread reads it every 50 ms, and the `sklayer` visual uses it to map the picture of a swap chain
/// of one size onto where mpv will put it in a box of another (`SkVisual::fit`). Zero sizes: not known.
#[derive(Clone, Copy, PartialEq)]
struct PicLayout {
    /// The display size and the decoded size, both after rotation (`video-out-params/dw|dh`, `w|h`).
    dw: i32,
    dh: i32,
    w: i32,
    h: i32,
    keepaspect: bool,
    /// 0 no, 1 yes, 2 downscale-big (`video-unscaled`).
    unscaled: i32,
    recenter: bool,
    panscan: f64,
    zoom: f64,
    pan: [f64; 2],
    align: [f64; 2],
    scale: [f64; 2],
    /// left, right, top, bottom (`video-margin-ratio-*`).
    margin: [f64; 4],
}

static PIC_LAYOUT: Mutex<PicLayout> = Mutex::new(PicLayout {
    dw: 0,
    dh: 0,
    w: 0,
    h: 0,
    keepaspect: true,
    unscaled: 0,
    recenter: false,
    panscan: 0.0,
    zoom: 0.0,
    pan: [0.0; 2],
    align: [0.0; 2],
    scale: [1.0; 2],
    margin: [0.0; 4],
});

impl PicLayout {
    /// The picture's rect in a target of `ww`×`wh`, before mpv clips it to the target: x0, y0, x1, y1.
    /// mp_get_src_dst_rects with `monitor_par` 1, in its own integer steps, so that the rect is the one mpv
    /// draws to the pixel. `None` without a video or with `keepaspect=no` (the picture fills any box).
    fn rect(&self, ww: i32, wh: i32) -> Option<[f64; 4]> {
        if !self.keepaspect || self.dw <= 0 || self.dh <= 0 || ww <= 0 || wh <= 0 {
            return None;
        }
        let margin = |a: f64, b: f64, size: i32| -> (i32, i32) {
            let (m0, m1) = (((a * size as f64) as i32).clamp(0, size), ((b * size as f64) as i32).clamp(0, size));
            if m0 + m1 >= size {
                (0, (size - 1).max(0))
            } else {
                (m0, m1)
            }
        };
        let (mx, my) = (margin(self.margin[0], self.margin[1], ww), margin(self.margin[2], self.margin[3], wh));
        let (vw, vh) = (ww - mx.0 - mx.1, wh - my.0 - my.1);
        // aspect_calc_panscan
        let (dw, dh) = (self.dw, self.dh);
        let mut fwidth = vw;
        let mut fheight = (vw as f32 / dw as f32 * dh as f32) as i32;
        if fheight > vh || fheight < self.h {
            let tmpw = (vh as f32 / dh as f32 * dw as f32) as i32;
            if tmpw <= vw {
                fheight = vh;
                fwidth = tmpw;
            }
        }
        let mut area = vh - fheight;
        let (mut f_w, mut f_h) = (fwidth as f64 / fheight.max(1) as f64, 1.0);
        if area == 0 {
            area = vw - fwidth;
            f_w = 1.0;
            f_h = fheight as f64 / fwidth.max(1) as f64;
        }
        if self.unscaled != 0 {
            area = 0;
            if self.unscaled != 2 || (dw <= vw && dh <= vh) {
                fwidth = dw;
                fheight = dh;
            }
        }
        let pan_f = self.panscan as f32 as f64;
        let sw = (fwidth as f64 + area as f64 * pan_f * f_w) as i32;
        let sh = (fheight as f64 + area as f64 * pan_f * f_h) as i32;
        // src_dst_split_scaling
        let split = |dst: i32, scaled: i32, align: f64, pan: f64, scale: f64| -> (i32, i32) {
            let scaled = ((scaled as f32 * (2f32.powf(self.zoom as f32) * scale as f32)) as i64).max(1);
            let mut align = align as f32;
            if self.recenter && dst as i64 >= scaled {
                align = 0.0;
            }
            let align = (align + 1.0) / 2.0;
            let start = ((dst as i64 - scaled) as f32 * align + pan as f32 * scaled as f32) as i32;
            (start, start + scaled as i32)
        };
        let (x0, x1) = split(vw, sw, self.align[0], self.pan[0], self.scale[0]);
        let (y0, y1) = split(vh, sh, self.align[1], self.pan[1], self.scale[1]);
        Some([(x0 + mx.0) as f64, (y0 + my.0) as f64, (x1 + mx.0) as f64, (y1 + my.0) as f64])
    }
}

/// The picture target for an element of `elem` pixels: the element's aspect, scaled so the video
/// (contain-fitted, unzoomed) gets about its own pixel count; never above the element. The same
/// rule as the macOS port's, so zoom, pan, crop and rotation stay mpv's one layout.
fn picture_size(elem: (u32, u32), video: (u32, u32)) -> (u32, u32) {
    if video.0 == 0 || video.1 == 0 || elem.0 == 0 || elem.1 == 0 {
        return elem;
    }
    let (ew, eh) = (elem.0 as f64, elem.1 as f64);
    let (vw, vh) = (video.0 as f64, video.1 as f64);
    let fit_w = ew.min(eh * vw / vh);
    let k = (vw / fit_w).min(1.0);
    if k >= 0.999 {
        return elem;
    }
    (((ew * k).round() as u32).max(2), ((eh * k).round() as u32).max(2))
}

// ---- libmpv ------------------------------------------------------------------------------------

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
    playlist_entry_id: i64,
    playlist_insert_id: i64,
    playlist_insert_num_entries: c_int,
}

#[repr(C)]
struct MpvEventStartFile {
    playlist_entry_id: i64,
}

#[repr(C)]
struct MpvEventClientMessage {
    num_args: c_int,
    args: *const *const c_char,
}

#[repr(C)]
struct MpvEventHook {
    name: *const c_char,
    id: u64,
}

#[repr(C)]
struct RenderParam {
    kind: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct D3d11Init {
    device: *mut c_void,
}

#[repr(C)]
struct D3d11Fbo {
    tex: *mut c_void,
}

/// mpv_d3d11_overlay_fbo of `patches/mpv-d3d11-overlay.diff`.
#[repr(C)]
struct D3d11OverlayFbo {
    struct_size: usize,
    tex: *mut c_void,
    layout_w: c_int,
    layout_h: c_int,
    offset_x: c_int,
    offset_y: c_int,
    force: c_int,
    /// Out: 0 nothing to draw, 1 drawn, 2 unchanged, 3 something to draw and no texture; what
    /// was put in (-1) when the libmpv does not know the parameter.
    rendered: c_int,
    /// Out: x0, y0, x1, y1 of everything drawn, in layout pixels.
    bbox: [c_int; 4],
}

/// mpv_render_frame_info.
#[repr(C)]
#[derive(Default, Clone, Copy)]
struct FrameInfo {
    flags: u64,
    target_time: i64,
}

const PARAM_END: c_int = 0;
const PARAM_API_TYPE: c_int = 1;
const PARAM_NEXT_FRAME_INFO: c_int = 11;
const PARAM_BLOCK_FOR_TARGET_TIME: c_int = 12;
const PARAM_SKIP_RENDERING: c_int = 13;
const PARAM_D3D11_INIT_PARAMS: c_int = 21;
const PARAM_D3D11_FBO: c_int = 22;
/// MPV_RENDER_PARAM_RENDERER of mpv PR #18845 (client API 2.7): "gpu-next" or "gpu". Passed only
/// with `FPUI_RENDERER`; the shipping libmpv (2.6) has the gpu renderer alone.
const PARAM_RENDERER: c_int = 23;
/// Ours, not upstream's (`patches/mpv-d3d11-overlay.diff`).
const PARAM_D3D11_OVERLAY_FBO: c_int = 0x4650;
const UPDATE_FRAME: u64 = 1;
const FRAME_REDRAW: u64 = 2;
const FRAME_REPEAT: u64 = 4;

const FORMAT_NONE: c_int = 0;
const FORMAT_STRING: c_int = 1;
const FORMAT_FLAG: c_int = 3;
const FORMAT_INT64: c_int = 4;
const FORMAT_DOUBLE: c_int = 5;

type Handle = *mut c_void;

struct Api {
    _lib: libloading::Library,
    create: unsafe extern "C" fn() -> Handle,
    initialize: unsafe extern "C" fn(Handle) -> c_int,
    terminate_destroy: unsafe extern "C" fn(Handle),
    set_option_string: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    set_property_string: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    get_property: unsafe extern "C" fn(Handle, *const c_char, c_int, *mut c_void) -> c_int,
    observe_property: unsafe extern "C" fn(Handle, u64, *const c_char, c_int) -> c_int,
    free: unsafe extern "C" fn(*mut c_void),
    command: unsafe extern "C" fn(Handle, *const *const c_char) -> c_int,
    /// The preview core's seeks: their reply orders them among the events (preview.rs `seek`).
    command_async: unsafe extern "C" fn(Handle, u64, *const *const c_char) -> c_int,
    // logs.rs: `expand-path`, whose answer is a node.
    command_ret: unsafe extern "C" fn(Handle, *const *const c_char, *mut Node) -> c_int,
    free_node_contents: unsafe extern "C" fn(*mut Node),
    wait_event: unsafe extern "C" fn(Handle, f64) -> *mut MpvEvent,
    wakeup: unsafe extern "C" fn(Handle),
    error_string: unsafe extern "C" fn(c_int) -> *const c_char,
    render_create: unsafe extern "C" fn(*mut Handle, Handle, *mut RenderParam) -> c_int,
    render_set_update_callback: unsafe extern "C" fn(Handle, Option<extern "C" fn(*mut c_void)>, *mut c_void),
    render_update: unsafe extern "C" fn(Handle) -> u64,
    render_render: unsafe extern "C" fn(Handle, *mut RenderParam) -> c_int,
    render_report_swap: unsafe extern "C" fn(Handle),
    render_get_info: unsafe extern "C" fn(Handle, RenderParam) -> c_int,
    render_free: unsafe extern "C" fn(Handle),
}

unsafe impl Send for Api {}
unsafe impl Sync for Api {}

/// `mpv_node`: the value union (a pointer wide) and its format. Read here for one string only.
#[repr(C)]
struct Node {
    u: *mut c_void,
    format: c_int,
}

/// mpv's `log-file` as mpv opened it: the option's value through mpv's own `expand-path`, so `~~/`
/// is mpv's config folder and `~/` the home folder exactly as mpv resolves them. `Some("")`: no log
/// file; `None`: mpv did not answer. Called once, right after `mpv_initialize` (logs.rs).
fn log_file_expanded(api: &Api, handle: Raw) -> Option<String> {
    unsafe {
        let mut p: *mut c_char = std::ptr::null_mut();
        let e = (api.get_property)(handle.0, c"log-file".as_ptr(), FORMAT_STRING, (&raw mut p).cast());
        if e < 0 || p.is_null() {
            return None;
        }
        let raw = CStr::from_ptr(p).to_string_lossy().into_owned();
        (api.free)(p.cast());
        if raw.is_empty() {
            return Some(raw);
        }
        let arg = CString::new(raw).ok()?;
        let args = [c"expand-path".as_ptr(), arg.as_ptr(), std::ptr::null()];
        let mut node = Node { u: std::ptr::null_mut(), format: FORMAT_NONE };
        if (api.command_ret)(handle.0, args.as_ptr(), &raw mut node) < 0 {
            return None;
        }
        let out = (node.format == FORMAT_STRING && !node.u.is_null()).then(|| CStr::from_ptr(node.u.cast()).to_string_lossy().into_owned());
        (api.free_node_contents)(&raw mut node);
        out
    }
}

impl Api {
    fn load(dll: &str) -> Result<Self, String> {
        unsafe {
            let lib = libloading::Library::new(dll).map_err(|e| format!("loading libmpv from {dll}: {e}"))?;
            macro_rules! sym {
                ($name:literal) => {
                    *lib.get(concat!($name, "\0").as_bytes()).map_err(|e| format!("{}: {e}", $name))?
                };
            }
            Ok(Self {
                create: sym!("mpv_create"),
                initialize: sym!("mpv_initialize"),
                terminate_destroy: sym!("mpv_terminate_destroy"),
                set_option_string: sym!("mpv_set_option_string"),
                set_property_string: sym!("mpv_set_property_string"),
                get_property: sym!("mpv_get_property"),
                observe_property: sym!("mpv_observe_property"),
                free: sym!("mpv_free"),
                command: sym!("mpv_command"),
                command_async: sym!("mpv_command_async"),
                command_ret: sym!("mpv_command_ret"),
                free_node_contents: sym!("mpv_free_node_contents"),
                wait_event: sym!("mpv_wait_event"),
                wakeup: sym!("mpv_wakeup"),
                error_string: sym!("mpv_error_string"),
                render_create: sym!("mpv_render_context_create"),
                render_set_update_callback: sym!("mpv_render_context_set_update_callback"),
                render_update: sym!("mpv_render_context_update"),
                render_render: sym!("mpv_render_context_render"),
                render_report_swap: sym!("mpv_render_context_report_swap"),
                render_get_info: sym!("mpv_render_context_get_info"),
                render_free: sym!("mpv_render_context_free"),
                _lib: lib,
            })
        }
    }

    fn err(&self, code: c_int) -> String {
        let text = unsafe { CStr::from_ptr((self.error_string)(code)) };
        text.to_string_lossy().into_owned()
    }
}

#[derive(Clone, Copy)]
struct Raw(Handle);
unsafe impl Send for Raw {}
unsafe impl Sync for Raw {}

fn cstr(s: &str) -> Result<CString, String> {
    CString::new(s).map_err(|_| format!("{s:?} contains a NUL"))
}

/// A JSON value as mpv's text: `true` is `yes`, a number its shortest form, a string itself.
fn text(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::Bool(b) => Some(if *b { "yes" } else { "no" }.into()),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

fn format_code(name: &str) -> c_int {
    match name {
        "flag" => FORMAT_FLAG,
        "int64" => FORMAT_INT64,
        "double" => FORMAT_DOUBLE,
        // "node" is read as text: the interface never asks for it (the wrapper it was written
        // against crashed on it), and its text form is what a reader of it would need anyway.
        _ => FORMAT_STRING,
    }
}

/// Reads a value of `format` mpv wrote at `data`.
unsafe fn read_value(format: c_int, data: *mut c_void) -> Value {
    if data.is_null() {
        return Value::Null;
    }
    match format {
        FORMAT_FLAG => Value::Bool(*(data as *const c_int) != 0),
        FORMAT_INT64 => json!(*(data as *const i64)),
        FORMAT_DOUBLE => {
            let v = *(data as *const f64);
            if v.is_finite() {
                json!(v)
            } else {
                Value::Null
            }
        }
        FORMAT_STRING => {
            let p = *(data as *const *const c_char);
            if p.is_null() {
                Value::Null
            } else {
                Value::String(CStr::from_ptr(p).to_string_lossy().into_owned())
            }
        }
        _ => Value::Null,
    }
}

/// One mpv event as the plugin's JSON, or `None` for the ones it does not forward.
unsafe fn event_json(e: &MpvEvent) -> Option<Value> {
    let name = match e.event_id {
        1 => "shutdown",
        3 => "get-property-reply",
        4 => "set-property-reply",
        5 => "command-reply",
        6 => "start-file",
        7 => "end-file",
        8 => "file-loaded",
        11 => "idle",
        14 => "tick",
        16 => "client-message",
        17 => "video-reconfig",
        18 => "audio-reconfig",
        20 => "seek",
        21 => "playback-restart",
        22 => "property-change",
        24 => "queue-overflow",
        25 => "hook",
        _ => return None,
    };
    let mut out = json!({ "event": name });
    let o = out.as_object_mut().unwrap();
    match e.event_id {
        22 if !e.data.is_null() => {
            let p = &*(e.data as *const MpvEventProperty);
            o.insert("name".into(), Value::String(CStr::from_ptr(p.name).to_string_lossy().into_owned()));
            let data = if p.format == FORMAT_NONE { Value::Null } else { read_value(p.format, p.data) };
            o.insert("data".into(), data);
            o.insert("id".into(), json!(e.reply_userdata));
        }
        7 if !e.data.is_null() => {
            let f = &*(e.data as *const MpvEventEndFile);
            let reason = match f.reason {
                0 => "eof",
                2 => "stop",
                3 => "quit",
                4 => "error",
                5 => "redirect",
                _ => "unknown",
            };
            o.insert("reason".into(), json!(reason));
            o.insert("error".into(), json!(f.error));
            o.insert("playlist_entry_id".into(), json!(f.playlist_entry_id));
            o.insert("playlist_insert_id".into(), json!(f.playlist_insert_id));
            o.insert("playlist_insert_num_entries".into(), json!(f.playlist_insert_num_entries));
        }
        6 if !e.data.is_null() => {
            let f = &*(e.data as *const MpvEventStartFile);
            o.insert("playlist_entry_id".into(), json!(f.playlist_entry_id));
        }
        16 if !e.data.is_null() => {
            let m = &*(e.data as *const MpvEventClientMessage);
            let args: Vec<String> = (0..m.num_args.max(0) as usize)
                .map(|i| CStr::from_ptr(*m.args.add(i)).to_string_lossy().into_owned())
                .collect();
            o.insert("args".into(), json!(args));
        }
        25 if !e.data.is_null() => {
            let h = &*(e.data as *const MpvEventHook);
            o.insert("hook_id".into(), json!(h.id));
        }
        3..=5 => {
            o.insert("error".into(), json!(e.error));
            o.insert("id".into(), json!(e.reply_userdata));
        }
        _ => {}
    }
    Some(out)
}

// ---- the D3D11 producer --------------------------------------------------------------------------

pub(crate) struct Slot {
    pub(crate) tex: ID3D11Texture2D,
    pub(crate) fence: ID3D11Fence,
    pub(crate) shared: SharedTexture,
    /// The next unused fence value: a present takes `next` (wait) and `next + 1` (release).
    pub(crate) next: u64,
    /// The release value of the last present Skathi accepted; 0 before any.
    pub(crate) last_release: u64,
}

struct Wake {
    pending: Mutex<bool>,
    cond: Condvar,
    /// A render even when mpv has no new frame (a new ring, a resize, a refused still picture).
    force: AtomicBool,
}

impl Wake {
    fn kick(&self, force: bool) {
        if force {
            self.force.store(true, Ordering::Relaxed);
        }
        *self.pending.lock().unwrap() = true;
        self.cond.notify_one();
    }
}

/// The kind of chain the render thread draws into from its last turn on: 0 none yet, 1 8-bit, 2 HDR10.
static RENDER_KIND: AtomicU32 = AtomicU32::new(0);

/// A render even when mpv has no new frame, now.
fn kick_sk_forced() {
    let wake = SK_WAKE.load(Ordering::Relaxed);
    if !wake.is_null() {
        unsafe { &*wake }.kick(true);
    }
}

/// glass.rs: the glass box changed; wake the render thread (it decides whether to draw again).
pub fn kick_sk() {
    let wake = SK_WAKE.load(Ordering::Relaxed);
    if !wake.is_null() {
        unsafe { &*wake }.kick(false);
    }
}

extern "C" fn on_update(ctx: *mut c_void) {
    let wake = unsafe { &*(ctx as *const Wake) };
    wake.kick(false);
}

/// 0 = starting, 1 = ready, 2 = failed.
struct RenderState {
    phase: AtomicU64,
    error: Mutex<String>,
}

/// `f` until it stops answering `NoDevice` (the window has not drawn yet), for at most 15 s.
fn retry<T>(stop: &AtomicBool, what: &str, mut f: impl FnMut() -> Result<T, SurfaceError>) -> Result<T, String> {
    let t = Instant::now();
    loop {
        match f() {
            Ok(v) => return Ok(v),
            Err(SurfaceError::NoDevice(_)) if t.elapsed() < Duration::from_secs(15) && !stop.load(Ordering::Relaxed) => {
                std::thread::sleep(Duration::from_millis(2))
            }
            Err(e) => return Err(format!("{what}: {e}")),
        }
    }
}

/// The adapter Skathi renders on, once playback has made its device there: the preview core's device goes
/// on it too (preview_host.rs).
pub static SKATHI_ADAPTER: Mutex<Option<windows::Win32::Foundation::LUID>> = Mutex::new(None);

/// A D3D11 device of our own on the adapter Skathi renders on: the shared textures are opened on
/// its D3D12 device.
unsafe fn own_device(stop: &AtomicBool, surface: &SurfaceHandle) -> Result<ID3D11Device, String> {
    let d12 = retry(stop, "d3d12_device", || surface.d3d12_device())?;
    let raw = d12.as_raw();
    let luid = ID3D12Device::from_raw_borrowed(&raw).ok_or("no D3D12 device")?.GetAdapterLuid();
    *SKATHI_ADAPTER.lock().unwrap() = Some(luid);
    let factory: IDXGIFactory4 = CreateDXGIFactory1().map_err(|e| e.to_string())?;
    let adapter: IDXGIAdapter = factory.EnumAdapterByLuid(luid).map_err(|e| format!("EnumAdapterByLuid: {e}"))?;
    // Not D3D11_CREATE_DEVICE_SINGLETHREADED: with it d3d11va falls back to a copying decoder.
    let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
    let levels = [D3D_FEATURE_LEVEL_12_1, D3D_FEATURE_LEVEL_12_0, D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
    let mut dev = None;
    D3D11CreateDevice(&adapter, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), flags, Some(&levels), D3D11_SDK_VERSION, Some(&mut dev), None, None)
        .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
    dev.ok_or_else(|| "D3D11CreateDevice gave no device".to_string())
}

pub(crate) unsafe fn make_slot(stop: &AtomicBool, dev: &ID3D11Device, w: u32, h: u32, format: DXGI_FORMAT) -> Result<Slot, String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: w,
        Height: h,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
        CPUAccessFlags: 0,
        // No keyed mutex: the fence is the synchronisation.
        MiscFlags: (D3D11_RESOURCE_MISC_SHARED.0 | D3D11_RESOURCE_MISC_SHARED_NTHANDLE.0) as u32,
    };
    let mut tex = None;
    dev.CreateTexture2D(&desc, None, Some(&mut tex)).map_err(|e| format!("CreateTexture2D {w}x{h}: {e}"))?;
    let tex = tex.ok_or("no texture")?;
    let th = tex
        .cast::<IDXGIResource1>()
        .and_then(|r| r.CreateSharedHandle(None, (DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE).0, PCWSTR::null()))
        .map_err(|e| format!("CreateSharedHandle(texture): {e}"))?;
    let mut fence: Option<ID3D11Fence> = None;
    let made = dev.cast::<ID3D11Device5>().and_then(|d5| d5.CreateFence(0, D3D11_FENCE_FLAG_SHARED, &mut fence));
    let fence = match (made, fence) {
        (Ok(()), Some(f)) => f,
        (e, _) => {
            let _ = CloseHandle(th);
            return Err(format!("CreateFence: {e:?}"));
        }
    };
    let fh = match fence.CreateSharedHandle(None, GENERIC_ALL.0, PCWSTR::null()) {
        Ok(h) => h,
        Err(e) => {
            let _ = CloseHandle(th);
            return Err(format!("CreateSharedHandle(fence): {e}"));
        }
    };
    // `open` answers NoDevice until the window has drawn once.
    let opened = retry(stop, "SharedTexture::open", || SharedTexture::open(th.0 as usize as u64))
        .and_then(|s| s.with_fence(fh.0 as usize as u64).map_err(|e| format!("SharedTexture::with_fence: {e}")));
    // The handles stay ours to close; Skathi holds its own references to the objects.
    let _ = CloseHandle(th);
    let _ = CloseHandle(fh);
    Ok(Slot { tex, fence, shared: opened?, next: 1, last_release: 0 })
}

unsafe fn make_ring(stop: &AtomicBool, dev: &ID3D11Device, n: usize, size: (u32, u32)) -> Result<Vec<Slot>, String> {
    (0..n).map(|_| make_slot(stop, dev, size.0, size.1, DXGI_FORMAT_R16G16B16A16_FLOAT)).collect()
}

// ---- the layer under the window (REPORT 45) --------------------------------------------------------

/// Skathi's window, for the layer window's WM_CLOSE (a tool that closes "the main window" of the process finds
/// the layer: it is the one without an owner).
static LAYER_ABOVE: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

unsafe extern "system" fn layer_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match m {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_CLOSE => {
            let above = LAYER_ABOVE.load(Ordering::Relaxed);
            if above != 0 {
                let _ = PostMessageW(Some(HWND(above as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(h, m, w, l),
    }
}

// ---- the layer as a visual in Skathi's underlay (REPORT 45.11) ---------------------------------------

/// The render thread's wake, for `place` (UI thread) to ask for a turn.
static SK_WAKE: std::sync::atomic::AtomicPtr<Wake> = std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

/// What `<sk-layer name="video">` and the render thread share. The composition objects are Skathi's
/// window's (cloned in `attach`); the swap chain is ours, made by the render thread on its own device.
#[derive(Default)]
pub struct SkVisual {
    device: Option<IDCompositionDevice>,
    underlay: Option<IDCompositionVisual>,
    /// The swap chain's visual, the child of `frame`: its transform maps the chain's picture onto the box.
    visual: Option<IDCompositionVisual>,
    /// The visual in the underlay: no transform, clipped to the element's box (`clip`), so that a chain
    /// scaled past the box (its bars, or a zoomed picture) is cut where mpv would cut it.
    frame: Option<IDCompositionVisual>,
    clip: Option<IDCompositionRectangleClip>,
    added: bool,
    chain: Option<IDXGISwapChain1>,
    chain_size: (u32, u32),
    /// The element's box in device pixels of the window: x, y, width, height. `None`: not painted.
    bounds: Option<[i32; 4]>,
    /// When `place` last changed the box's size: while that is under `SETTLE` ago the swap chain keeps
    /// its size and the visual maps its picture onto the box (`fit`, `Layer::target_visual`).
    resized_at: Option<Instant>,
    pub attaches: u32,
    pub places: u32,
    pub hides: u32,
    pub no_composition: bool,
    /// FPUI_FS_ANIM: the fullscreen transition as an animation of this visual (`fs_enter`, `fs_exit`).
    fs: FsAnim,
    /// A black visual far larger than any window, behind the video in the underlay (`make_backstop`). This is
    /// the visual in the underlay, untransformed, holding the scaled black one (`backstop_black`), so that its
    /// clip (`back_clip`) is in window pixels.
    backstop: Option<IDCompositionVisual>,
    backstop_black: Option<IDCompositionVisual>,
    backstop_chain: Option<IDXGISwapChain1>,
    /// The backstop's clip while a fullscreen transition runs: the box the picture is animated in. Outside it the
    /// window (full screen through the whole transition) is transparent, as the window it is becoming is, rather
    /// than black from edge to edge around the moving picture. `None` on the holder otherwise (`back_clip_set`).
    back_clip: Option<IDCompositionRectangleClip>,
    back_clipped: bool,
    /// FPUI_FS_ANIM: which fullscreen change runs and which the page asked for last (`FsQueue`).
    pub queue: FsQueue,
    /// A sizing loop in which the box follows the window by itself (`size_loop`, `sized`): the window.
    sizing: Option<isize>,
    /// What Skathi placed last, kept apart from `bounds` while `sizing` holds the box.
    sk_bounds: Option<[i32; 4]>,
    /// A sizing loop of ours has ended and Skathi's placement has not been checked against the box yet: when it
    /// ended, and the page frames since.
    sized_at: Option<(Instant, u32)>,
    /// Between WM_ENTERSIZEMOVE and WM_EXITSIZEMOVE, whether or not the box follows the window in it (`sizing`).
    in_loop: bool,
    /// A size change of the window in one step, outside a sizing loop (`size_jump`): the window, from
    /// WM_WINDOWPOSCHANGING to the WM_WINDOWPOSCHANGED that follows it.
    jumping: Option<isize>,
    /// After one (`jump_to`): when, and the page frames since. Until Skathi's placement agrees with the box, or
    /// three page frames or `JUMP_HOLD` have passed, a placement of another size is a page frame laid out before the
    /// change (or between two steps of a glide) and is kept aside in `sk_bounds` rather than taken.
    jumped: Option<(Instant, u32)>,
    /// Over the page through a one-step size change (`Cover`), made at the first one.
    cover: Option<Cover>,
    /// A way of the host's runs (morph.rs): every step's box is the client area, Skathi's placements are kept
    /// aside and the cover is up until the end. Inside, the chain's size for the way (the way out: the end size
    /// from the start), or none to keep the chain it has.
    morph: Option<Option<(u32, u32)>>,
}
unsafe impl Send for SkVisual {}

/// The picture over the page, from a one-step size change of the window until Skathi presents the page's first
/// frame at the new size (KNOWN-ISSUES 80). Skathi's swap chain keeps the page's last frame, laid out at the old
/// size, until then, and DirectComposition shows it from the window's top-left corner: on the way out of the
/// mini player the mini player's controls (and a context menu that had just closed) at mini scale in the
/// corner of the full window for 40-100 ms, on the way in the full window's cut by the mini player. Under the
/// page is only the picture on the black backstop, so the same two over it show the window as the page shows it
/// with nothing drawn: a second target on the window, topmost (Skathi's is not), from Skathi's own device, so
/// that its commit after the present of the new frame takes the cover away in the same composition frame.
struct Cover {
    _target: IDCompositionTarget,
    root: IDCompositionVisual,
    /// The backstop's black, as `make_backstop` stretches it.
    black: Option<IDCompositionVisual>,
    /// The picture: as `frame`, `clip` and `visual`, with the same chain as content.
    frame: IDCompositionVisual,
    clip: IDCompositionRectangleClip,
    visual: IDCompositionVisual,
    content: Option<IDXGISwapChain1>,
    shown: bool,
}

/// `FPUI_JUMP_COVER=0`: no cover over the page through a one-step size change (the measurement's "before").
fn jump_cover_on() -> bool {
    static M: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *M.get_or_init(|| !std::env::var("FPUI_JUMP_COVER").is_ok_and(|v| v == "0"))
}

/// The longest a one-step size change keeps the box from a placement of Skathi's that does not agree with it.
const JUMP_HOLD: Duration = Duration::from_millis(400);

/// `FPUI_SIZE_JUMP=0`: a one-step size change waits for the page's frame, as before (the measurement's "before").
fn size_jump_on() -> bool {
    static M: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *M.get_or_init(|| !std::env::var("FPUI_SIZE_JUMP").is_ok_and(|v| v == "0"))
}

/// `FPUI_RZ_SYNC`: how the picture follows a live resize. 2 (the default): the host places it from the window's
/// own messages and waits for the compositor's frame first (`SkVisual::sized`); 1: the same without the wait;
/// 0: as before, with the page's frame.
fn rz_sync() -> u8 {
    static M: std::sync::OnceLock<u8> = std::sync::OnceLock::new();
    *M.get_or_init(|| std::env::var("FPUI_RZ_SYNC").ok().and_then(|v| v.parse().ok()).unwrap_or(2))
}

/// `FPUI_RZ_FILL=0`: a sizing loop keeps mpv's own rounding of the picture (a bar of one pixel at some sizes).
fn rz_fill() -> bool {
    static M: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *M.get_or_init(|| !std::env::var("FPUI_RZ_FILL").is_ok_and(|v| v == "0"))
}

unsafe fn client_size(hwnd: isize) -> (i32, i32) {
    let mut c = RECT::default();
    let _ = GetClientRect(HWND(hwnd as *mut _), &mut c);
    (c.right, c.bottom)
}

/// The fullscreen requests, one transition at a time (beta.10, REPORT 56). The page asks for the state it wants;
/// this decides what the stub does next, and the stub carries it out (its two frames, the window, `fs_enter`/
/// `fs_exit`) and comes back with `next` once `fs_busy` reads `false`. A request while a transition runs only
/// replaces `want`: when the running one is over, the next starts if the window is not in that state, so only the
/// last request counts and an even number of toggles cancels out. `target` is what `is_fullscreen` answers
/// meanwhile, so that the page's mirror (set from it on every resize) is never put back to the state on screen.
///
/// Before: a second request ran beside the first. An enter inside an exit's 220 ms had that exit's timer restore
/// the window afterwards (the page fullscreen, the window not); `fs_enter` over a pending way out replaced
/// `restore` with the full-screen box; `fs_exit` over a running way in restarted from the full box.
#[derive(Default)]
pub struct FsQueue {
    want: Option<bool>,
    /// `Some(true)` entering, `Some(false)` leaving, `None` idle.
    running: Option<bool>,
}

impl FsQueue {
    /// The page asks for `on`; `actual` is the window's state now. `"enter"`/`"exit"`: start that transition;
    /// `"queued"`: one runs, this is taken up when it is over; `"none"`: the window is already there.
    pub fn request(&mut self, on: bool, actual: bool) -> &'static str {
        self.want = Some(on);
        if self.running.is_some() {
            return "queued";
        }
        self.next(actual)
    }

    /// The running transition is over (or was given up before it moved anything): what comes after it.
    pub fn next(&mut self, actual: bool) -> &'static str {
        match self.want {
            Some(w) if w != actual => {
                self.running = Some(w);
                if w { "enter" } else { "exit" }
            }
            _ => {
                self.want = None;
                self.running = None;
                "none"
            }
        }
    }

    /// Whether the transition that is about to move (`on`) is still what the page wants: a toggle that came back
    /// within its first two frames leaves nothing to do.
    pub fn wanted(&self, on: bool) -> bool {
        self.want == Some(on)
    }

    /// The state the window is heading to while anything is running or waiting; `None` when idle.
    pub fn target(&self) -> Option<bool> {
        self.running.and(self.want)
    }
}

/// The `FPUI_FS_ANIM=1` prototype: a fullscreen transition with no black. The swap chain keeps its size;
/// the visual's offset and scale are animated by DirectComposition from the video's old box to its new
/// one; the chain is resized once, `SETTLE` after the animation ends.
#[derive(Default)]
struct FsAnim {
    /// Entering: the video's box on screen before, and the animation's length, waiting for the first
    /// `place` with another size.
    pending: Option<([i32; 4], u32, Instant)>,
    /// The video's box on screen before entering, the target of the way out.
    restore: Option<[i32; 4]>,
    /// The window, for its client origin.
    hwnd: isize,
    /// While an animation runs, `apply` leaves the transform to it.
    until: Option<Instant>,
    /// Leaving: the window's restore is still to come (`fs_landed`), and the fullscreen window's client origin.
    landing: bool,
    /// When the way out started (`fs_busy`: a landing that never comes holds nothing for long).
    exit_at: Option<Instant>,
    full_origin: (i32, i32),
    /// Entering: the windowed client origin, to see the window's move to the screen's (`fs_landed`).
    enter_origin: (i32, i32),
    /// Entering: the window's own corner on screen (its frame's, not its client area's), for `fs_landing`.
    enter_corner: (i32, i32),
    runs: u32,
    /// An animation asked for while the chain it is for (a laid-out picture's span) has not been presented
    /// yet: from, to, its length. It starts in the commit that gives the visual that chain (`presented_size`).
    deferred: Option<([i32; 4], [i32; 4], u32)>,
}

/// How the visual shows a swap chain of one size in a box of another: scale x and y, offset x and y.
type Fit = [f32; 4];

unsafe fn client_origin(hwnd: isize) -> (i32, i32) {
    let mut p = windows::Win32::Foundation::POINT::default();
    let _ = windows::Win32::Graphics::Gdi::ClientToScreen(HWND(hwnd as *mut _), &mut p);
    (p.x, p.y)
}

impl SkVisual {
    /// How a chain of `chain` pixels is shown in the box `b` (window px): the picture mpv drew into the chain
    /// goes, with one scale for both axes, to where mpv will draw it in a chain of the box's size, so that it
    /// keeps its shape through any change of the box and ends where the resized chain's first frame puts it.
    /// The rest of the chain (its bars) is black, as is what it leaves of the box (the backstop); `frame`'s
    /// clip cuts what goes past the box. A stretch of the whole chain to the box, as before, when the layout is
    /// not known or mpv itself fills the box (`keepaspect=no`); none when the sizes are the same.
    ///
    /// `fill` (a sizing loop of ours): a picture that mpv would end within a pixel and a half of the box on every
    /// side is put on the box itself. A window that holds the video's shape has whole-pixel sides, so at about half
    /// of all sizes mpv's rect is a pixel short of one of them (1268x713 for 16:9: a picture of 1267), and through
    /// a drag that pixel of black came and went at the edge with every step.
    fn fit(chain: (u32, u32), b: [f64; 4], fill: bool) -> Fit {
        if let Some((k, _)) = laid_out() {
            return laid_fit(k, chain, b);
        }
        let layout = *PIC_LAYOUT.lock().unwrap();
        Self::fit_in(&layout, chain, b, fill)
    }

    /// The size the chain should have for the box `b`: the box's own, or a laid-out picture's wider one.
    fn wanted_chain(&self, b: [i32; 4]) -> (u32, u32) {
        let (w, h) = (b[2].max(0) as u32, b[3].max(0) as u32);
        if let Some(Some(c)) = self.morph {
            return c;
        }
        match laid_out() {
            // A fullscreen change's own chain, whatever the box is on the way.
            Some(_) if span().is_some() => span().map_or((w, h), |s| s.chain),
            Some((k, wide)) => laid_chain(k, wide, w, h, self.sizing.is_some()),
            None => (w, h),
        }
    }

    /// `fit` for a given layout of the picture.
    fn fit_in(layout: &PicLayout, chain: (u32, u32), b: [f64; 4], fill: bool) -> Fit {
        let (cw, ch) = (chain.0 as f64, chain.1 as f64);
        if cw <= 0.0 || ch <= 0.0 {
            return [1.0, 1.0, b[0] as f32, b[1] as f32];
        }
        let stretch = [(b[2] / cw) as f32, (b[3] / ch) as f32, b[0] as f32, b[1] as f32];
        if !fill && (b[2] - cw).abs() < 0.5 && (b[3] - ch).abs() < 0.5 {
            return stretch;
        }
        let (Some(p0), Some(p1)) = (layout.rect(chain.0 as i32, chain.1 as i32), layout.rect(b[2].round() as i32, b[3].round() as i32)) else { return stretch };
        let (w0, h0, w1, h1) = (p0[2] - p0[0], p0[3] - p0[1], p1[2] - p1[0], p1[3] - p1[1]);
        if w0 < 1.0 || h0 < 1.0 {
            return stretch;
        }
        if fill && p1[0].abs() < 1.6 && p1[1].abs() < 1.6 && (b[2] - p1[2]).abs() < 1.6 && (b[3] - p1[3]).abs() < 1.6 {
            let (sx, sy) = (b[2] / w0, b[3] / h0);
            return [sx as f32, sy as f32, (b[0] - sx * p0[0]) as f32, (b[1] - sy * p0[1]) as f32];
        }
        // The longer side carries the scale: mpv's rects are whole pixels, and the error is smaller there.
        let s = if w0 >= h0 { w1 / w0 } else { h1 / h0 };
        let ox = b[0] + (p1[0] + p1[2]) / 2.0 - s * (p0[0] + p0[2]) / 2.0;
        let oy = b[1] + (p1[1] + p1[3]) / 2.0 - s * (p0[1] + p0[3]) / 2.0;
        [s as f32, s as f32, ox as f32, oy as f32]
    }

    /// Animate the visual from `from` to `to` (boxes in window px) over `ms`, ease-out cubic, on the
    /// compositor's clock from the next commit. The chain keeps its size until `SETTLE` after the end. The
    /// picture goes from where it is in `from` to where mpv will put it in `to` (`fit`): scale and offset move
    /// on one curve, so the picture's rect is a blend of the two and keeps its shape; the clip follows the box.
    unsafe fn animate(&mut self, from: [i32; 4], to: [i32; 4], ms: u32) -> bool {
        use windows::Win32::Graphics::DirectComposition::IDCompositionAnimation;
        let (Some(device), Some(visual), Some(clip)) = (&self.device, &self.visual, &self.clip) else { return false };
        let (cw, ch) = self.chain_size;
        if cw == 0 || ch == 0 || ms == 0 {
            return false;
        }
        // A span that this thread has not been given yet: the animation is for that chain, and starts with it.
        // Until then the transform stays where it is (`until` holds `apply` off it).
        if laid_out().is_some() && span().is_some_and(|s| s.chain != (cw, ch)) {
            self.fs.deferred = Some((from, to, ms));
            let hold = Instant::now() + Duration::from_millis(ms as u64 + 250);
            self.fs.until = Some(hold);
            self.resized_at = Some(hold);
            crate::rz::fs(|| format!("animate deferred {from:?} -> {to:?} chain {:?}", self.chain_size));
            return true;
        }
        let t = ms as f64 / 1000.0;
        // value(s) = a + d·(3u − 3u² + u³), u = s/T: ease-out cubic as DirectComposition's polynomial in s.
        let curve = |a: f32, b: f32| -> windows::core::Result<IDCompositionAnimation> {
            let anim = device.CreateAnimation()?;
            let d = (b - a) as f64;
            anim.AddCubic(0.0, a, (3.0 * d / t) as f32, (-3.0 * d / (t * t)) as f32, (d / (t * t * t)) as f32)?;
            anim.End(t, b)?;
            Ok(anim)
        };
        let f = |b: [i32; 4]| [b[0] as f64, b[1] as f64, b[2] as f64, b[3] as f64];
        let (a, b) = (Self::fit((cw, ch), f(from), false), Self::fit((cw, ch), f(to), false));
        // A laid-out picture's scale is the box's measure over the chain's, and the measure is the box's height
        // or a share of its width, whichever is less: along the way from a narrow box to a wide one it changes
        // from the one to the other, at `turn` of the way, and the scale and the offsets have a corner there.
        // One curve from end to end drew the sun up to a fifth too small in the middle of the way.
        let turn = laid_out().and_then(|(k, _)| {
            let (w0, h0, w1, h1) = (from[2] as f64, from[3] as f64, to[2] as f64, to[3] as f64);
            let den = k * (w1 - w0) - (h1 - h0);
            let e = if den.abs() > 1e-9 { (h0 - k * w0) / den } else { -1.0 };
            (e > 0.02 && e < 0.98).then_some(e)
        });
        let mid = turn.map(|e| {
            let at = |i: usize| from[i] as f64 + (to[i] - from[i]) as f64 * e;
            Self::fit((cw, ch), [at(0), at(1), at(2), at(3)], false)
        });
        // value = a to m over the first `e` of the eased way, m to b over the rest: two cubics in time.
        let curve2 = |a: f32, m: f32, b: f32, e: f64| -> windows::core::Result<IDCompositionAnimation> {
            let anim = device.CreateAnimation()?;
            let d1 = (m - a) as f64 / e;
            anim.AddCubic(0.0, a, (3.0 * d1 / t) as f32, (-3.0 * d1 / (t * t)) as f32, (d1 / (t * t * t)) as f32)?;
            // The eased way is 1 - (1 - u)^3: it reaches `e` at u = 1 - q, q the cube root of 1 - e, and from
            // there, in the time since, it is 3 q^2 v - 3 q v^2 + v^3 (v the time since over the whole).
            let q = (1.0 - e).cbrt();
            let d2 = (b - m) as f64 / (1.0 - e);
            anim.AddCubic((1.0 - q) * t, m, (3.0 * q * q * d2 / t) as f32, (-3.0 * q * d2 / (t * t)) as f32, (d2 / (t * t * t)) as f32)?;
            anim.End(t, b)?;
            Ok(anim)
        };
        let part = |i: usize| -> windows::core::Result<IDCompositionAnimation> {
            match (turn, mid) {
                (Some(e), Some(m)) => curve2(a[i], m[i], b[i], e),
                _ => curve(a[i], b[i]),
            }
        };
        let r = (|| -> windows::core::Result<()> {
            let scale = device.CreateScaleTransform()?;
            scale.SetScaleX(&part(0)?)?;
            scale.SetScaleY(&part(1)?)?;
            visual.SetTransform(&scale)?;
            visual.SetOffsetX(&part(2)?)?;
            visual.SetOffsetY(&part(3)?)?;
            clip.SetLeft(&curve(from[0] as f32, to[0] as f32)?)?;
            clip.SetTop(&curve(from[1] as f32, to[1] as f32)?)?;
            clip.SetRight(&curve((from[0] + from[2]) as f32, (to[0] + to[2]) as f32)?)?;
            clip.SetBottom(&curve((from[1] + from[3]) as f32, (to[1] + to[3]) as f32)?)?;
            // The black behind the picture moves with it (KNOWN-ISSUES 33): the window is full screen for the
            // whole transition, and an unclipped backstop made all of it black around the moving picture.
            if let (Some(holder), Some(bc)) = (&self.backstop, &self.back_clip) {
                bc.SetLeft(&curve(from[0] as f32, to[0] as f32)?)?;
                bc.SetTop(&curve(from[1] as f32, to[1] as f32)?)?;
                bc.SetRight(&curve((from[0] + from[2]) as f32, (to[0] + to[2]) as f32)?)?;
                bc.SetBottom(&curve((from[1] + from[3]) as f32, (to[1] + to[3]) as f32)?)?;
                holder.SetClip(bc)?;
            }
            Ok(())
        })();
        self.back_clipped = self.backstop.is_some() && self.back_clip.is_some();
        if let Err(e) = r {
            eprintln!("[frameplayer mpv] fs-anim: {e}");
            return false;
        }
        let end = Instant::now() + Duration::from_millis(ms as u64);
        self.fs.until = Some(end);
        // `SETTLE` counts from the end of the animation (an instant in the future reads as 0 elapsed).
        self.resized_at = Some(end);
        self.fs.runs += 1;
        eprintln!("[frameplayer mpv] fs-anim {}: {from:?} -> {to:?} over {ms} ms, chain {cw}x{ch}, fit {a:?} -> {b:?}", self.fs.runs);
        true
    }

    /// The box's size now, and the size of the box a way out of fullscreen goes back to.
    pub fn box_size(&self) -> Option<(f64, f64)> {
        self.bounds.map(|b| (b[2] as f64, b[3] as f64))
    }

    pub fn restore_size(&self) -> Option<(f64, f64)> {
        self.fs.restore.map(|b| (b[2] as f64, b[3] as f64))
    }

    /// FPUI_FS_ANIM, entering: remember the video's box on screen; the next `place` with another size animates.
    pub unsafe fn fs_enter(&mut self, hwnd: isize, ms: u32) -> bool {
        let Some([x, y, w, h]) = self.bounds else { return false };
        let (ox, oy) = client_origin(hwnd);
        let screen = [x + ox, y + oy, w, h];
        self.fs.hwnd = hwnd;
        self.fs.enter_origin = (ox, oy);
        let mut rc = RECT::default();
        let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowRect(HWND(hwnd as *mut _), &mut rc);
        self.fs.enter_corner = (rc.left, rc.top);
        self.fs.restore = Some(screen);
        self.fs.pending = Some((screen, ms, Instant::now()));
        crate::rz::fs(|| format!("fs_enter bounds {:?} origin {:?} screen {screen:?} until {:?}", self.bounds, (ox, oy), self.fs.until.map(|t| t.saturating_duration_since(Instant::now()))));
        true
    }

    /// FPUI_FS_ANIM, leaving: the window is still fullscreen; the visual shrinks to where it was before
    /// entering, and the caller restores the window when `ms` is up. `false`: nothing to animate to.
    pub unsafe fn fs_exit(&mut self, hwnd: isize, ms: u32) -> bool {
        let (Some(cur), Some(r)) = (self.bounds, self.fs.restore) else { return false };
        let (ox, oy) = client_origin(hwnd);
        let to = [r[0] - ox, r[1] - oy, r[2], r[3]];
        if !self.animate(cur, to, ms) {
            return false;
        }
        self.fs.hwnd = hwnd;
        self.fs.full_origin = (ox, oy);
        // The page does not change while the window is still fullscreen, so no frame of Skathi's carries it.
        if let Some(d) = &self.device {
            let _ = d.Commit();
        }
        self.fs.landing = true;
        self.fs.exit_at = Some(Instant::now());
        crate::rz::fs(|| format!("fs_exit from {cur:?} to {to:?} origin {:?}", (ox, oy)));
        true
    }

    /// FPUI_FS_ANIM: whether the transition the stub started last is still under way here (tauri-stub.ts
    /// `setFullscreen` starts the next one only after this reads `false`). The way in waiting for its first
    /// `place` or animating; the way out animating or waiting for the window's restore (`fs_landed`); either way
    /// the swap chain not yet the box's size (`SETTLE`, then a frame rendered at that size). A second transition
    /// started inside any of these took its box from the first one's state: `fs_enter` over a pending way out
    /// replaced `restore` with the full-screen box, `fs_exit` over a running way in restarted from the full box
    /// (one frame of the picture past where it was, measured), and the exit's restore landing after a new way in
    /// left the window and the page apart (REPORT 56). Each wait is bounded, so a window that never moves does not
    /// hold the next request for longer than a second.
    pub fn fs_busy(&self) -> bool {
        let now = Instant::now();
        let waiting = self.fs.pending.is_some_and(|(_, _, at)| at.elapsed() < Duration::from_secs(1));
        let animating = self.fs.until.is_some_and(|t| now < t);
        let landing = self.fs.landing && self.fs.exit_at.is_some_and(|t| t.elapsed() < Duration::from_secs(1));
        let settling = self.bounds.is_some_and(|b| b[2] > 0 && b[3] > 0 && self.wanted_chain(b) != self.chain_size)
            && self.chain.is_some()
            && self.resized_at.is_some_and(|t| t.elapsed() < SETTLE + Duration::from_millis(400));
        // A laid-out picture's span is up until the change has settled and the ordinary chain is back
        // (`span_due`); it ends by itself after three seconds whatever happens.
        let spanned = span().is_some_and(|s| s.at.elapsed() < Duration::from_secs(3));
        waiting || animating || landing || settling || spanned
    }

    /// A fullscreen change has the picture: waiting for its first placement, animating, or waiting to land.
    fn fs_moving_picture(&self) -> bool {
        let waiting = self.fs.pending.is_some_and(|(_, _, at)| at.elapsed() < Duration::from_secs(2));
        let animating = self.fs.until.is_some_and(|t| Instant::now() < t);
        let landing = self.fs.landing && self.fs.exit_at.is_some_and(|t| t.elapsed() < Duration::from_secs(1));
        waiting || animating || landing || self.fs.deferred.is_some()
    }

    /// A laid-out picture's span has done its work: the change is over and has settled.
    fn span_due(&self) -> bool {
        let Some(sp) = span() else { return false };
        if sp.at.elapsed() > Duration::from_secs(3) {
            return true;
        }
        let now = Instant::now();
        let waiting = self.fs.pending.is_some_and(|(_, _, at)| at.elapsed() < Duration::from_secs(2));
        let animating = self.fs.until.is_some_and(|t| now < t);
        let landing = self.fs.landing && self.fs.exit_at.is_some_and(|t| t.elapsed() < Duration::from_secs(1));
        self.chain_size == sp.chain && !waiting && !animating && !landing && self.fs.deferred.is_none() && !self.resized_at.is_some_and(|t| t.elapsed() < SETTLE)
    }

    /// FPUI_FS_ANIM: the window is about to move (WM_WINDOWPOSCHANGING, on its thread), and `fs_landed` will put
    /// the picture back at its box on screen: entering before the animation has started, leaving while the
    /// window's restore is awaited. The window's move and that commit are two things to the compositor, and it
    /// took them in different frames now and then: the move alone in one, the picture in the next, so that for
    /// one desktop frame the windowed picture stood in the screen's top-left corner (entering; 4 of 45 entries
    /// at 240 Hz, measured). The caller waits for the compositor's frame to end, so both come early in the next
    /// one. `FPUI_FS_FLUSH=0` leaves the wait out.
    pub fn fs_moving(&self) -> bool {
        static OFF: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if *OFF.get_or_init(|| std::env::var("FPUI_FS_FLUSH").is_ok_and(|v| v == "0")) {
            return false;
        }
        let entering = self.fs.until.is_none() && self.fs.pending.is_some_and(|(_, _, at)| at.elapsed() < Duration::from_secs(2));
        let leaving = self.fs.landing && self.fs.exit_at.is_some_and(|t| t.elapsed() < Duration::from_secs(1));
        entering || leaving
    }

    /// FPUI_FS_ANIM, leaving: the window is about to be given back its rect, with its corner at `corner` (the end
    /// of WM_WINDOWPOSCHANGING, on its thread, right after the wait `fs_moving` asked for). The picture is put
    /// at its box in the coordinates the restored window will have, and committed now, before the system applies
    /// the rect. Committed in WM_WINDOWPOSCHANGED instead (`fs_landed`), it came after the compositor had begun
    /// the frame that already had the window's new rect: the restored window with its picture out of it, the
    /// desktop through the whole of it for one desktop frame at the first way out after a start, where the
    /// window's thread is kept 5 to 6 ms longer between the rect and that message than at any later one
    /// (KNOWN-ISSUES 53; measured in every desktop frame). The client area's corner is foretold from the way
    /// in: the window goes back where it was, so its client area is as far from its corner as it was then.
    /// `fs_landed` still runs after the move and puts right what this got wrong, as before.
    /// `FPUI_FS_LAND=late` leaves this out.
    pub unsafe fn fs_landing(&mut self, corner: (i32, i32)) {
        static LATE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if *LATE.get_or_init(|| std::env::var("FPUI_FS_LAND").is_ok_and(|v| v == "late")) {
            return;
        }
        if !(self.fs.landing && self.fs.exit_at.is_some_and(|t| t.elapsed() < Duration::from_secs(1))) {
            return;
        }
        let Some(r) = self.fs.restore else { return };
        let (ox, oy) = (corner.0 + self.fs.enter_origin.0 - self.fs.enter_corner.0, corner.1 + self.fs.enter_origin.1 - self.fs.enter_corner.1);
        if (ox, oy) == self.fs.full_origin {
            return; // not the restore
        }
        let b = [r[0] - ox, r[1] - oy, r[2], r[3]];
        crate::rz::fs(|| format!("fs_landing corner {corner:?} origin foretold {:?} bounds -> {b:?}, commit", (ox, oy)));
        // The animation is over whatever its clock says, as in `fs_landed`; the black follows the box (`landing`
        // holds its clip until the window has moved).
        self.fs.until = None;
        self.bounds = Some(b);
        self.back_clip_set(Some(b));
        self.apply(true);
    }

    /// FPUI_FS_ANIM: the window has just moved (WM_WINDOWPOSCHANGED, on its thread). The visual's offset is in
    /// the window's coordinates, so until Skathi places the layer again the picture rides along with the
    /// window: leaving, four desktop frames of a displaced picture; entering, three to four of the windowed
    /// picture in the screen's top-left corner (both measured). Put it back at its box on screen, in the new
    /// coordinates, and commit now, with the window's own move.
    pub unsafe fn fs_landed(&mut self) {
        let (ox, oy) = client_origin(self.fs.hwnd);
        crate::rz::fs(|| {
            format!(
                "fs_landed origin {:?} pending {:?} enter_origin {:?} until {:?} landing {} full_origin {:?} bounds {:?}",
                (ox, oy),
                self.fs.pending.map(|(f, _, at)| (f, at.elapsed().as_millis())),
                self.fs.enter_origin,
                self.fs.until.map(|t| t.saturating_duration_since(Instant::now())),
                self.fs.landing,
                self.fs.full_origin,
                self.bounds
            )
        });
        // Entering: the window is at the screen's origin and the animation waits for its first `place`.
        if let Some((from, _, at)) = self.fs.pending {
            if (ox, oy) != self.fs.enter_origin && at.elapsed() < Duration::from_secs(2) && self.fs.until.is_none() {
                let b = [from[0] - ox, from[1] - oy, from[2], from[3]];
                crate::rz::fs(|| format!("fs_landed enter: bounds -> {b:?}, commit"));
                self.bounds = Some(b);
                // The window is full screen from this commit on, and the animation starts at the first `place`:
                // until then the black stays the old box's too.
                self.back_clip_set(Some(b));
                self.apply(true);
            }
            return;
        }
        if !self.fs.landing {
            return;
        }
        let Some(r) = self.fs.restore else { return };
        if (ox, oy) == self.fs.full_origin {
            return; // still the fullscreen window
        }
        // The window has moved: the animation is over whatever its clock says (the page's timer and this one's
        // `until` are two clocks; skipping here left the landing to Skathi's next placement).
        let early = self.fs.until.map(|t| t.saturating_duration_since(Instant::now()));
        self.fs.landing = false;
        self.fs.until = None;
        self.bounds = Some([r[0] - ox, r[1] - oy, r[2], r[3]]);
        self.apply(true);
        // After the commit: written to a file, this line took about 2 ms of the frame the commit is for (measured).
        eprintln!("[frameplayer mpv] fs-anim landed: origin {:?} -> {:?}, animation left {early:?}", self.fs.full_origin, (ox, oy));
    }

    /// Whether `fit` puts a picture that all but fills the box on the box itself: in a sizing loop of ours.
    fn filling(&self) -> bool {
        self.sizing.is_some() && rz_fill()
    }

    /// A sizing loop begins or ends (WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE, on the window's thread). While one runs
    /// and the video's box is the whole client area, the box follows the window by itself (`sized`) rather than
    /// Skathi's placement, which comes with the page's frame: after the window when it shrinks (measured: in each
    /// of 49 steps the picture stood at the old scale for one to eleven desktop frames, cut by the window, and
    /// with the left or top edge dragged its far side jumped a step and back), and now and then a frame before
    /// it when it grows. Not while a fullscreen transition owns the box.
    pub unsafe fn size_loop(&mut self, hwnd: isize, on: bool) {
        self.in_loop = on;
        if !on {
            if self.sizing.take().is_some() {
                self.sized_at = Some((Instant::now(), 0));
                // Without `fill` from here on: mpv's own rect again, as the chain of the final size will have it.
                self.apply(true);
            }
            return;
        }
        let (cw, ch) = client_size(hwnd);
        let whole = self.bounds == Some([0, 0, cw, ch]);
        let fs = self.fs.pending.is_some() || self.fs.landing || self.fs.until.is_some_and(|t| Instant::now() < t);
        if rz_sync() == 0 || !whole || fs || self.chain.is_none() {
            return;
        }
        self.sizing = Some(hwnd);
        self.sized_at = None;
    }

    /// In a sizing loop of ours the window is about to change size (WM_WINDOWPOSCHANGING, after Skathi has had
    /// the message): whether to wait for the compositor's frame to end, so that the new rect and the picture's
    /// box, committed in `sized` a moment later, come early in the same one (as `fs_moving` does for the
    /// fullscreen transition's move).
    pub fn size_moving(&self) -> bool {
        self.sizing.is_some() && rz_sync() >= 2
    }

    /// The window has moved or changed size (WM_WINDOWPOSCHANGED, on its thread, before Skathi hears of it): in
    /// a sizing loop of ours the box becomes the new client area, committed now, with the window's own rect.
    pub unsafe fn sized(&mut self) {
        if let Some(hwnd) = self.jumping.take() {
            self.jump_to(hwnd);
            return;
        }
        let Some(hwnd) = self.sizing else { return };
        let (cw, ch) = client_size(hwnd);
        let Some(old) = self.bounds else { return };
        if cw <= 0 || ch <= 0 || old == [0, 0, cw, ch] {
            return;
        }
        self.resized_at = Some(Instant::now());
        self.bounds = Some([0, 0, cw, ch]);
        self.apply(true);
        if crate::rz::log_on() {
            crate::rz::line(format!("{:.3} sync [0, 0, {cw}, {ch}] chain {:?}", crate::rz::ms(crate::rz::qpc()), self.chain_size));
        }
        let wake = SK_WAKE.load(Ordering::Relaxed);
        if !wake.is_null() {
            (*wake).kick(true);
        }
    }

    /// The window is about to change size in one step, outside a sizing loop (WM_WINDOWPOSCHANGING, after Skathi
    /// has had the message): the mini player's way in and out, a maximize or a restore, a frame set by a fit, each
    /// step of an animated one. Whether to wait for the compositor's frame to end first, so that the new rect and
    /// the box committed in `jump_to` a moment later start a compositor frame together (as `size_moving` does for
    /// a sizing loop's step).
    ///
    /// Before (KNOWN-ISSUES 78): the box waited for Skathi's placement, which comes with the page's frame at the new
    /// size and is committed only once Skathi has presented that frame. The placement itself was there 7-8 ms after
    /// the change, the commit 17-50 ms after it (later with the pointer on the window, whose first frame at the new
    /// size has the controls in it), and for that long the window had its new size around the old box: on the way
    /// out of the mini player the mini-sized picture in its top-left corner and the black backstop around it, on
    /// the way in a picture of the old size cut by the window.
    ///
    /// Only when the video's box is the whole client area (the box follows the window then; any other layout is the
    /// page's to place), and not while a fullscreen change or a laid-out picture's span has the box.
    pub unsafe fn size_jump(&mut self, hwnd: isize) -> bool {
        self.jumping = None;
        if self.morph.is_some() {
            self.jumping = Some(hwnd);
            // The step was sent right after the compositor's frame (morph.rs `worker_sync`), or waits for it here.
            return !crate::morph::worker_sync();
        }
        if !size_jump_on() || rz_sync() == 0 || self.in_loop || self.sizing.is_some() || self.chain.is_none() || !self.added {
            return false;
        }
        if self.queue.target().is_some() || self.fs_moving_picture() || self.fs.pending.is_some() || span().is_some() || laid_out().is_some() {
            return false;
        }
        if windows::Win32::UI::WindowsAndMessaging::IsIconic(HWND(hwnd as *mut _)).as_bool() {
            return false;
        }
        let (cw, ch) = client_size(hwnd);
        if cw <= 0 || ch <= 0 || self.bounds != Some([0, 0, cw, ch]) {
            return false;
        }
        self.jumping = Some(hwnd);
        rz_sync() >= 2
    }

    /// The window has changed size in one step (`size_jump`, WM_WINDOWPOSCHANGED, on its thread, before Skathi hears
    /// of it): the box becomes the new client area and is committed now, with the window's own rect. The chain
    /// keeps its size until the box has kept its own for `SETTLE`, and until then the picture it has is shown
    /// scaled to where mpv puts it in the new box (`fit`): a picture at the new size and place from the first
    /// desktop frame of the new rect, sharp again when mpv's first frame at the chain's new size comes.
    unsafe fn jump_to(&mut self, hwnd: isize) {
        let (cw, ch) = client_size(hwnd);
        let Some(old) = self.bounds else { return };
        if cw <= 0 || ch <= 0 || old == [0, 0, cw, ch] || old[0] != 0 || old[1] != 0 {
            return;
        }
        self.resized_at = Some(Instant::now());
        self.bounds = Some([0, 0, cw, ch]);
        if self.morph.is_some() {
            // A step of the host's way (morph.rs): the cover is up from its start to its end.
            self.apply(true);
            crate::rz::fs(|| format!("morph step [0, 0, {cw}, {ch}] chain {:?}", self.chain_size));
            return;
        }
        self.jumped = Some((Instant::now(), 0));
        // Only for a change of size the eye reads as another layout (the mini player's way in and out, a maximize
        // or a restore): the steps of a glide are a few pixels each, with a page frame behind each of them, and a
        // cover put up and taken down at every step would blink the controls.
        let (oa, na) = (f64::from(old[2]) * f64::from(old[3]), f64::from(cw) * f64::from(ch));
        if na > oa * 1.5 || oa > na * 1.5 {
            self.cover_show(hwnd);
        }
        self.apply(true);
        crate::rz::fs(|| format!("jump {old:?} -> [0, 0, {cw}, {ch}] chain {:?}, commit", self.chain_size));
        if crate::rz::log_on() {
            crate::rz::line(format!("{:.3} jump [0, 0, {cw}, {ch}] chain {:?}", crate::rz::ms(crate::rz::qpc()), self.chain_size));
        }
        let wake = SK_WAKE.load(Ordering::Relaxed);
        if !wake.is_null() {
            (*wake).kick(true);
        }
    }

    /// After a one-step size change: whether the hold on Skathi's placement is over (three page frames, or
    /// `JUMP_HOLD`). When it is, a placement kept aside that is not the box replaces it (`late`: from
    /// `frame_submitted`, where no placement comes with the call).
    unsafe fn jump_settled(&mut self, late: bool) -> bool {
        if self.morph.is_some() {
            return false;
        }
        let Some((at, frames)) = self.jumped else { return true };
        if frames < 3 && at.elapsed() < JUMP_HOLD {
            return false;
        }
        self.jumped = None;
        let covered = self.cover_hide();
        if late && self.sk_bounds.is_some() && self.sk_bounds != self.bounds {
            self.resized_at = Some(Instant::now());
            self.bounds = self.sk_bounds;
            self.apply(true);
        } else if late && covered {
            // No placement comes with this frame, so Skathi commits nothing after it.
            if let Some(d) = &self.device {
                let _ = d.Commit();
            }
        }
        true
    }

    /// A way of the host's begins (morph.rs): whether this layer can carry it. As for `size_jump`: the video's box is
    /// the whole client area, and no sizing loop, fullscreen change or laid-out picture has it. The cover goes up
    /// over the page now and stays until the page has presented a frame at the end size (`morph_end`). `chain`:
    /// the size the chain is made at for the way (the way out), or none to keep the one it has.
    pub unsafe fn morph_begin(&mut self, hwnd: isize, chain: Option<(u32, u32)>) -> bool {
        if self.morph.is_some() || self.in_loop || self.sizing.is_some() || self.chain.is_none() || !self.added {
            return false;
        }
        if self.queue.target().is_some() || self.fs_moving_picture() || self.fs.pending.is_some() || span().is_some() || laid_out().is_some() {
            return false;
        }
        let (cw, ch) = client_size(hwnd);
        if cw <= 0 || ch <= 0 || self.bounds != Some([0, 0, cw, ch]) {
            return false;
        }
        self.morph = Some(chain);
        self.jumped = None;
        self.jumping = None;
        self.cover_show(hwnd);
        self.apply(true);
        crate::rz::fs(|| format!("morph begin [0, 0, {cw}, {ch}] chain {:?} for {chain:?}", self.chain_size));
        let wake = SK_WAKE.load(Ordering::Relaxed);
        if !wake.is_null() {
            (*wake).kick(chain.is_some());
        }
        true
    }

    /// The chain a way asked for (`morph_begin`'s `chain`) has been presented and taken by the visual, or none was
    /// asked for.
    pub fn morph_ready(&self) -> bool {
        match self.morph {
            Some(Some(c)) => self.chain_size == c,
            _ => true,
        }
    }

    /// The way is over: the window has its end frame and the box with it. The cover stays until Skathi places the
    /// box at that size, i.e. the page has been laid out and presented at it, or the hold of a one-step change is
    /// over (`jump_settled`); the chain takes the box's size `SETTLE` from now.
    pub unsafe fn morph_end(&mut self) {
        if self.morph.take().is_none() {
            return;
        }
        self.jumped = Some((Instant::now(), 0));
        self.resized_at = Some(Instant::now());
        self.apply(true);
        crate::rz::fs(|| format!("morph end {:?} chain {:?}", self.bounds, self.chain_size));
    }

    /// The cover over the page (`Cover`), made at the first one-step size change. Committed by the caller.
    unsafe fn cover_show(&mut self, hwnd: isize) {
        if !jump_cover_on() {
            return;
        }
        if self.cover.is_none() {
            let Some(device) = &self.device else { return };
            let made = (|| -> windows::core::Result<Cover> {
                let target = device.CreateTargetForHwnd(HWND(hwnd as *mut _), true)?;
                let root = device.CreateVisual()?;
                target.SetRoot(&root)?;
                let black = match &self.backstop_chain {
                    Some(chain) => {
                        let v = device.CreateVisual()?;
                        v.SetContent(chain)?;
                        let _ = v.SetOffsetX2(-8000.0);
                        let _ = v.SetOffsetY2(-8000.0);
                        let _ = v.SetTransform2(&windows_numerics::Matrix3x2 { M11: 1000.0, M12: 0.0, M21: 0.0, M22: 1000.0, M31: 0.0, M32: 0.0 });
                        Some(v)
                    }
                    None => None,
                };
                let frame = device.CreateVisual()?;
                let clip = device.CreateRectangleClip()?;
                frame.SetClip(&clip)?;
                let visual = device.CreateVisual()?;
                frame.AddVisual(&visual, false, None::<&IDCompositionVisual>)?;
                Ok(Cover { _target: target, root, black, frame, clip, visual, content: None, shown: false })
            })();
            match made {
                Ok(c) => self.cover = Some(c),
                Err(e) => {
                    eprintln!("[frameplayer mpv] jump cover: {e}");
                    return;
                }
            }
        }
        let Some(c) = self.cover.as_mut() else { return };
        if c.shown {
            return;
        }
        // The black at the back, the picture in front of it (`true` with no reference: behind every sibling).
        if let Some(b) = &c.black {
            let _ = c.root.AddVisual(b, true, None::<&IDCompositionVisual>);
        }
        c.shown = match &c.black {
            Some(b) => c.root.AddVisual(&c.frame, true, b),
            None => c.root.AddVisual(&c.frame, true, None::<&IDCompositionVisual>),
        }
        .is_ok();
        crate::rz::fs(|| "jump cover on".to_string());
    }

    /// The page is drawn at the window's size again: the cover goes. Not committed here (Skathi commits after
    /// presenting the frame whose placement called this). Whether it was shown.
    unsafe fn cover_hide(&mut self) -> bool {
        let Some(c) = self.cover.as_mut() else { return false };
        if !c.shown {
            return false;
        }
        let _ = c.root.RemoveVisual(&c.frame);
        if let Some(b) = &c.black {
            let _ = c.root.RemoveVisual(b);
        }
        c.shown = false;
        crate::rz::fs(|| "jump cover off".to_string());
        true
    }

    /// After a sizing loop of ours: Skathi's placement is the box again. Its frames since the loop ended were laid
    /// out at the final size, so from the second one (or `late`, with no frame to wait for) a placement that is
    /// not the box replaces it. They are the same whenever the element is the whole client area, as it was when
    /// the loop began; this is for a page that changed the element meanwhile.
    unsafe fn size_settled(&mut self, late: bool) {
        let Some((at, frames)) = self.sized_at else { return };
        if self.sizing.is_some() || !(frames >= 2 || (late && at.elapsed() > Duration::from_millis(400))) {
            return;
        }
        self.sized_at = None;
        if self.sk_bounds.is_some() && self.sk_bounds != self.bounds {
            self.resized_at = Some(Instant::now());
            self.bounds = self.sk_bounds;
            self.apply(true);
        }
    }

    /// The backstop's clip (`back_clip`): a box in window pixels, or none (the whole window). Not committed here.
    unsafe fn back_clip_set(&mut self, b: Option<[i32; 4]>) {
        let (Some(holder), Some(bc)) = (&self.backstop, &self.back_clip) else { return };
        match b {
            Some([x, y, w, h]) => {
                let _ = bc.SetLeft2(x as f32);
                let _ = bc.SetTop2(y as f32);
                let _ = bc.SetRight2((x + w) as f32);
                let _ = bc.SetBottom2((y + h) as f32);
                self.back_clipped = holder.SetClip(bc).is_ok();
            }
            None => {
                let _ = holder.SetClip(None::<&windows::Win32::Graphics::DirectComposition::IDCompositionClip>);
                self.back_clipped = false;
            }
        }
    }

    /// The picture's place (`fit`) and the clip for the box, and the visual in or out of the underlay.
    /// `commit`: only from the render thread. On the UI thread (`attach`, `place`) Skathi commits the device
    /// itself right after presenting the frame that carried the placement (`Layer::presented`); a commit of
    /// ours there put the video's new box on screen a frame before the page around it whenever Skathi dropped
    /// that present, which it does while a resize is in progress (KNOWN-ISSUES 3).
    unsafe fn apply(&mut self, commit: bool) {
        let animating = self.fs.until.is_some_and(|t| Instant::now() < t);
        crate::rz::fs(|| format!("apply commit {commit} animating {animating} bounds {:?} chain {:?} pending {} landing {}", self.bounds, self.chain_size, self.fs.pending.is_some(), self.fs.landing));
        // The backstop's clip goes once nothing holds it: not while the animation runs, nor while the way out
        // waits for the window's restore (`landing`), nor while the way in waits for its first `place`
        // (`pending`, at most its two seconds).
        let waiting = self.fs.pending.is_some_and(|(_, _, at)| at.elapsed() < Duration::from_secs(2));
        if self.back_clipped && !animating && !self.fs.landing && !waiting {
            self.back_clip_set(None);
        }
        let (Some(device), Some(underlay), Some(visual), Some(frame), Some(clip)) = (&self.device, &self.underlay, &self.visual, &self.frame, &self.clip) else { return };
        // FPUI_FS_ANIM: the transform belongs to the animation until it ends.
        if animating {
            if commit {
                let _ = device.Commit();
            }
            return;
        }
        self.fs.until = None;
        match self.bounds {
            Some([x, y, w, h]) => {
                let [sx, sy, ox, oy] = Self::fit(self.chain_size, [x as f64, y as f64, w as f64, h as f64], self.filling());
                let _ = visual.SetOffsetX2(ox);
                let _ = visual.SetOffsetY2(oy);
                let _ = visual.SetTransform2(&windows_numerics::Matrix3x2 { M11: sx, M12: 0.0, M21: 0.0, M22: sy, M31: 0.0, M32: 0.0 });
                let _ = clip.SetLeft2(x as f32);
                let _ = clip.SetTop2(y as f32);
                let _ = clip.SetRight2((x + w) as f32);
                let _ = clip.SetBottom2((y + h) as f32);
                if let Some(c) = self.cover.as_mut().filter(|c| c.shown) {
                    let _ = c.visual.SetOffsetX2(ox);
                    let _ = c.visual.SetOffsetY2(oy);
                    let _ = c.visual.SetTransform2(&windows_numerics::Matrix3x2 { M11: sx, M12: 0.0, M21: 0.0, M22: sy, M31: 0.0, M32: 0.0 });
                    let _ = c.clip.SetLeft2(x as f32);
                    let _ = c.clip.SetTop2(y as f32);
                    let _ = c.clip.SetRight2((x + w) as f32);
                    let _ = c.clip.SetBottom2((y + h) as f32);
                    if c.content != self.chain {
                        let _ = match &self.chain {
                            Some(chain) => c.visual.SetContent(chain),
                            None => c.visual.SetContent(None::<&windows::core::IUnknown>),
                        };
                        c.content = self.chain.clone();
                    }
                }
                if !self.added && self.chain.is_some() {
                    // In front of the backstop when there is one; with no reference, `true` puts a visual behind
                    // every sibling (measured: the backstop added with `false` covered the picture).
                    self.added = match &self.backstop {
                        Some(back) => underlay.AddVisual(frame, true, back),
                        None => underlay.AddVisual(frame, true, None::<&IDCompositionVisual>),
                    }
                    .is_ok();
                }
            }
            None => {
                if self.added {
                    let _ = underlay.RemoveVisual(frame);
                    self.added = false;
                }
                if let Some(c) = self.cover.as_mut().filter(|c| c.shown) {
                    let _ = c.root.RemoveVisual(&c.frame);
                    if let Some(b) = &c.black {
                        let _ = c.root.RemoveVisual(b);
                    }
                    c.shown = false;
                }
            }
        }
        if commit {
            let _ = device.Commit();
        }
    }
}

/// The `skathi::Layer` of `<sk-layer name="video">`. Both calls come on Skathi's UI thread inside the paint.
pub struct SkVideoLayer(pub Arc<Mutex<SkVisual>>);

impl skathi::Layer for SkVideoLayer {
    fn attach(&mut self, host: &skathi::LayerHost) {
        let mut s = self.0.lock().unwrap();
        s.attaches += 1;
        unsafe {
            if let (true, Some(underlay), Some(frame)) = (s.added, &s.underlay, &s.frame) {
                let _ = underlay.RemoveVisual(frame);
            }
            if let (Some(underlay), Some(back)) = (&s.underlay, &s.backstop) {
                let _ = underlay.RemoveVisual(back);
            }
            s.cover = None;
            s.backstop = None;
            s.backstop_black = None;
            s.back_clip = None;
            s.back_clipped = false;
            s.added = false;
            s.visual = None;
            s.frame = None;
            s.clip = None;
            preview_layer::VIDEO_COMPOSES.store(host.composition.is_some(), Ordering::Relaxed);
            let Some(c) = host.composition else {
                s.no_composition = true;
                s.device = None;
                s.underlay = None;
                eprintln!("[frameplayer mpv] sk-layer attach {}: window {} has no DirectComposition; nothing can be shown under it", s.attaches, host.window);
                return;
            };
            let device = IDCompositionDevice::from_raw_borrowed(&c.device.as_ptr()).cloned();
            let underlay = IDCompositionVisual::from_raw_borrowed(&c.underlay.as_ptr()).cloned();
            let visual = device.as_ref().and_then(|d| d.CreateVisual().ok());
            if let (Some(v), Some(chain)) = (&visual, &s.chain) {
                let _ = v.SetContent(chain);
            }
            // The chain's visual inside a clipped one (`SkVisual::frame`).
            let framed = device.as_ref().zip(visual.as_ref()).and_then(|(d, v)| {
                let frame = d.CreateVisual().ok()?;
                let clip = d.CreateRectangleClip().ok()?;
                frame.SetClip(&clip).ok()?;
                frame.AddVisual(v, false, None::<&IDCompositionVisual>).ok()?;
                Some((frame, clip))
            });
            eprintln!("[frameplayer mpv] sk-layer attach {}: window {}, device {:?}, underlay {:?}, visual made {}, clipped {}", s.attaches, host.window, c.device, c.underlay, visual.is_some(), framed.is_some());
            s.device = device;
            s.underlay = underlay;
            s.visual = visual;
            (s.frame, s.clip) = framed.unzip();
            s.apply(false);
        }
    }

    fn place(&mut self, placement: Option<skathi::LayerPlacement>) {
        let mut s = self.0.lock().unwrap();
        if let Some(p) = &placement {
            crate::backdrop::note_scale(p.scale);
        }
        let bounds = placement.map(|p| [p.bounds[0].round() as i32, p.bounds[1].round() as i32, p.bounds[2].round().max(1.0) as i32, p.bounds[3].round().max(1.0) as i32]);
        match bounds {
            Some(_) => s.places += 1,
            None => s.hides += 1,
        }
        if s.places + s.hides <= 6 || bounds.is_none() != s.bounds.is_none() {
            eprintln!("[frameplayer mpv] sk-layer place {}: {:?}", s.places + s.hides, placement.map(|p| (p.bounds, p.clip, p.scale, p.opacity)));
        }
        s.sk_bounds = bounds;
        // A way of the host's (morph.rs): the box is the window's at every step, and the page, not told of the
        // window's size until the end, places it at the old one.
        if s.morph.is_some() {
            crate::rz::fs(|| format!("place {bounds:?} kept aside: the box is {:?} (morph)", s.bounds));
            return;
        }
        // A one-step size change of the window: the box is the window's (`jump_to`); a placement of another size is a
        // page frame laid out before the change, kept aside until the hold is over (`jump_settled`).
        if s.jumped.is_some() && bounds.is_some() && s.bounds.is_some() {
            if bounds == s.bounds {
                s.jumped = None;
                unsafe { s.cover_hide() };
            } else if !unsafe { s.jump_settled(false) } {
                crate::rz::fs(|| format!("place {bounds:?} kept aside: the box is {:?} (jump)", s.bounds));
                return;
            }
        }
        // A sizing loop of ours: the box is the window's (`sized`), and this placement is the page's frame
        // catching up with it, or running ahead of it.
        if s.sizing.is_some() && bounds.is_some() && s.bounds.is_some() {
            if crate::rz::log_on() {
                crate::rz::line(format!("{:.3} place {:?} chain {:?} (kept {:?})", crate::rz::ms(crate::rz::qpc()), bounds, s.chain_size, s.bounds));
            }
            return;
        }
        let mut animated = false;
        if let (Some(a), Some(b)) = (s.bounds, bounds) {
            if a[2] != b[2] || a[3] != b[3] {
                // An animation's end is later than now: the settle counts from there.
                if !s.fs.until.is_some_and(|t| Instant::now() < t) {
                    s.resized_at = Some(Instant::now());
                }
                // FPUI_FS_ANIM, entering: the first new size is the fullscreen box; animate to it from the
                // video's old box on screen, in this window's new coordinates.
                if let Some((from, ms, at)) = s.fs.pending.take() {
                    if at.elapsed() < Duration::from_secs(2) {
                        let (ox, oy) = unsafe { client_origin(s.fs.hwnd) };
                        animated = unsafe { s.animate([from[0] - ox, from[1] - oy, from[2], from[3]], b, ms) };
                    }
                }
            }
        }
        crate::rz::fs(|| format!("place {:?} -> {bounds:?} animated {animated} origin {:?}", s.bounds, unsafe { client_origin(s.fs.hwnd) }));
        s.bounds = bounds;
        if !animated {
            unsafe { s.apply(false) };
        }
        if crate::rz::log_on() && crate::rz::SIZING.load(Ordering::Relaxed) {
            crate::rz::line(format!("{:.3} place {:?} chain {:?}", crate::rz::ms(crate::rz::qpc()), bounds, s.chain_size));
        }
        drop(s);
        let wake = SK_WAKE.load(Ordering::Relaxed);
        if !wake.is_null() {
            unsafe { &*wake }.kick(true);
        }
    }

    /// FPUI_GLASS=slang: mpv's picture is what the page's backdrop effects see under the page (backdrop.rs).
    fn picture(&mut self) -> Option<SurfaceHandle> {
        crate::backdrop::picture().cloned()
    }

    /// Every page frame of the window: the glass sync's take wait looks again (backdrop.rs).
    fn frame_submitted(&mut self, frame: skathi::LayerFrame) {
        {
            let mut s = self.0.lock().unwrap();
            if let Some((_, frames)) = s.jumped.as_mut() {
                *frames += 1;
                unsafe { s.jump_settled(true) };
            }
            if let Some((_, frames)) = s.sized_at.as_mut() {
                *frames += 1;
                unsafe { s.size_settled(false) };
            }
        }
        if crate::backdrop::enabled() {
            crate::backdrop::page_frame(frame);
        }
    }
}

/// Whether the layer is an HDR10 swap chain or an 8-bit one (REPORT 45.9): HDR10 while the display the element
/// is on is in HDR, 8-bit sRGB otherwise, and `None` until the display is known. The viewer's SDR output
/// (hdr_choice.rs) and `FPUI_LAYER_SDR=1` force the 8-bit path on any display: mpv then tone-maps an HDR file
/// to SDR, and DWM composes the chain as SDR at the desktop's SDR white. A change of the choice remakes the
/// chain at the next frame, as a change of the display's mode does.
fn layer_hdr(display: &skathi::SurfaceDisplay, sdr: bool) -> Option<bool> {
    if sdr || std::env::var("FPUI_LAYER_SDR").is_ok_and(|v| v == "1") {
        return display.known.then_some(false);
    }
    display.known.then_some(display.hdr)
}

/// The layer's target for a display (REPORT 45.9): HDR10 or 8-bit, the SDR white (Windows' "SDR content
/// brightness") and the peak in nits (`FPUI_LAYER_PEAK` overrides it). `None` until the display is known.
/// Playback's control thread sets its `target-*` from it, and the preview core draws for the same.
fn layer_display(d: &skathi::SurfaceDisplay, sdr: bool) -> Option<preview::Display> {
    let hdr = layer_hdr(d, sdr)?;
    let white = d.sdr_white_nits.filter(|w| *w >= 40.0).unwrap_or(203.0).round();
    let peak = std::env::var("FPUI_LAYER_PEAK").ok().and_then(|v| v.parse::<f32>().ok()).or(d.peak_nits).filter(|p| *p >= white).unwrap_or(1000.0).round();
    Some(preview::Display { hdr, white: white as f64, peak: peak as f64 })
}

/// A window of ours directly under Skathi's, with a flip swap chain mpv renders into.
struct Layer {
    /// `sklayer`: no window of ours; the swap chain is a composition one, shown by Skathi's underlay.
    sk: Option<Arc<Mutex<SkVisual>>>,
    /// The swap chain's kind: `Some(true)` HDR10, `Some(false)` 8-bit sRGB.
    hdr: Option<bool>,
    /// `sklayer`: since when a chain of the other kind waits for mpv's target (`TARGET_KIND`) before the
    /// visual takes it.
    kind_since: Option<Instant>,
    /// `sklayer`: the kind of the chain the visual shows (`hdr` is the kind rendered into).
    shown_hdr: Option<bool>,
    /// `sklayer`: since when the visual has refused the pending chain (`SetContent`), for `KIND_RETRY_FOR`.
    refused_since: Option<Instant>,
    above: HWND,
    win: HWND,
    factory: IDXGIFactory2,
    chain: Option<IDXGISwapChain1>,
    size: (u32, u32),
    rect: (i32, i32, i32, i32),
}

/// The kind of chain mpv's target was last set for (`Some(true)` HDR10) and when, by the control thread;
/// `(None, None)` while it writes a new target.
static TARGET_KIND: Mutex<(Option<bool>, Option<Instant>)> = Mutex::new((None, None));
/// How long a chain of the other kind is rendered into, unseen, after mpv's target was set for it, before
/// the visual takes it. mpv applies a changed target a while after the property is set (render options
/// reach the render API through its VO thread, and nothing says when: `video-target-params` is empty under
/// the render API), and a frame drawn in between with the old target shows wrong colours (measured on the
/// HDR output switch: 67-80 ms of a washed-out frame paused, flashes of up to 60 ms playing). Until then the
/// visual keeps the old chain's last frame.
const TARGET_SETTLE: Duration = Duration::from_millis(200);
/// A chain of the other kind is shown after this however mpv's target stands, rather than never.
const KIND_GIVE_UP: Duration = Duration::from_millis(1000);
/// How long a refused hand-over or a failed present of a chain of the other kind asks for more turns while
/// nothing else would (paused). After that the next frame mpv sends tries again, as for any other chain.
const KIND_RETRY_FOR: Duration = Duration::from_millis(3000);

/// How long the element's box must keep its size before the `sklayer` swap chain is made that size.
const SETTLE: Duration = Duration::from_millis(120);

/// `Layer::make_backstop`, unless `FPUI_BACKSTOP=0`.
fn backstop_on() -> bool {
    std::env::var("FPUI_BACKSTOP").map_or(true, |v| v != "0")
}

impl Layer {
    /// `sklayer`, after a successful present. When the present went to a new chain of the settled size
    /// (`target_visual`), the visual takes it as its content, with the stretch for its size, in one commit of
    /// ours: content and transform change together, after the chain's first frame was handed to the
    /// compositor (and `wait` more, a refresh, so that it is the frame composed). The old chain goes.
    /// A chain of the other kind (`kind_since`) is taken only once mpv's target has been set for its kind
    /// for `TARGET_SETTLE`; until then frames keep going to it unseen, a redraw asked for each (paused).
    /// `began`: when the turn that rendered the presented frame began. A confirmed hand-over needs a frame
    /// whose render began once mpv's target had settled for the chain's kind, not only a settled target.
    /// `rendered`: mpv rendered the frame without an error; a chain of the other kind is not shown on one
    /// that failed, since the old chain's frame is known to be right.
    unsafe fn presented_size(&mut self, wait: Duration, began: Instant, rendered: bool) {
        let (Some(sk), Some(chain)) = (self.sk.clone(), self.chain.clone()) else { return };
        if sk.lock().unwrap().chain.as_ref() == Some(&chain) {
            return;
        }
        // The target a confirmed hand-over was judged on, checked again just before the visual takes the chain.
        let mut judged = None;
        if let Some(since) = self.kind_since {
            let (kind, at) = *TARGET_KIND.lock().unwrap();
            let ready = rendered && kind == self.hdr && at.is_some_and(|t| began >= t + TARGET_SETTLE);
            if !ready && since.elapsed() < KIND_GIVE_UP {
                kick_sk_forced();
                return;
            }
            if ready {
                judged = Some((kind, at));
            }
            eprintln!("[frameplayer mpv] sk-layer: chain of the other kind shown after {} ms{}", since.elapsed().as_millis(), if ready { "" } else { " (mpv's target not confirmed)" });
        }
        std::thread::sleep(wait);
        let mut s = sk.lock().unwrap();
        // The control thread empties `TARGET_KIND` before it writes mpv's target and stamps it after, so a target
        // that began to move during the wait shows here as a change: the frame is no longer known to be right, and
        // the chain waits for one rendered after the new target settled (the one-second fallback stays as it was).
        if let (Some(was), Some(since)) = (judged, self.kind_since) {
            if *TARGET_KIND.lock().unwrap() != was && since.elapsed() < KIND_GIVE_UP {
                drop(s);
                eprintln!("[frameplayer mpv] sk-layer: mpv's target moved before the hand-over; the chain waits");
                kick_sk_forced();
                return;
            }
        }
        // Refused, the visual keeps what it had and nothing is recorded: the next present tries again, rather
        // than a chain counted as shown while the old one stays on screen. A redraw is asked for, a refresh
        // later (paused, nothing else would come).
        let refused = s.visual.as_ref().and_then(|v| v.SetContent(&chain).err());
        if let Some(e) = refused {
            eprintln!("[frameplayer mpv] sk-layer: the visual refused the new chain: {e}");
            drop(s);
            // Any pending chain, of the other kind or of a new size: paused, nothing else would ask again.
            if self.refused_since.get_or_insert_with(Instant::now).elapsed() < KIND_RETRY_FOR {
                std::thread::sleep(wait.max(Duration::from_millis(8)));
                kick_sk_forced();
            }
            return;
        }
        // A chain of the other kind is now the one shown: one more turn hands its frame to the glass backdrop,
        // which the settling turns did not.
        if self.kind_since.take().is_some() {
            kick_sk_forced();
        }
        self.refused_since = None;
        self.shown_hdr = self.hdr;
        s.chain = Some(chain.clone());
        s.chain_size = self.size;
        // An animation that waited for this chain (a laid-out picture's span) starts in the same commit.
        if let Some((from, to, ms)) = s.fs.deferred.take() {
            s.fs.until = None;
            if !s.animate(from, to, ms) {
                s.resized_at = Some(Instant::now());
            }
        }
        s.apply(true);
        if crate::rz::log_on() && crate::rz::SIZING.load(Ordering::Relaxed) {
            crate::rz::line(format!("{:.3} vchain {}x{} committed", crate::rz::ms(crate::rz::qpc()), self.size.0, self.size.1));
        }
    }

    unsafe fn new(dev: &ID3D11Device, above: HWND) -> Result<Self, String> {
        let class = windows::core::w!("fpui-layer");
        let wc = WNDCLASSW { lpfnWndProc: Some(layer_proc), lpszClassName: class, ..Default::default() };
        RegisterClassW(&wc);
        let win = CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, class, PCWSTR::null(), WS_POPUP, 0, 0, 64, 64, None, None, Some(wc.hInstance), None)
            .map_err(|e| format!("CreateWindowExW (layer): {e}"))?;
        LAYER_ABOVE.store(above.0 as isize, Ordering::Relaxed);
        // An owned window is always above its owner: Skathi's window becomes ours.
        SetWindowLongPtrW(above, GWLP_HWNDPARENT, win.0 as isize);
        let factory: IDXGIFactory2 = dev.cast::<IDXGIDevice>().and_then(|d| d.GetAdapter()).and_then(|a| a.GetParent()).map_err(|e| format!("IDXGIFactory2: {e}"))?;
        Ok(Self { sk: None, hdr: None, kind_since: None, shown_hdr: None, refused_since: None, above, win, factory, chain: None, size: (0, 0), rect: (0, 0, 0, 0) })
    }

    unsafe fn new_visual(dev: &ID3D11Device, sk: Arc<Mutex<SkVisual>>) -> Result<Self, String> {
        let factory: IDXGIFactory2 = dev.cast::<IDXGIDevice>().and_then(|d| d.GetAdapter()).and_then(|a| a.GetParent()).map_err(|e| format!("IDXGIFactory2: {e}"))?;
        Ok(Self { sk: Some(sk), hdr: None, kind_since: None, shown_hdr: None, refused_since: None, above: HWND::default(), win: HWND::default(), factory, chain: None, size: (0, 0), rect: (0, 0, 0, 0) })
    }

    /// `sklayer`: the swap chain at the element's size (as `place` last gave it), made or resized here and
    /// handed to the visual; the back buffer to render into.
    unsafe fn target_visual(&mut self, dev: &ID3D11Device, hdr: Option<bool>) -> Result<Option<ID3D11Texture2D>, String> {
        // The options and the chain they belong to are being changed (a laid-out picture's span): no frame.
        LAID_TURN.store(false, Ordering::Release);
        if LAID_HOLD.load(Ordering::Acquire) {
            return Ok(None);
        }
        let sk = self.sk.clone().unwrap();
        let mut s = sk.lock().unwrap();
        if s.span_due() && !LAID_ENDING.swap(true, Ordering::Relaxed) {
            if let Some(end) = SPAN_END.get() {
                std::thread::spawn(end);
            }
        }
        s.size_settled(true);
        let (Some([_, _, w, h]), Some(want_hdr)) = (s.bounds, hdr) else { return Ok(None) };
        if s.visual.is_none() {
            return Ok(None);
        }
        if s.backstop.is_none() && backstop_on() {
            if let Err(e) = self.make_backstop(dev, &mut s) {
                eprintln!("[frameplayer mpv] sk-layer backstop: {e}");
            }
        }
        let size = s.wanted_chain([0, 0, w, h]);
        // A laid-out picture's chain that no longer covers the box at its scale (a drag past its margin, or across
        // the shape where the measure changes) is not waited for: until the new one is in, the box shows the old
        // one larger than the scale calls for (`laid_scale`). Not when the wanted chain is the box itself (a narrow
        // box out of a sizing loop): that would be a chain remade with every step of whatever moves the box.
        //
        // And not through a fullscreen change. Its animation is made for the chain it started with: a chain put
        // in under it was shown with that animation's transform, and since nothing places the picture again
        // once the change is over, it stayed so. From a window narrower than 4:3 that was the screen's own chain
        // at five times its size, a corner of the sun in a black screen until the next fullscreen change
        // (measured, KNOWN-ISSUES 50).
        let uncovered = !s.fs_moving_picture() && laid_out().is_some_and(|(k, _)| size != (w as u32, h as u32) && !laid_covers(k, self.size, w as u32, h as u32));
        if self.chain.is_some() && self.hdr != Some(want_hdr) {
            // The other kind of chain (the display's mode, or the viewer's HDR output choice, changed): made at
            // the size the visual shows and handed over as a resize's is, by `presented_size`, once mpv's target
            // is set for it (`TARGET_KIND`), so the visual keeps the old chain's last frame until then. Emptied
            // first, the visual showed the black backstop for a frame at each switch of the choice (measured at
            // 60 fps, one captured frame); handed over at its first frame, it showed frames drawn with the old
            // target.
            let size = s.chain_size;
            self.chain = Some(self.make_chain(dev, size, want_hdr)?);
            self.hdr = Some(want_hdr);
            self.kind_since = Some(Instant::now());
            self.size = size;
            let wake = SK_WAKE.load(Ordering::Relaxed);
            if !wake.is_null() {
                (*wake).force.store(true, Ordering::Relaxed);
            }
        } else if self.chain.is_none() {
            let chain = self.make_chain(dev, size, want_hdr)?;
            if let Some(v) = &s.visual {
                let _ = v.SetContent(&chain);
            }
            s.chain = Some(chain.clone());
            s.chain_size = size;
            self.hdr = Some(want_hdr);
            self.shown_hdr = Some(want_hdr);
            self.chain = Some(chain);
            self.size = size;
            s.apply(true);
        } else if size != self.size && (uncovered || s.morph.is_some_and(|m| m == Some(size)) || LAID_NOW.swap(false, Ordering::Relaxed) || !s.resized_at.is_some_and(|t| t.elapsed() < SETTLE)) {
            // The box has kept this size for `SETTLE`: a chain of that size, rendered and presented before the
            // visual takes it (`presented_size`), so content and stretch change in one commit. Until then the
            // chain keeps its size and the visual stretches it to the box, and that stretch goes on screen
            // only in Skathi's own commit, with the frame of the page that carried the box. A chain resized
            // with every step had its new-size frame presented on our clock while the window took the step
            // on Skathi's: shrinking, the picture was a step smaller than the window for a desktop frame,
            // the desktop showing through at its edge (measured, KNOWN-ISSUES 3).
            self.chain = Some(self.make_chain(dev, size, want_hdr)?);
            self.size = size;
            // Rendered even when nothing new is playing (paused).
            let wake = SK_WAKE.load(Ordering::Relaxed);
            if !wake.is_null() {
                (*wake).force.store(true, Ordering::Relaxed);
            }
        }
        let Some(chain) = &self.chain else { return Ok(None) };
        RENDER_KIND.store(if self.hdr == Some(true) { 2 } else { 1 }, Ordering::Release);
        // A frame is drawn from here until this is called again; a hold set meanwhile waits for that.
        LAID_TURN.store(true, Ordering::Release);
        if LAID_HOLD.load(Ordering::Acquire) {
            LAID_TURN.store(false, Ordering::Release);
            return Ok(None);
        }
        chain.GetBuffer::<ID3D11Texture2D>(0).map(Some).map_err(|e| format!("GetBuffer: {e}"))
    }

    /// A live resize on Windows shows each step's window frame a desktop frame before Skathi's content
    /// of that size arrives (measured on a page with no video too: KNOWN-ISSUES 20). The window is
    /// transparent, so the strip in between showed whatever is behind it. This visual is opaque black,
    /// 16000 px square around the client origin, behind everything in the underlay: the strip is black
    /// instead, the colour of the player's own edges. A 16x16 swap chain cleared once and stretched;
    /// DirectComposition clips it to the window. `FPUI_BACKSTOP=0` leaves it out.
    unsafe fn make_backstop(&self, dev: &ID3D11Device, s: &mut SkVisual) -> Result<(), String> {
        let (Some(device), Some(underlay)) = (s.device.clone(), s.underlay.clone()) else { return Ok(()) };
        let desc = DXGI_SWAP_CHAIN_DESC1 {
            Width: 16,
            Height: 16,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
            BufferCount: 2,
            Scaling: DXGI_SCALING_STRETCH,
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
            AlphaMode: DXGI_ALPHA_MODE_IGNORE,
            ..Default::default()
        };
        let chain = self.factory.CreateSwapChainForComposition(dev, &desc, None).map_err(|e| format!("CreateSwapChainForComposition: {e}"))?;
        let buf: ID3D11Texture2D = chain.GetBuffer(0).map_err(|e| format!("GetBuffer: {e}"))?;
        let mut rtv = None;
        dev.CreateRenderTargetView(&buf, None, Some(&mut rtv)).map_err(|e| format!("CreateRenderTargetView: {e}"))?;
        let ctx = dev.GetImmediateContext().map_err(|e| format!("GetImmediateContext: {e}"))?;
        ctx.ClearRenderTargetView(rtv.as_ref().unwrap(), &[0.0, 0.0, 0.0, 1.0]);
        chain.Present(0, DXGI_PRESENT(0)).ok().map_err(|e| format!("Present: {e}"))?;
        let visual = device.CreateVisual().map_err(|e| format!("CreateVisual: {e}"))?;
        visual.SetContent(&chain).map_err(|e| format!("SetContent: {e}"))?;
        let _ = visual.SetOffsetX2(-8000.0);
        let _ = visual.SetOffsetY2(-8000.0);
        let _ = visual.SetTransform2(&windows_numerics::Matrix3x2 { M11: 1000.0, M12: 0.0, M21: 0.0, M22: 1000.0, M31: 0.0, M32: 0.0 });
        // In an untransformed holder, whose clip is in window pixels (`SkVisual::back_clip`).
        let holder = device.CreateVisual().map_err(|e| format!("CreateVisual: {e}"))?;
        holder.AddVisual(&visual, false, None::<&IDCompositionVisual>).map_err(|e| format!("AddVisual: {e}"))?;
        let clip = device.CreateRectangleClip().ok();
        // Behind every sibling (`true` with no reference); `apply` adds the video in front of it.
        underlay.AddVisual(&holder, true, None::<&IDCompositionVisual>).map_err(|e| format!("AddVisual: {e}"))?;
        let _ = device.Commit();
        eprintln!("[frameplayer mpv] sk-layer backstop: black, behind the video");
        s.backstop = Some(holder);
        s.backstop_black = Some(visual);
        s.back_clip = clip;
        s.back_clipped = false;
        s.backstop_chain = Some(chain);
        Ok(())
    }

    unsafe fn make_chain(&self, dev: &ID3D11Device, size: (u32, u32), hdr: bool) -> Result<IDXGISwapChain1, String> {
        crate::rz::start_chain(size.0, size.1);
        let desc = DXGI_SWAP_CHAIN_DESC1 {
            Width: size.0,
            Height: size.1,
            Format: if hdr { DXGI_FORMAT_R10G10B10A2_UNORM } else { DXGI_FORMAT_B8G8R8A8_UNORM },
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            // Shader input too while the video is the glass's picture: an HDR10 frame is mapped from the back buffer
            // into the picture's 8-bit texture by a pass (backdrop.rs).
            BufferUsage: if crate::backdrop::enabled() { DXGI_USAGE_RENDER_TARGET_OUTPUT | DXGI_USAGE_SHADER_INPUT } else { DXGI_USAGE_RENDER_TARGET_OUTPUT },
            BufferCount: 2,
            Scaling: DXGI_SCALING_STRETCH,
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
            AlphaMode: DXGI_ALPHA_MODE_IGNORE,
            ..Default::default()
        };
        let chain = self.factory.CreateSwapChainForComposition(dev, &desc, None).map_err(|e| format!("CreateSwapChainForComposition (sk-layer): {e}"))?;
        if hdr {
            let space = chain.cast::<IDXGISwapChain3>().and_then(|c3| c3.SetColorSpace1(DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020));
            eprintln!("[frameplayer mpv] sk-layer: {}x{} R10G10B10A2, HDR10 color space: {space:?}", size.0, size.1);
        } else {
            eprintln!("[frameplayer mpv] sk-layer: {}x{} B8G8R8A8, sRGB (8-bit)", size.0, size.1);
        }
        Ok(chain)
    }

    /// Keeps the window on Skathi's client area and the swap chain at its size; the back buffer to render into.
    unsafe fn target(&mut self, dev: &ID3D11Device, hdr: Option<bool>) -> Result<Option<ID3D11Texture2D>, String> {
        if self.sk.is_some() {
            return self.target_visual(dev, hdr);
        }
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            DispatchMessageW(&msg);
        }
        let mut c = RECT::default();
        let mut p = windows::Win32::Foundation::POINT::default();
        if GetClientRect(self.above, &mut c).is_err() || !windows::Win32::Graphics::Gdi::ClientToScreen(self.above, &mut p).as_bool() {
            return Ok(None);
        }
        let shown = IsWindowVisible(self.above).as_bool() && !IsIconic(self.above).as_bool() && c.right > 0 && c.bottom > 0;
        if !shown {
            if self.rect != (0, 0, 0, 0) {
                let _ = ShowWindow(self.win, SW_HIDE);
                self.rect = (0, 0, 0, 0);
            }
            return Ok(None);
        }
        let want = (p.x, p.y, c.right, c.bottom);
        if want != self.rect {
            let _ = SetWindowPos(self.win, Some(self.above), want.0, want.1, want.2, want.3, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            self.rect = want;
        }
        let size = (c.right as u32, c.bottom as u32);
        // The display's mode is not known yet, or it changed (HDR switched by the user, the window moved to
        // another monitor): a flip swap chain cannot change its kind in place, so it is made anew.
        let Some(want_hdr) = hdr else { return Ok(None) };
        if self.chain.is_some() && self.hdr != Some(want_hdr) {
            self.chain = None;
        }
        if self.chain.is_none() {
            let desc = DXGI_SWAP_CHAIN_DESC1 {
                Width: size.0,
                Height: size.1,
                Format: if want_hdr { DXGI_FORMAT_R10G10B10A2_UNORM } else { DXGI_FORMAT_B8G8R8A8_UNORM },
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                BufferCount: 2,
                Scaling: DXGI_SCALING_STRETCH,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                ..Default::default()
            };
            let chain = self.factory.CreateSwapChainForHwnd(dev, self.win, &desc, None, None).map_err(|e| format!("CreateSwapChainForHwnd (layer): {e}"))?;
            if want_hdr {
                let space = chain.cast::<IDXGISwapChain3>().and_then(|c3| c3.SetColorSpace1(DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020));
                eprintln!("[frameplayer mpv] layer: {}x{} R10G10B10A2, HDR10 color space: {space:?}", size.0, size.1);
            } else {
                eprintln!("[frameplayer mpv] layer: {}x{} B8G8R8A8, sRGB (8-bit)", size.0, size.1);
            }
            self.hdr = Some(want_hdr);
            self.chain = Some(chain);
            self.size = size;
        } else if let (true, Some(chain)) = (size != self.size, self.chain.as_ref()) {
            chain.ResizeBuffers(0, size.0, size.1, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0)).map_err(|e| format!("ResizeBuffers (layer): {e}"))?;
            self.size = size;
            eprintln!("[frameplayer mpv] layer: {}x{}", size.0, size.1);
        }
        self.chain.as_ref().unwrap().GetBuffer::<ID3D11Texture2D>(0).map(Some).map_err(|e| format!("GetBuffer: {e}"))
    }
}

impl Drop for Layer {
    fn drop(&mut self) {
        self.chain = None;
        if let Some(sk) = self.sk.take() {
            let mut s = sk.lock().unwrap();
            if let Some(v) = &s.visual {
                let _ = unsafe { v.SetContent(None::<&windows::core::IUnknown>) };
            }
            s.chain = None;
            s.chain_size = (0, 0);
            unsafe { s.apply(true) };
            return;
        }
        unsafe {
            LAYER_ABOVE.store(0, Ordering::Relaxed);
            let _ = DestroyWindow(self.win);
        }
    }
}

// ---- the overlay ---------------------------------------------------------------------------------

/// libplacebo's overlay pass leaves premultiplied alpha; Skathi composites a surface as straight
/// alpha. One texel in, one out: no sampler, no constants.
const UNPREMUL_HLSL: &str = "
Texture2D<float4> src : register(t0);
float4 vs(uint id : SV_VertexID) : SV_Position {
    float2 uv = float2((id << 1) & 2, id & 2);
    return float4(uv * float2(2, -2) + float2(-1, 1), 0, 1);
}
float4 ps(float4 pos : SV_Position) : SV_Target {
    float4 c = src.Load(int3(pos.xy, 0));
    if (c.a <= 0) return float4(0, 0, 0, 0);
    c.rgb = saturate(c.rgb / c.a);
    return c;
}
";

struct Unpremul {
    vs: ID3D11VertexShader,
    ps: ID3D11PixelShader,
}

impl Unpremul {
    unsafe fn new(dev: &ID3D11Device) -> Result<Self, String> {
        let compile = |entry: &[u8], target: &[u8]| -> Result<Vec<u8>, String> {
            let (mut code, mut errors) = (None, None);
            let r = D3DCompile(
                UNPREMUL_HLSL.as_ptr().cast(),
                UNPREMUL_HLSL.len(),
                PCSTR::null(),
                None,
                None,
                PCSTR(entry.as_ptr()),
                PCSTR(target.as_ptr()),
                0,
                0,
                &mut code,
                Some(&mut errors),
            );
            let text = |b: &ID3DBlob| std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec();
            match (r, code) {
                (Ok(()), Some(code)) => Ok(text(&code)),
                (e, _) => Err(format!("D3DCompile: {e:?} {}", errors.as_ref().map(|b| String::from_utf8_lossy(&text(b)).into_owned()).unwrap_or_default())),
            }
        };
        let (vs_code, ps_code) = (compile(b"vs\0", b"vs_5_0\0")?, compile(b"ps\0", b"ps_5_0\0")?);
        let (mut vs, mut ps) = (None, None);
        dev.CreateVertexShader(&vs_code, None, Some(&mut vs)).map_err(|e| format!("CreateVertexShader: {e}"))?;
        dev.CreatePixelShader(&ps_code, None, Some(&mut ps)).map_err(|e| format!("CreatePixelShader: {e}"))?;
        Ok(Self { vs: vs.ok_or("no vertex shader")?, ps: ps.ok_or("no pixel shader")? })
    }

    /// `src` into `dst`, both `size`. mpv's renderer sets every state it uses and asks for the
    /// rest at its defaults (render_d3d11.h), so the context is left cleared.
    unsafe fn run(&self, ctx: &ID3D11DeviceContext, src: &ID3D11ShaderResourceView, dst: &ID3D11RenderTargetView, size: (u32, u32)) {
        ctx.ClearState();
        ctx.OMSetRenderTargets(Some(&[Some(dst.clone())]), None);
        ctx.RSSetViewports(Some(&[D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: size.0 as f32, Height: size.1 as f32, MinDepth: 0.0, MaxDepth: 1.0 }]));
        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx.VSSetShader(&self.vs, None);
        ctx.PSSetShader(&self.ps, None);
        ctx.PSSetShaderResources(0, Some(&[Some(src.clone())]));
        ctx.Draw(3, 0);
        ctx.ClearState();
    }
}

/// The overlay's two textures: mpv's target (ours alone) and the shared one Skathi copies from.
/// A ring of one: text changes a few times a second at most, and the slot's release is waited for.
struct Overlay {
    /// The rows of the element the textures cover: `size.1` rows from `offset_y` down.
    size: (u32, u32),
    offset_y: u32,
    target: ID3D11Texture2D,
    target_view: ID3D11ShaderResourceView,
    slot: Slot,
    slot_view: ID3D11RenderTargetView,
}

unsafe fn make_overlay(stop: &AtomicBool, dev: &ID3D11Device, size: (u32, u32), offset_y: u32) -> Result<Overlay, String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: size.0,
        Height: size.1,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_R8G8B8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
        CPUAccessFlags: 0,
        MiscFlags: 0,
    };
    let mut target = None;
    dev.CreateTexture2D(&desc, None, Some(&mut target)).map_err(|e| format!("CreateTexture2D (overlay) {}x{}: {e}", size.0, size.1))?;
    let target = target.ok_or("no texture")?;
    let mut target_view = None;
    dev.CreateShaderResourceView(&target, None, Some(&mut target_view)).map_err(|e| format!("CreateShaderResourceView: {e}"))?;
    let slot = make_slot(stop, dev, size.0, size.1, DXGI_FORMAT_B8G8R8A8_UNORM)?;
    let mut slot_view = None;
    dev.CreateRenderTargetView(&slot.tex, None, Some(&mut slot_view)).map_err(|e| format!("CreateRenderTargetView: {e}"))?;
    Ok(Overlay { size, offset_y, target, target_view: target_view.ok_or("no view")?, slot, slot_view: slot_view.ok_or("no view")? })
}

/// `FPUI_OVL_BAND=0`: the overlay element is always the whole video element.
fn band_wanted() -> bool {
    !std::env::var("FPUI_OVL_BAND").is_ok_and(|v| v == "0")
}

/// How long after the last text the overlay's textures are freed (`FPUI_OVL_DROP`, ms; 0: never).
fn overlay_drop_after() -> Option<Duration> {
    let ms: u64 = std::env::var("FPUI_OVL_DROP").ok().and_then(|v| v.parse().ok()).unwrap_or(2000);
    (ms > 0).then(|| Duration::from_millis(ms))
}

/// `SKIP_RENDERING`: mpv does its bookkeeping for the frame and nothing is drawn.
unsafe fn skip_frame(api: &Api, ctx: Handle) {
    let (mut skip, mut block): (c_int, c_int) = (1, 0);
    let mut params = [
        RenderParam { kind: PARAM_SKIP_RENDERING, data: (&mut skip as *mut c_int).cast() },
        RenderParam { kind: PARAM_BLOCK_FOR_TARGET_TIME, data: (&mut block as *mut c_int).cast() },
        RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
    ];
    (api.render_render)(ctx, params.as_mut_ptr());
    (api.render_report_swap)(ctx);
}

#[allow(clippy::too_many_arguments)]
fn render_thread(
    api: Arc<Api>,
    mpv: Raw,
    surface: SurfaceHandle,
    overlay_surface: Option<SurfaceHandle>,
    ui: Option<skathi::Handle>,
    stop: Arc<AtomicBool>,
    state: Arc<RenderState>,
    route: Route,
    geo: Arc<VideoGeo>,
    stats: Arc<Stats>,
    window: isize,
    sk_visual: Arc<Mutex<SkVisual>>,
) {
    let fail = |e: String| {
        eprintln!("[frameplayer mpv] {e}");
        *state.error.lock().unwrap() = e;
        state.phase.store(2, Ordering::Release);
    };
    let ring_n: usize = std::env::var("FPUI_RING").ok().and_then(|v| v.parse().ok()).unwrap_or(RING).max(1);
    let skip_repeats = resample();
    unsafe {
        let dev = match own_device(&stop, &surface) {
            Ok(d) => d,
            Err(e) => return fail(e),
        };
        let (ctx, ctx4) = match dev.GetImmediateContext().and_then(|c| c.cast::<ID3D11DeviceContext4>().map(|c4| (c, c4))) {
            Ok(c) => c,
            Err(e) => return fail(format!("immediate context: {e}")),
        };
        let slot_event = match CreateEventW(None, false, false, PCWSTR::null()) {
            Ok(e) => e,
            Err(e) => return fail(format!("CreateEventW: {e}")),
        };
        let api_type = CString::new("d3d11").unwrap();
        let mut init = D3d11Init { device: dev.as_raw() };
        let renderer = std::env::var("FPUI_RENDERER").ok().and_then(|r| CString::new(r).ok());
        let mut params = vec![
            RenderParam { kind: PARAM_API_TYPE, data: api_type.as_ptr() as *mut c_void },
            RenderParam { kind: PARAM_D3D11_INIT_PARAMS, data: (&mut init as *mut D3d11Init).cast() },
        ];
        if let Some(r) = &renderer {
            params.push(RenderParam { kind: PARAM_RENDERER, data: r.as_ptr() as *mut c_void });
        }
        params.push(RenderParam { kind: PARAM_END, data: std::ptr::null_mut() });
        let mut rctx: Handle = std::ptr::null_mut();
        let e = (api.render_create)(&mut rctx, mpv.0, params.as_mut_ptr());
        if e != 0 {
            let _ = CloseHandle(slot_event);
            return fail(format!("mpv_render_context_create (d3d11): {}", api.err(e)));
        }
        let wake: &'static Wake = Box::leak(Box::new(Wake { pending: Mutex::new(false), cond: Condvar::new(), force: AtomicBool::new(false) }));
        (api.render_set_update_callback)(rctx, Some(on_update), (wake as *const Wake) as *mut c_void);
        // (The surface's format is set below, and not at all on the layer route: a half-float surface is what
        // switches Skathi's window to half-float output.)
        // A resize, a visibility change or a new device: look again at once, and draw the frame anew.
        let _watch = surface.on_change(move |_, _| wake.kick(true));
        // The overlay: on until the libmpv turns out not to know the parameter.
        if route != Route::Layer && route != Route::SkLayer {
            surface.set_format(SurfaceFormat::Rgba16Float);
        }
        let unpremul = match (route == Route::Split, &overlay_surface) {
            (true, Some(o)) => {
                o.set_format(SurfaceFormat::Bgra8);
                match Unpremul::new(&dev) {
                    Ok(u) => Some(u),
                    Err(e) => {
                        eprintln!("[frameplayer mpv] overlay off: {e}");
                        None
                    }
                }
            }
            _ => None,
        };
        let _watch_overlay = overlay_surface.as_ref().filter(|_| unpremul.is_some()).map(|o| o.on_change(move |_, _| wake.kick(true)));
        let mut split = unpremul.is_some();
        stats.split.store(split, Ordering::Relaxed);
        let drop_after = overlay_drop_after();
        let mut overlay: Option<Overlay> = None;
        // On screen now / the next render has to draw the text again / when text was last seen /
        // the element asked to be the whole video element, since when the text has fitted the
        // band again, and when the page was last told.
        let (mut ovl_shown, mut ovl_force, mut ovl_last_text) = (false, false, Instant::now());
        let (mut ovl_full, mut ovl_calm, mut ovl_told) = (!band_wanted(), None::<Instant>, None::<(bool, Instant)>);
        eprintln!(
            "[frameplayer mpv] D3D11 render context (renderer {}); route {route:?}, ring {ring_n}, {}",
            renderer.as_ref().map_or("not passed".into(), |r| r.to_string_lossy().into_owned()),
            if skip_repeats { "display-resample, repeats skipped" } else { "video-sync=audio" }
        );
        state.phase.store(1, Ordering::Release);

        let idle_ring = std::env::var("FPUI_IDLE_RING").is_ok_and(|v| v == "1");
        // REPORT 45: the layer under the window instead of the surface's ring.
        if route == Route::SkLayer {
            SK_WAKE.store(wake as *const Wake as *mut Wake, Ordering::Relaxed);
        }
        let mut layer = match (route == Route::Layer, window) {
            _ if route == Route::SkLayer => match Layer::new_visual(&dev, sk_visual.clone()) {
                Ok(l) => Some(l),
                Err(e) => return fail(e),
            },
            (true, 0) => return fail("the layer route needs the window's handle".into()),
            (true, h) => match Layer::new(&dev, HWND(h as *mut _)) {
                Ok(l) => Some(l),
                Err(e) => return fail(e),
            },
            _ => None,
        };
        let mut ring: Vec<Slot> = Vec::new();
        let mut size = (0u32, 0u32);
        let mut index = 0usize;
        let mut logged_errors = 0u32;
        let mut last_hidden_log = Instant::now();
        // The running average of a turn (texture wait, render, present), and the last refresh
        // period seen, for a turn that finds none.
        let mut render_time = Duration::ZERO;
        let mut last_period = Duration::from_micros(4167);
        // glass-proto, FPUI_GLASS=native: the control bar's blur, drawn into the sklayer chain (glass.rs).
        let mut glass_pass = match (route == Route::SkLayer && crate::glass::native_on()).then(|| crate::glass::GlassPass::new(&dev)) {
            Some(Ok(g)) => Some(g),
            Some(Err(e)) => {
                eprintln!("[frameplayer glass] off: {e}");
                None
            }
            None => None,
        };
        // glass2, FPUI_GLASS=slang…: the video's frame as a backdrop source (backdrop.rs).
        let mut backdrop_pass = match (route == Route::SkLayer && crate::backdrop::enabled()).then(|| crate::backdrop::BackdropPass::new(&dev)) {
            Some(Ok(b)) => Some(b),
            Some(Err(e)) => {
                eprintln!("[frameplayer backdrop] off: {e}");
                None
            }
            None => None,
        };
        let mut last_present = Instant::now();
        let mut glass_ns: u64 = 0;
        while !stop.load(Ordering::Relaxed) {
            {
                let mut pending = wake.pending.lock().unwrap();
                if !*pending {
                    pending = wake.cond.wait_timeout(pending, Duration::from_millis(50)).unwrap().0;
                }
                *pending = false;
            }
            let info = surface.info();
            let shown = info.visible && info.width > 0 && info.height > 0;
            let elem = (info.width, info.height);
            let video = (geo.w.load(Ordering::Relaxed), geo.h.load(Ordering::Relaxed));
            let want = if route == Route::Element { elem } else { picture_size(elem, video) };
            if !shown && ovl_shown {
                ovl_shown = false;
            }
            // No picture, no ring (REPORT 43.8, 44): on the start screen mpv has nothing but one black frame,
            // and a ring for it is two element-sized half-float textures plus Skathi's copies of them (and the
            // window's switch to half-float output) behind an interface that covers them. The ring is made when
            // the video's size is known and dropped when the file is gone. FPUI_IDLE_RING=1: as before.
            if let Some(layer) = layer.as_mut() {
                // The whole turn of the layer route: pace, then render into the back buffer and present it.
                // sklayer: the display as Skathi tells the embedder (Handle::display), not through the surface.
                let shown_on = match (&ui, route == Route::SkLayer) {
                    (Some(ui), true) => ui.display().unwrap_or(info.display),
                    _ => info.display,
                };
                let target = match layer.target(&dev, layer_hdr(&shown_on, crate::hdr_choice::sdr())) {
                    Ok(t) => t,
                    Err(e) => {
                        if logged_errors < 20 {
                            logged_errors += 1;
                            eprintln!("[frameplayer mpv] {e}");
                        }
                        None
                    }
                };
                let update = (api.render_update)(rctx) & UPDATE_FRAME != 0;
                let mut force = target.is_some() && wake.force.swap(false, Ordering::Relaxed);
                // The glass moved or faded: drawn with the next video frame, or now if none came for two refreshes.
                if glass_pass.is_some() && target.is_some() && crate::glass::DIRTY.load(Ordering::Relaxed) {
                    if !update && last_present.elapsed() >= Duration::from_millis(8) {
                        force = true;
                    } else if !update {
                        std::thread::sleep(Duration::from_millis(2));
                        wake.kick(false);
                    }
                }
                // A backdrop reads the video and has no frame of it that matches the screen (the glass appeared over
                // a paused picture, or over one paused or resized while the bar was hidden).
                // Not while a chain of the other kind settles: asked with the new chain's format, the backdrop would
                // drop the picture it holds, and nothing would replace it until the hand-over.
                let kind_settling = layer.kind_since.is_some() || (layer.sk.is_some() && layer.shown_hdr != layer.hdr);
                let wants_backdrop = !kind_settling && backdrop_pass.as_mut().is_some_and(|b| {
                    let bounds = sk_visual.lock().unwrap().bounds;
                    let format = if layer.hdr == Some(true) { DXGI_FORMAT_R10G10B10A2_UNORM } else { DXGI_FORMAT_B8G8R8A8_UNORM };
                    b.wants_frame(bounds.map(|b| (layer.size, b, format)))
                });
                if wants_backdrop && target.is_some() && !update && last_present.elapsed() >= Duration::from_millis(8) {
                    force = true;
                }
                if !(update || force) {
                    continue;
                }
                // A forced turn (a new size, a redraw) is not paced: the picture of the new size is late already,
                // and the wait was up to a refresh more of the old frame stretched (KNOWN-ISSUES 3).
                if skip_repeats && !force {
                    let d = info.display;
                    match (d.last_vblank, d.refresh_period) {
                        (Some(vblank), Some(period)) => {
                            let p = (period.as_nanos() as u64).max(1);
                            let phase = (0.5 - render_time.as_secs_f64() / period.as_secs_f64()).max(0.0);
                            let first = vblank + (p as f64 * phase) as u64;
                            let now = skathi::monotonic_ns();
                            let at = first + now.saturating_sub(first).div_ceil(p) * p;
                            std::thread::sleep(Duration::from_nanos(at.saturating_sub(now)));
                            last_period = period;
                        }
                        _ => std::thread::sleep(d.refresh_period.unwrap_or(last_period)),
                    }
                }
                let mut fi = FrameInfo::default();
                (api.render_get_info)(rctx, RenderParam { kind: PARAM_NEXT_FRAME_INFO, data: (&mut fi as *mut FrameInfo).cast() });
                let flags = if fi.flags == 0 { FRAME_REDRAW } else { fi.flags };
                let repeat = skip_repeats && flags & FRAME_REPEAT != 0 && flags & FRAME_REDRAW == 0 && !force;
                let has_video = video.0 > 0 && video.1 > 0;
                let Some(tex) = target.filter(|_| !repeat && has_video) else {
                    skip_frame(&api, rctx);
                    stats.skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                };
                let began = Instant::now();
                let mut fbo = D3d11Fbo { tex: tex.as_raw() };
                let mut block: c_int = 0;
                let mut params = [
                    RenderParam { kind: PARAM_D3D11_FBO, data: (&mut fbo as *mut D3d11Fbo).cast() },
                    RenderParam { kind: PARAM_BLOCK_FOR_TARGET_TIME, data: (&mut block as *mut c_int).cast() },
                    RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
                ];
                let e = {
                    let _busy = crate::render_watch::busy();
                    (api.render_render)(rctx, params.as_mut_ptr())
                };
                crate::glass::DIRTY.store(false, Ordering::Relaxed);
                if let (Some(gp), true) = (glass_pass.as_mut(), e >= 0) {
                    let place = *crate::glass::PLACE.lock().unwrap();
                    if let Some(g) = place {
                        // The glass box in the chain's pixels: through the visual's transform while the chain
                        // keeps an old size (SkVisual::fit), else relative to the video's box.
                        let (bounds, fill) = { let s = sk_visual.lock().unwrap(); (s.bounds, s.filling()) };
                        if let Some([bx, by, bw, bh]) = bounds {
                            let [sx, sy, ox, oy] = if !fill && (bw as u32, bh as u32) == layer.size {
                                [1.0, 1.0, bx as f32, by as f32]
                            } else {
                                SkVisual::fit(layer.size, [bx as f64, by as f64, bw as f64, bh as f64], fill)
                            };
                            let r = [(g.bounds[0] - ox) / sx, (g.bounds[1] - oy) / sy, g.bounds[2] / sx, g.bounds[3] / sy];
                            let white = shown_on.sdr_white_nits.unwrap_or(203.0);
                            let t0 = Instant::now();
                            if let Err(err) = gp.run(&dev, &ctx, &tex, layer.size, r, g.radius / sx, g.opacity, layer.hdr == Some(true), white) {
                                if logged_errors < 20 {
                                    logged_errors += 1;
                                    eprintln!("[frameplayer glass] {err}");
                                }
                            }
                            glass_ns += t0.elapsed().as_nanos() as u64;
                        }
                    }
                }
                // A chain of the other kind still settling (`presented_size`) is not shown, and neither is its frame
                // as the glass's picture: the backdrop keeps the last one handed over, and nothing waits for it.
                let settling = layer.kind_since.is_some() || (layer.sk.is_some() && layer.shown_hdr != layer.hdr);
                if let (Some(bp), true, false) = (backdrop_pass.as_mut(), e >= 0, settling) {
                    let bounds = sk_visual.lock().unwrap().bounds;
                    if let Some(b) = bounds {
                        let format = if layer.hdr == Some(true) { DXGI_FORMAT_R10G10B10A2_UNORM } else { DXGI_FORMAT_B8G8R8A8_UNORM };
                        let white = shown_on.sdr_white_nits.unwrap_or(203.0);
                        // What of the chain the box shows: all of it, or a laid-out picture's middle.
                        let visible = laid_out().map_or([0, 0, layer.size.0, layer.size.1], |(k, _)| laid_visible(k, layer.size, b[2].max(1) as u32, b[3].max(1) as u32));
                        bp.run(&dev, &ctx, &ctx4, &tex, layer.size, format, b, white, visible);
                    }
                }
                drop(tex);
                if e < 0 {
                    stats.render_errors.fetch_add(1, Ordering::Relaxed);
                }
                // The hold is not part of the turn the pacing plans for (it shifts the present, not the render).
                let held = Instant::now();
                if let (Some(bp), false) = (backdrop_pass.as_ref(), settling) {
                    bp.wait_presented();
                }
                let held = held.elapsed();
                match layer.chain.as_ref().unwrap().Present(0, DXGI_PRESENT(0)).ok() {
                    Ok(()) => {
                        crate::rz::start_present(layer.size.0, layer.size.1);
                        if PICTURE_RESTARTED.load(Ordering::Relaxed) {
                            PICTURE_PRESENTS.fetch_add(1, Ordering::Relaxed);
                        }
                        // FPUI_RZ_LOG (rz.rs): this present's statistics while a sizing loop runs.
                        if crate::rz::log_on() && crate::rz::SIZING.load(Ordering::Relaxed) {
                            let chain = layer.chain.as_ref().unwrap();
                            let mut st = DXGI_FRAME_STATISTICS::default();
                            let ok = chain.GetFrameStatistics(&mut st).is_ok();
                            let mode = chain.cast::<IDXGISwapChainMedia>().ok().and_then(|m| {
                                let mut s = DXGI_FRAME_STATISTICS_MEDIA::default();
                                m.GetFrameStatisticsMedia(&mut s).ok().map(|_| s.CompositionMode.0)
                            });
                            crate::rz::line(format!(
                                "{:.3} vpresent {}x{} stats {ok} pc {} prc {} src {} sync {:.3} mode {mode:?}",
                                crate::rz::ms(crate::rz::qpc()),
                                layer.size.0,
                                layer.size.1,
                                st.PresentCount,
                                st.PresentRefreshCount,
                                st.SyncRefreshCount,
                                crate::rz::ms(st.SyncQPCTime)
                            ));
                        }
                        last_present = Instant::now();
                        layer.presented_size(info.display.refresh_period.unwrap_or(last_period), began, e >= 0);
                        stats.presented.fetch_add(1, Ordering::Relaxed);
                        stats.ring_w.store(layer.size.0, Ordering::Relaxed);
                        stats.ring_h.store(layer.size.1, Ordering::Relaxed);
                    }
                    Err(e) => {
                        stats.present_errors.fetch_add(1, Ordering::Relaxed);
                        if logged_errors < 20 {
                            logged_errors += 1;
                            eprintln!("[frameplayer mpv] layer present: {e}");
                        }
                        // A chain of the other kind waits for a present to be shown: paused, nothing else asks.
                        if layer.kind_since.is_some_and(|t| t.elapsed() < KIND_RETRY_FOR) {
                            std::thread::sleep(Duration::from_millis(8));
                            kick_sk_forced();
                        }
                    }
                }
                render_time = (render_time * 7 + began.elapsed().saturating_sub(held)) / 8;
                (api.render_report_swap)(rctx);
                continue;
            }
            let has_picture = idle_ring || (video.0 > 0 && video.1 > 0);
            if !has_picture && !ring.is_empty() {
                ring.clear();
                size = (0, 0);
                surface.clear();
                if let (true, Some(o)) = (ovl_shown, &overlay_surface) {
                    o.clear();
                }
                ovl_shown = false;
                overlay = None;
                stats.ring_w.store(0, Ordering::Relaxed);
                stats.ring_h.store(0, Ordering::Relaxed);
                eprintln!("[frameplayer mpv] ring dropped: no picture");
            }
            if shown && has_picture && (ring.is_empty() || want != size) {
                // Presents in flight keep their own references to the old textures and fences, and
                // every one of them had its `wait` value signalled.
                match make_ring(&stop, &dev, ring_n, want) {
                    Ok(slots) => {
                        ring = slots;
                        size = want;
                        index = 0;
                        stats.rebuilds.fetch_add(1, Ordering::Relaxed);
                        stats.ring_w.store(size.0, Ordering::Relaxed);
                        stats.ring_h.store(size.1, Ordering::Relaxed);
                        wake.force.store(true, Ordering::Relaxed);
                        eprintln!("[frameplayer mpv] ring: {}x{} x{ring_n} (element {}x{}, video {}x{})", size.0, size.1, elem.0, elem.1, video.0, video.1);
                    }
                    Err(e) => {
                        eprintln!("[frameplayer mpv] ring {}x{}: {e}; retrying", want.0, want.1);
                        ring.clear();
                        size = (0, 0);
                        std::thread::sleep(Duration::from_millis(20));
                        wake.kick(true);
                        continue;
                    }
                }
            }
            let update = (api.render_update)(rctx) & UPDATE_FRAME != 0;
            let force = shown && wake.force.swap(false, Ordering::Relaxed);
            if !(update || force) {
                continue;
            }
            // Pacing, as Skathi's documentation has it and the prototype measured it (REPORT 14,
            // "doc"): with display-resample mpv draws once per refresh and takes its clock from
            // how long each turn takes, so each turn starts at a fixed point of the refresh, early
            // enough that the present lands near its middle. Without this nothing holds mpv back:
            // a skipped frame returns at once, and a hidden window played a 30 s clip in under 2 s.
            if skip_repeats {
                let d = info.display;
                match (d.last_vblank, d.refresh_period) {
                    (Some(vblank), Some(period)) => {
                        let p = (period.as_nanos() as u64).max(1);
                        let phase = (0.5 - render_time.as_secs_f64() / period.as_secs_f64()).max(0.0);
                        let first = vblank + (p as f64 * phase) as u64;
                        let now = skathi::monotonic_ns();
                        let target = first + now.saturating_sub(first).div_ceil(p) * p;
                        std::thread::sleep(Duration::from_nanos(target.saturating_sub(now)));
                        last_period = period;
                    }
                    _ => std::thread::sleep(d.refresh_period.unwrap_or(last_period)),
                }
            }
            // What mpv is about to draw: a new video frame, a repeat of the last one (display-sync
            // draws once per refresh) or a redraw. No frame waiting (a forced render): a redraw.
            let mut fi = FrameInfo::default();
            (api.render_get_info)(rctx, RenderParam { kind: PARAM_NEXT_FRAME_INFO, data: (&mut fi as *mut FrameInfo).cast() });
            let flags = if fi.flags == 0 { FRAME_REDRAW } else { fi.flags };
            // Nothing can show it, or a repeat is the picture already on screen: mpv is told the
            // frame was drawn (so its count of refreshes goes on), nothing is rendered or presented.
            let repeat = skip_repeats && flags & FRAME_REPEAT != 0 && flags & FRAME_REDRAW == 0 && !force;
            if !shown || ring.is_empty() || repeat {
                if !shown && last_hidden_log.elapsed() > Duration::from_secs(2) {
                    last_hidden_log = Instant::now();
                    eprintln!("[frameplayer mpv] nothing to show on: element {}x{} visible {} display known {}", info.width, info.height, info.visible, info.display.known);
                }
                skip_frame(&api, rctx);
                stats.skipped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            // The next texture, free once its last accepted present was released.
            let began = Instant::now();
            let slot = &mut ring[index];
            if slot.fence.GetCompletedValue() < slot.last_release {
                let free = slot.fence.SetEventOnCompletion(slot.last_release, slot_event).is_ok()
                    && WaitForSingleObject(slot_event, SLOT_TIMEOUT_MS) == WAIT_OBJECT_0;
                if !free {
                    eprintln!("[frameplayer mpv] texture {index} was not released within {SLOT_TIMEOUT_MS} ms; frame not rendered");
                    stats.timeouts.fetch_add(1, Ordering::Relaxed);
                    wake.force.store(true, Ordering::Relaxed);
                    continue;
                }
            }
            // The overlay is for a scaled picture: at the element's own size the text in the
            // picture is as sharp, and a second surface would only cost memory.
            let osurf = overlay_surface.as_ref().filter(|_| split && size != elem);
            if osurf.is_none() && (ovl_shown || overlay.is_some()) {
                if let (true, Some(o)) = (ovl_shown, &overlay_surface) {
                    o.clear();
                }
                ovl_shown = false;
                overlay = None;
            }
            // The overlay element: the video element's width and its bottom rows, or all of it.
            let band = match osurf.map(|o| o.info()) {
                Some(i) if i.width == elem.0 && i.height > 0 && i.height <= elem.1 => (i.width, i.height),
                _ => elem,
            };
            let band_y = elem.1 - band.1;
            if overlay.as_ref().is_some_and(|o| o.size != band || o.offset_y != band_y) {
                overlay = None;
            }
            // The page is told which of the two the text needs, until the element has followed.
            if let (Some(_), Some(ui)) = (osurf, &ui) {
                let is_full = band == elem;
                if is_full != ovl_full && ovl_told.is_none_or(|(full, at)| full != ovl_full || at.elapsed() > Duration::from_millis(250)) {
                    let _ = ui.emit_to("mpv", "overlay", &json!({ "full": ovl_full }));
                    ovl_told = Some((ovl_full, Instant::now()));
                }
            }
            let mut ov = osurf.is_some().then(|| D3d11OverlayFbo {
                struct_size: std::mem::size_of::<D3d11OverlayFbo>(),
                tex: overlay.as_ref().map_or(std::ptr::null_mut(), |o| o.target.as_raw()),
                layout_w: elem.0 as c_int,
                layout_h: elem.1 as c_int,
                offset_x: 0,
                offset_y: band_y as c_int,
                force: c_int::from(ovl_force),
                rendered: -1,
                bbox: [0; 4],
            });
            let mut fbo = D3d11Fbo { tex: slot.tex.as_raw() };
            let mut block: c_int = 0;
            let mut params = vec![
                RenderParam { kind: PARAM_D3D11_FBO, data: (&mut fbo as *mut D3d11Fbo).cast() },
                RenderParam { kind: PARAM_BLOCK_FOR_TARGET_TIME, data: (&mut block as *mut c_int).cast() },
            ];
            if let Some(ov) = ov.as_mut() {
                params.push(RenderParam { kind: PARAM_D3D11_OVERLAY_FBO, data: (ov as *mut D3d11OverlayFbo).cast() });
            }
            params.push(RenderParam { kind: PARAM_END, data: std::ptr::null_mut() });
            let e = {
                let _busy = crate::render_watch::busy();
                (api.render_render)(rctx, params.as_mut_ptr())
            };
            if e < 0 {
                stats.render_errors.fetch_add(1, Ordering::Relaxed);
                if logged_errors < 5 {
                    logged_errors += 1;
                    eprintln!("[frameplayer mpv] render: {}", api.err(e));
                }
            }
            // The overlay of this render: (wait, release) when the shared texture got new text.
            let mut ovl_present: Option<(u64, u64)> = None;
            let mut again = false;
            if let (Some(ov), Some(osurf), true) = (ov.as_ref(), osurf, e >= 0) {
                if ov.rendered != 0 && ov.rendered != -1 {
                    ovl_last_text = Instant::now();
                    // Text above the band: the element has to be the whole one. Back to the band
                    // once the text has stayed inside its rows for a second.
                    let band_top = if band_wanted() { (elem.1 - elem.1.div_ceil(3)) as c_int } else { 0 };
                    if ov.bbox[1] < band_top {
                        ovl_full = true;
                        ovl_calm = None;
                    } else if ovl_full && band_wanted() && ovl_calm.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(1) {
                        ovl_full = false;
                    }
                }
                match ov.rendered {
                    -1 => {
                        // This libmpv ignored the parameter: subtitles and OSD are in the picture.
                        eprintln!("[frameplayer mpv] this libmpv has no D3D11 overlay target (or the renderer is not gpu-next): subtitles stay in the picture");
                        split = false;
                        stats.split.store(false, Ordering::Relaxed);
                        overlay = None;
                    }
                    0 => {
                        if ovl_shown {
                            osurf.clear();
                            ovl_shown = false;
                        }
                        if band_wanted() {
                            ovl_full = false;
                        }
                        if overlay.is_some() && drop_after.is_some_and(|d| ovl_last_text.elapsed() >= d) {
                            overlay = None;
                            stats.ovl_drops.fetch_add(1, Ordering::Relaxed);
                            // Skathi's own copies of the last text stay (22 MB screen-sized): `clear()`
                            // does not free them, and neither did a 16x16 transparent frame (REPORT 42.6).
                            eprintln!("[frameplayer mpv] overlay textures freed");
                        }
                    }
                    3 => {
                        // Text and no texture: made now, drawn in a render of its own right away.
                        match make_overlay(&stop, &dev, band, band_y) {
                            Ok(o) => {
                                overlay = Some(o);
                                stats.ovl_allocs.fetch_add(1, Ordering::Relaxed);
                                stats.ovl_w.store(band.0, Ordering::Relaxed);
                                stats.ovl_h.store(band.1, Ordering::Relaxed);
                                eprintln!("[frameplayer mpv] overlay: {}x{} from row {band_y} (element {}x{})", band.0, band.1, elem.0, elem.1);
                            }
                            Err(e) => {
                                if logged_errors < 20 {
                                    logged_errors += 1;
                                    eprintln!("[frameplayer mpv] overlay {}x{}: {e}", band.0, band.1);
                                }
                                std::thread::sleep(Duration::from_millis(20));
                            }
                        }
                        ovl_force = true;
                        again = true;
                    }
                    1 => {
                        ovl_force = false;
                        if let (Some(o), Some(un)) = (overlay.as_mut(), unpremul.as_ref()) {
                            // The shared texture is free once Skathi's copy of the last text is done.
                            let free = o.slot.fence.GetCompletedValue() >= o.slot.last_release
                                || (o.slot.fence.SetEventOnCompletion(o.slot.last_release, slot_event).is_ok()
                                    && WaitForSingleObject(slot_event, SLOT_TIMEOUT_MS) == WAIT_OBJECT_0);
                            if free {
                                un.run(&ctx, &o.target_view, &o.slot_view, o.size);
                                let (wait, release) = (o.slot.next, o.slot.next + 1);
                                o.slot.next += 2;
                                if let Err(e) = ctx4.Signal(&o.slot.fence, wait) {
                                    eprintln!("[frameplayer mpv] Signal (overlay): {e}");
                                }
                                ovl_present = Some((wait, release));
                            } else {
                                stats.timeouts.fetch_add(1, Ordering::Relaxed);
                                ovl_force = true;
                                again = true;
                            }
                        }
                    }
                    _ => {
                        // Unchanged. Not on screen (a refused present, a cleared surface): draw it again.
                        stats.ovl_unchanged.fetch_add(1, Ordering::Relaxed);
                        if !ovl_shown {
                            ovl_force = true;
                            again = true;
                        }
                    }
                }
            }
            // Hand over: signal `wait` (always, even after a failure), flush, present.
            let slot = &mut ring[index];
            let (wait, release) = (slot.next, slot.next + 1);
            slot.next += 2;
            if let Err(e) = ctx4.Signal(&slot.fence, wait) {
                eprintln!("[frameplayer mpv] Signal: {e}");
            }
            ctx.Flush();
            // The text first, the picture right after it: both are of one mpv render.
            if let (Some((wait, release)), Some(o), Some(osurf)) = (ovl_present, overlay.as_mut(), osurf) {
                match osurf.present_shared_fenced(&o.slot.shared, wait, release) {
                    Ok(_) => {
                        o.slot.last_release = release;
                        ovl_shown = true;
                        stats.ovl_presented.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(e) => {
                        if matches!(e, SurfaceError::Busy) {
                            stats.ovl_busy.fetch_add(1, Ordering::Relaxed);
                        } else if logged_errors < 20 {
                            logged_errors += 1;
                            eprintln!("[frameplayer mpv] overlay present: {e}");
                        }
                        if matches!(e, SurfaceError::DeviceChanged) {
                            overlay = None;
                        }
                        ovl_force = true;
                        again = true;
                    }
                }
            }
            if again {
                wake.kick(true);
            }
            match surface.present_shared_fenced(&slot.shared, wait, release) {
                Ok(_) => {
                    slot.last_release = release;
                    index = (index + 1) % ring.len();
                    stats.presented.fetch_add(1, Ordering::Relaxed);
                }
                Err(SurfaceError::Busy) => {
                    // The frame is dropped; a still picture must get through, so ask again.
                    stats.busy.fetch_add(1, Ordering::Relaxed);
                    std::thread::sleep(Duration::from_millis(2));
                    wake.kick(true);
                }
                Err(e) => {
                    stats.present_errors.fetch_add(1, Ordering::Relaxed);
                    if logged_errors < 20 {
                        logged_errors += 1;
                        eprintln!("[frameplayer mpv] present: {e}");
                    }
                    if matches!(e, SurfaceError::DeviceChanged) {
                        // The renderer has another device: the textures have to be opened on it.
                        ring.clear();
                        size = (0, 0);
                        std::thread::sleep(Duration::from_millis(20));
                        wake.kick(true);
                    }
                }
            }
            render_time = (render_time * 7 + began.elapsed()) / 8;
            // One flip report per render, right after the present (REPORT 14: the "doc" recipe).
            (api.render_report_swap)(rctx);
        }
        if let Some(gp) = &glass_pass {
            eprintln!("[frameplayer glass] passes {}, CPU time recording them {:.1} ms", gp.runs, glass_ns as f64 / 1e6);
        }
        drop(glass_pass);
        if let Some(s) = crate::backdrop::summary() {
            eprintln!("[frameplayer backdrop] {s}");
        }
        drop(backdrop_pass);
        drop(layer);
        drop(_watch);
        drop(_watch_overlay);
        drop(overlay);
        drop(unpremul);
        ring.clear();
        (api.render_set_update_callback)(rctx, None, std::ptr::null_mut());
        (api.render_free)(rctx);
        let _ = CloseHandle(HANDLE(slot_event.0));
        eprintln!(
            "[frameplayer mpv] render thread ended: presented {} busy {} present errors {} render errors {} skipped {} slot timeouts {} ring rebuilds {}; overlay presented {} unchanged {} busy {} made {} freed {}",
            stats.presented.load(Ordering::Relaxed),
            stats.busy.load(Ordering::Relaxed),
            stats.present_errors.load(Ordering::Relaxed),
            stats.render_errors.load(Ordering::Relaxed),
            stats.skipped.load(Ordering::Relaxed),
            stats.timeouts.load(Ordering::Relaxed),
            stats.rebuilds.load(Ordering::Relaxed),
            stats.ovl_presented.load(Ordering::Relaxed),
            stats.ovl_unchanged.load(Ordering::Relaxed),
            stats.ovl_busy.load(Ordering::Relaxed),
            stats.ovl_allocs.load(Ordering::Relaxed),
            stats.ovl_drops.load(Ordering::Relaxed)
        );
    }
}

// ---- the module ----------------------------------------------------------------------------------

/// The producer's counters, read by the `producerStats` probe.
#[derive(Default)]
pub struct Stats {
    presented: AtomicU64,
    busy: AtomicU64,
    present_errors: AtomicU64,
    render_errors: AtomicU64,
    skipped: AtomicU64,
    timeouts: AtomicU64,
    rebuilds: AtomicU64,
    ring_w: AtomicU32,
    ring_h: AtomicU32,
    split: AtomicBool,
    ovl_presented: AtomicU64,
    ovl_unchanged: AtomicU64,
    ovl_busy: AtomicU64,
    ovl_allocs: AtomicU64,
    ovl_drops: AtomicU64,
    ovl_w: AtomicU32,
    ovl_h: AtomicU32,
}

struct Live {
    api: Arc<Api>,
    handle: Raw,
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    render: Option<JoinHandle<()>>,
}

pub struct Core {
    /// The full path of libmpv-2.dll.
    pub dll: String,
    pub mute: bool,
    pub route: Route,
    pub ui: OnceLock<skathi::Handle>,
    pub surface: OnceLock<SurfaceHandle>,
    pub overlay: OnceLock<SurfaceHandle>,
    /// Skathi's window (HWND), for the layer route.
    pub window: std::sync::atomic::AtomicIsize,
    /// `sklayer`: what `<sk-layer name="video">` and the render thread share.
    pub sk_visual: Arc<Mutex<SkVisual>>,
    /// `sklayer`: the main window's display as `Builder::on_display_change` last gave it.
    pub display: Arc<Mutex<Option<skathi::SurfaceDisplay>>>,
    pub stats: Arc<Stats>,
    live: Mutex<Option<Live>>,
    /// The second core, for the frame under a resting cursor (preview_host.rs).
    preview: preview_host::Host,
}

impl Core {
    pub fn new(dll: String, mute: bool, route: Route) -> Self {
        Self { dll, mute, route, ui: OnceLock::new(), surface: OnceLock::new(), overlay: OnceLock::new(), window: std::sync::atomic::AtomicIsize::new(0), sk_visual: Arc::default(), display: Arc::default(), stats: Arc::new(Stats::default()), live: Mutex::new(None), preview: preview_host::Host::default() }
    }

    fn handle(&self) -> Result<(Arc<Api>, Raw), String> {
        self.live.lock().unwrap().as_ref().map(|l| (l.api.clone(), l.handle)).ok_or_else(|| "mpv is not initialized".to_string())
    }

    /// Removes Skathi's own D3D12 device in this process, for exercising device loss. Not exported
    /// to the page; kept for a debugging build.
    #[allow(dead_code)]
    pub fn lose_device(&self) -> String {
        use windows::core::Interface;
        let Some(surface) = self.overlay.get().or(self.surface.get()) else { return "no surface".into() };
        match surface.d3d12_device() {
            Ok(d) => unsafe {
                let raw = d.as_raw();
                match ID3D12Device::from_raw_borrowed(&raw).map(|d| d.cast::<windows::Win32::Graphics::Direct3D12::ID3D12Device5>()) {
                    Some(Ok(d5)) => {
                        d5.RemoveDevice();
                        format!("RemoveDevice called; reason now {:?}", d5.GetDeviceRemovedReason())
                    }
                    Some(Err(e)) => format!("no ID3D12Device5: {e}"),
                    None => "no D3D12 device".into(),
                }
            },
            Err(e) => format!("d3d12_device: {e}"),
        }
    }

    pub fn stats(&self) -> Value {
        let s = &self.stats;
        let n = |a: &AtomicU64| a.load(Ordering::Relaxed);
        let info = self.surface.get().map(|s| s.info());
        let surface = info.map(|i| json!({ "width": i.width, "height": i.height, "visible": i.visible, "displayKnown": i.display.known, "headroom": i.content_headroom(), "hdr": i.display.hdr, "refreshHz": i.display.refresh_hz }));
        json!({
            "surface": surface,
            "presented": n(&s.presented), "busy": n(&s.busy), "presentErrors": n(&s.present_errors),
            "renderErrors": n(&s.render_errors), "skipped": n(&s.skipped), "slotTimeouts": n(&s.timeouts),
            "ringRebuilds": n(&s.rebuilds), "ringWidth": s.ring_w.load(Ordering::Relaxed), "ringHeight": s.ring_h.load(Ordering::Relaxed),
            "overlay": { "on": s.split.load(Ordering::Relaxed), "presented": n(&s.ovl_presented), "unchanged": n(&s.ovl_unchanged), "busy": n(&s.ovl_busy),
                "made": n(&s.ovl_allocs), "freed": n(&s.ovl_drops), "width": s.ovl_w.load(Ordering::Relaxed), "height": s.ovl_h.load(Ordering::Relaxed),
                "element": self.overlay.get().map(|o| o.info()).map(|i| json!({ "width": i.width, "height": i.height, "visible": i.visible })) },
            "route": format!("{:?}", self.route), "sync": if resample() { "display-resample" } else { "audio" },
        })
    }

    pub fn init(&self, options: Vec<(String, Value)>, observed: Vec<(String, String)>) -> Result<(), String> {
        let mut live = self.live.lock().unwrap();
        if live.is_some() {
            return Err("mpv is already initialized".into());
        }
        let surface = self.surface.get().cloned().ok_or("no video surface")?;
        let api = Arc::new(Api::load(&self.dll)?);
        crate::rz::start_note("mpv create");
        let handle = Raw(unsafe { (api.create)() });
        if handle.0.is_null() {
            return Err("mpv_create failed".into());
        }
        let destroy = |api: &Api| unsafe { (api.terminate_destroy)(handle.0) };

        // The interface's options, then what this host needs whatever they say: mpv draws through
        // the render API (no window of its own), into a linear-light extended sRGB surface whose
        // 1.0 is SDR white at 203 nits (the prototype's options, REPORT 4 and 36.4).
        let mut all: Vec<(String, String)> = options
            .iter()
            .filter(|(k, _)| !matches!(k.as_str(), "wid" | "vo" | "gpu-api" | "gpu-context"))
            .filter_map(|(k, v)| text(v).map(|v| (k.clone(), v)))
            .collect();
        for (k, v) in [
            ("vo", "libmpv"),
            ("target-trc", "linear"),
            ("target-prim", "bt.709"),
            ("hdr-compute-peak", "no"),
            ("target-peak", "203"),
            ("video-sync", if resample() { "display-resample" } else { "audio" }),
        ] {
            all.push((k.into(), v.into()));
        }
        // The 8-bit layer's transfer: the interface's own `target-trc` (version 1's colour setting; mpv's `auto`,
        // no adaptation, when it sets none), as version 1 draws SDR on an SDR display. A forced `srgb` re-encoded
        // the picture: on this PC's HDR desktop, composed as SDR, the shadows came out lifted (a ramp's 1/11 step
        // at 2.93 nits against Media Player's 1.94; ui-port REPORT 53). `FPUI_SDR_TRC` sets it for measuring.
        let sdr_trc = std::env::var("FPUI_SDR_TRC").ok().or_else(|| all.iter().rev().find(|(k, v)| k == "target-trc" && v != "linear").map(|(_, v)| v.clone())).unwrap_or_else(|| "auto".into());
        if self.route == Route::Layer || self.route == Route::SkLayer {
            // The layer's target is set by the control thread once the display is known (HDR10 or 8-bit sRGB);
            // until then mpv has nothing to draw into. The start is the 8-bit target, which is right on any display.
            for (k, v) in [("target-trc", sdr_trc.as_str()), ("target-prim", "bt.709"), ("target-peak", "auto")] {
                all.push((k.into(), v.into()));
            }
        }
        // mpv's own stats script is not loaded: nothing in the player can show its overlay, and loaded it
        // observes `current-window-scale`, which mpv works out at every change of the size it draws at by a
        // call into its VO thread. On macOS that call stood in the way of every property read of a resize with
        // a file playing (KNOWN-ISSUES 41); what it costs here is measured there too. Not when the options name
        // it already: a viewer's own mpv.conf comes with the interface's, and `FPUI_MPV_EXTRA` goes last.
        if !all.iter().any(|(k, _)| k == "load-stats-overlay") {
            all.push(("load-stats-overlay".into(), "no".into()));
        }
        if self.mute {
            for (k, v) in [("ao", "null"), ("mute", "yes"), ("volume", "0")] {
                all.push((k.into(), v.into()));
            }
        }
        // FPUI_MPV_EXTRA ("k=v;k=v") goes last.
        if let Ok(extra) = std::env::var("FPUI_MPV_EXTRA") {
            for kv in extra.split(';').filter(|kv| !kv.is_empty()) {
                if let Some((k, v)) = kv.split_once('=') {
                    all.push((k.into(), v.into()));
                }
            }
        }
        if std::env::var("FPUI_MPV_LOG").is_ok_and(|v| v == "1") {
            eprintln!("[frameplayer mpv] options: {all:?}");
        }
        self.preview.options(&all, &sdr_trc);
        // The viewer's HDR output choice from the options as mpv takes them (the last line wins), before
        // any thread draws (hdr_choice.rs).
        crate::hdr_choice::start(all.iter().map(|(k, v)| (k.as_str(), v.as_str())));
        for (k, v) in &all {
            let (kc, vc) = (cstr(k)?, cstr(v)?);
            let e = unsafe { (api.set_option_string)(handle.0, kc.as_ptr(), vc.as_ptr()) };
            if e < 0 {
                destroy(&api);
                return Err(format!("Error setting option '{k}' to '{v}': {}", api.err(e)));
            }
        }
        let e = unsafe { (api.initialize)(handle.0) };
        if e < 0 {
            destroy(&api);
            return Err(format!("mpv_initialize: {}", api.err(e)));
        }
        // The log file this mpv was started with, for the report (logs.rs): not re-read from mpv.conf later.
        crate::logs::mpv_log_opened(log_file_expanded(&api, handle));
        crate::rz::start_note("mpv initialized");
        for (i, (name, format)) in observed.iter().enumerate() {
            let n = cstr(name)?;
            let e = unsafe { (api.observe_property)(handle.0, i as u64 + 1, n.as_ptr(), format_code(format)) };
            if e < 0 {
                eprintln!("[frameplayer mpv] observe {name}: {}", api.err(e));
            }
        }

        let stop = Arc::new(AtomicBool::new(false));
        let state = Arc::new(RenderState { phase: AtomicU64::new(0), error: Mutex::new(String::new()) });
        let geo = Arc::new(VideoGeo::default());
        let render = {
            let (api, surface, stop, state) = (api.clone(), surface.clone(), stop.clone(), state.clone());
            let (route, geo, stats) = (self.route, geo.clone(), self.stats.clone());
            let (overlay, ui) = (self.overlay.get().cloned(), self.ui.get().cloned());
            let window = self.window.load(Ordering::Relaxed);
            let sk_visual = self.sk_visual.clone();
            std::thread::Builder::new()
                .name("mpv-render".into())
                .spawn(move || render_thread(api, handle, surface, overlay, ui, stop, state, route, geo, stats, window, sk_visual))
                .unwrap()
        };
        // vo=libmpv needs the render context before a file opens. The device comes once the window
        // has drawn (up to 15 s inside the thread).
        let began = Instant::now();
        while state.phase.load(Ordering::Acquire) == 0 && began.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(2));
        }
        if state.phase.load(Ordering::Acquire) != 1 {
            stop.store(true, Ordering::Relaxed);
            let _ = render.join();
            destroy(&api);
            let e = state.error.lock().unwrap().clone();
            return Err(if e.is_empty() { "the render context did not start".into() } else { e });
        }

        let events = {
            let (api, ui, stop) = (api.clone(), self.ui.get().cloned(), stop.clone());
            std::thread::Builder::new()
                .name("mpv-events".into())
                .spawn(move || loop {
                    let handle = handle;
                    let event = unsafe { &*(api.wait_event)(handle.0, 0.5) };
                    if event.event_id == 1 {
                        if let Some(ui) = &ui {
                            let _ = ui.emit_to("mpv", "event", &json!({ "event": "shutdown" }));
                        }
                        break;
                    }
                    if event.event_id == 0 {
                        if stop.load(Ordering::Relaxed) {
                            break;
                        }
                        continue;
                    }
                    match event.event_id {
                        6 => {
                            PICTURE_RESTARTED.store(false, Ordering::Relaxed);
                            PICTURE_PRESENTS.store(0, Ordering::Relaxed);
                        }
                        21 => PICTURE_RESTARTED.store(true, Ordering::Relaxed),
                        _ => {}
                    }
                    if crate::rz::start_log() {
                        match event.event_id {
                            6 => crate::rz::start_note("mpv start-file"),
                            8 => crate::rz::start_note("mpv file-loaded"),
                            17 => crate::rz::start_note("mpv video-reconfig"),
                            18 => crate::rz::start_note("mpv audio-reconfig"),
                            21 => {
                                crate::rz::start_note("mpv playback-restart");
                                crate::rz::start_restarted();
                            }
                            _ => {}
                        }
                    }
                    if let (Some(ui), Some(json)) = (&ui, unsafe { event_json(event) }) {
                        let _ = ui.emit_to("mpv", "event", &json);
                    }
                })
                .unwrap()
        };
        // target-peak follows the element's content headroom (1.0 = SDR white = 203 nits), the
        // display rate follows the element's display (display-resample needs it: mpv has no window
        // to ask), and the render thread needs the video's display size for the picture target.
        let control = {
            let (api, stop) = (api.clone(), stop.clone());
            let layer_route = self.route == Route::Layer || self.route == Route::SkLayer;
            // sklayer: the display comes from Builder::on_display_change, not from the surface.
            let told = (self.route == Route::SkLayer).then(|| self.display.clone());
            std::thread::Builder::new()
                .name("mpv-control".into())
                .spawn(move || {
                    let handle = handle;
                    let (mut peak_set, mut hz_set) = (203.0f64, 0.0f64);
                    let mut layer_set = (-1i64, 0i64, 0i64);
                    // V2-12 step 5: what the storyboard's HDR cells are tone-mapped with, re-read every half second.
                    let mut tone_tick = 0u32;
                    let int = |name: &str| -> i64 {
                        let n = cstr(name).unwrap();
                        let mut v: i64 = 0;
                        let e = unsafe { (api.get_property)(handle.0, n.as_ptr(), FORMAT_INT64, (&mut v as *mut i64).cast()) };
                        if e < 0 { 0 } else { v }
                    };
                    let dbl = |name: &str, or: f64| -> f64 {
                        let n = cstr(name).unwrap();
                        let mut v: f64 = 0.0;
                        let e = unsafe { (api.get_property)(handle.0, n.as_ptr(), FORMAT_DOUBLE, (&mut v as *mut f64).cast()) };
                        if e < 0 { or } else { v }
                    };
                    let flag = |name: &str, or: bool| -> bool {
                        let n = cstr(name).unwrap();
                        let mut v: c_int = 0;
                        let e = unsafe { (api.get_property)(handle.0, n.as_ptr(), FORMAT_FLAG, (&mut v as *mut c_int).cast()) };
                        if e < 0 { or } else { v != 0 }
                    };
                    let text = |name: &str| -> Option<String> {
                        let n = cstr(name).unwrap();
                        let mut p: *mut c_char = std::ptr::null_mut();
                        let e = unsafe { (api.get_property)(handle.0, n.as_ptr(), FORMAT_STRING, (&mut p as *mut *mut c_char).cast()) };
                        if e < 0 || p.is_null() {
                            return None;
                        }
                        let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
                        unsafe { (api.free)(p.cast()) };
                        Some(s)
                    };
                    // Whether mpv took the value.
                    let set = |name: &str, value: &str| -> bool {
                        let (n, v) = (cstr(name).unwrap(), cstr(value).unwrap());
                        unsafe { (api.set_property_string)(handle.0, n.as_ptr(), v.as_ptr()) >= 0 }
                    };
                    while !stop.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(50));
                        let (mut w, mut h) = (int("video-out-params/dw").max(0) as u32, int("video-out-params/dh").max(0) as u32);
                        let rot90 = (int("video-out-params/rotate") + int("video-rotate")).rem_euclid(180) == 90;
                        if rot90 {
                            std::mem::swap(&mut w, &mut h);
                        }
                        geo.w.store(w, Ordering::Relaxed);
                        geo.h.store(h, Ordering::Relaxed);
                        if layer_route {
                            let (mut sw, mut sh) = (int("video-out-params/w") as i32, int("video-out-params/h") as i32);
                            if rot90 {
                                std::mem::swap(&mut sw, &mut sh);
                            }
                            let unscaled = match text("video-unscaled").as_deref() {
                                Some("yes") => 1,
                                Some("downscale-big") => 2,
                                _ => 0,
                            };
                            let layout = PicLayout {
                                dw: w as i32,
                                dh: h as i32,
                                w: sw,
                                h: sh,
                                keepaspect: flag("keepaspect", true),
                                unscaled,
                                recenter: flag("video-recenter", false),
                                panscan: dbl("panscan", 0.0),
                                zoom: dbl("video-zoom", 0.0),
                                pan: [dbl("video-pan-x", 0.0), dbl("video-pan-y", 0.0)],
                                align: [dbl("video-align-x", 0.0), dbl("video-align-y", 0.0)],
                                scale: [dbl("video-scale-x", 1.0), dbl("video-scale-y", 1.0)],
                                margin: [dbl("video-margin-ratio-left", 0.0), dbl("video-margin-ratio-right", 0.0), dbl("video-margin-ratio-top", 0.0), dbl("video-margin-ratio-bottom", 0.0)],
                            };
                            *PIC_LAYOUT.lock().unwrap() = layout;
                        }
                        // The viewer's HDR output choice (hdr_choice.rs), stored first: from here the render thread
                        // draws into a chain of the kind it calls for, which the visual takes only once mpv's target
                        // below has been set for that kind (`TARGET_KIND`), so the old chain keeps its last frame and
                        // no frame drawn with the other target is shown.
                        let sdr = crate::hdr_choice::parse(text("target-colorspace-hint").as_deref()).unwrap_or_else(crate::hdr_choice::sdr);
                        crate::hdr_choice::store(sdr);
                        let info = surface.info();
                        // SDR output chosen: an HDR file is tone-mapped to SDR white on the other routes too.
                        let peak = if sdr { 203.0 } else { (203.0 * info.content_headroom() as f64).max(203.0) };
                        if layer_route {
                            // REPORT 45.9. HDR10 layer: PQ in BT.2020 to the display's peak, with SDR white at the
                            // desktop's SDR white level (Windows' "SDR content brightness", as Skathi reads it for the
                            // element's display), so that SDR video and the interface's white are the same light;
                            // 37.4's option. 8-bit layer: sRGB, mpv tone-maps HDR content down. Re-applied whenever
                            // the display's mode, SDR white or peak changes.
                            let d = match &told {
                                Some(t) => match *t.lock().unwrap() {
                                    Some(d) => d,
                                    None => continue,
                                },
                                None => info.display,
                            };
                            if let Some(preview::Display { hdr, white, peak: peak_nits }) = layer_display(&d, sdr) {
                                let key = if hdr { (1, white as i64, peak_nits as i64) } else { (0, 0, 0) };
                                if key != layer_set {
                                    // A switch of kind on the sklayer route: mpv's target moves only once the render
                                    // thread has begun a turn on a chain of the new kind. A turn already rendering into
                                    // the old chain would otherwise draw with the new target, and that wrong frame is the
                                    // one the visual holds while the new chain settles (measured: 4 of 22 playing switches,
                                    // ~230 ms of a near-black, red or washed-out picture). A redraw is asked for (paused);
                                    // after 150 ms the target moves anyway.
                                    if told.is_some() && layer_set.0 >= 0 && (layer_set.0 == 1) != hdr {
                                        let want = if hdr { 2 } else { 1 };
                                        let t0 = Instant::now();
                                        kick_sk_forced();
                                        while RENDER_KIND.load(Ordering::Acquire) != want && t0.elapsed() < Duration::from_millis(150) {
                                            std::thread::sleep(Duration::from_millis(2));
                                        }
                                        eprintln!("[frameplayer mpv] layer target: the render thread on the new chain after {} ms{}", t0.elapsed().as_millis(), if RENDER_KIND.load(Ordering::Acquire) == want { "" } else { " (not confirmed)" });
                                    }
                                    let (peak_text, white_text) = (format!("{peak_nits:.0}"), format!("{white:.0}"));
                                    let target: [(&str, &str); 4] = if hdr {
                                        [("target-trc", "pq"), ("target-prim", "bt.2020"), ("target-peak", peak_text.as_str()), ("hdr-reference-white", white_text.as_str())]
                                    } else {
                                        [("target-trc", sdr_trc.as_str()), ("target-prim", "bt.709"), ("target-peak", "auto"), ("hdr-reference-white", "auto")]
                                    };
                                    // Every value written, or the target is not counted as set: the next tick tries again,
                                    // and a chain of the other kind waits (`TARGET_KIND`) rather than taking a half target.
                                    // Emptied before the first write, so that a hand-over judged on the old stamp sees the
                                    // target move (`presented_size` reads it again just before the visual takes the chain).
                                    *TARGET_KIND.lock().unwrap() = (None, None);
                                    let refused: Vec<&str> = target.iter().filter(|(k, v)| !set(k, v)).map(|(k, _)| *k).collect();
                                    if !refused.is_empty() {
                                        eprintln!("[frameplayer mpv] layer target: mpv refused {refused:?}; tried again");
                                        continue;
                                    }
                                    eprintln!(
                                        "[frameplayer mpv] layer target: {} (display hdr {}, SDR white {:?} nits, peak {:?} nits, output choice {}{})",
                                        if hdr { format!("HDR10, SDR white {white:.0}, peak {peak_nits:.0}") } else { format!("8-bit sRGB, target-trc {sdr_trc}") },
                                        d.hdr, d.sdr_white_nits, d.peak_nits, if sdr { "SDR" } else { "Auto" },
                                        if told.is_some() { "; display from on_display_change" } else { "" }
                                    );
                                    layer_set = key;
                                    *TARGET_KIND.lock().unwrap() = (Some(hdr), Some(Instant::now()));
                                    tone_tick = 0;
                                }
                                // The cells' tone map follows mpv's for the playing file (tonemap.rs): its metadata,
                                // the target and the options, as mpv has them now; a change makes a new table.
                                if tone_tick.is_multiple_of(10) {
                                    let params = if hdr { tonemap::read_params(&text, &|k, or| dbl(k, or), &|k| flag(k, false), peak_nits) } else { None };
                                    tonemap::set_params(text("path").unwrap_or_default(), params);
                                }
                                tone_tick = tone_tick.wrapping_add(1);
                            }
                        }
                        if !layer_route && (peak - peak_set).abs() > 0.005 * peak_set {
                            // An integer option: "203.0" is refused.
                            set("target-peak", &format!("{peak:.0}"));
                            peak_set = peak;
                        }
                        if let (true, Some(hz)) = (resample(), info.display.refresh_hz) {
                            let hz = hz as f64;
                            if (hz - hz_set).abs() > 0.0005 {
                                set("display-fps-override", &format!("{hz:.3}"));
                                hz_set = hz;
                            }
                        }
                    }
                })
                .unwrap()
        };
        // Up for good (nothing below fails): the keeper may read playback's counters until `destroy`.
        self.preview.start(api.clone(), handle);
        // Says when one render call runs long (a shader compiling): render_watch.rs.
        let mut threads = vec![events, control];
        threads.extend(crate::render_watch::spawn(self.ui.get().cloned(), stop.clone()));
        *live = Some(Live { api, handle, stop, threads, render: Some(render) });
        Ok(())
    }

    /// Whether the storyboard's cells go to the preview layer as PQ pictures (ROADMAP-v2 V2-12, step 5):
    /// the layer can be shown and draws for an HDR display, so the exact frame on it is HDR10 too, and a
    /// cell of an HDR file written the same way hands over to it in the same light. Otherwise the page's
    /// SDR JPEGs.
    pub fn storyboard_hdr(&self) -> bool {
        self.route == Route::SkLayer && preview_layer::ready() && self.display.lock().unwrap().as_ref().and_then(|d| layer_display(d, crate::hdr_choice::sdr())).is_some_and(|d| d.hdr)
    }

    /// The frame a click at `pos` of `path` would land on, drawn by the preview core onto the layer
    /// under `<sk-layer name="preview">`: the frame's time once it is there. An error is the page's
    /// word to ask `thumbs.rs` instead. The `sklayer` route only: the layer is a visual under the page.
    pub fn preview_frame(&self, path: &str, source: &str, pos: f64, width: u32, always: bool, limit_ms: f64) -> Result<f64, String> {
        if self.route != Route::SkLayer {
            return Err("the preview core is shown on the sklayer route only".into());
        }
        let (api, _) = self.handle()?;
        let shown_on = (*self.display.lock().unwrap()).ok_or("the window's display is not known yet")?;
        let display = layer_display(&shown_on, crate::hdr_choice::sdr()).ok_or("the window's display is not known yet")?;
        let adapter = (*SKATHI_ADAPTER.lock().unwrap()).ok_or("playback has no device yet")?;
        self.preview.frame(api, path, source, pos, width, display, adapter, always, limit_ms)
    }

    pub fn command(&self, name: &str, args: &[Value]) -> Result<(), String> {
        let (api, handle) = self.handle()?;
        // Another file: the preview core's decoder session is free before playback asks for one.
        if matches!(name, "loadfile" | "loadlist" | "stop" | "playlist-next" | "playlist-prev" | "playlist-play-index") {
            self.preview.close();
        }
        // FPUI_MUTE: a toggle or a step of the volume must not undo it (the interface toggles
        // with `cycle`, never by writing the property).
        if self.mute && matches!(name, "cycle" | "cycle-values" | "add" | "multiply" | "set") {
            if let Some(Value::String(p)) = args.first() {
                if matches!(p.as_str(), "mute" | "volume" | "ao-mute" | "ao-volume" | "ao") {
                    return Ok(());
                }
            }
        }
        let mut owned = vec![cstr(name)?];
        for a in args {
            if let Some(t) = text(a) {
                owned.push(cstr(&t)?);
            }
        }
        let mut ptrs: Vec<*const c_char> = owned.iter().map(|a| a.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        let e = unsafe { (api.command)(handle.0, ptrs.as_ptr()) };
        if e < 0 {
            return Err(format!("mpv command '{name}' failed: {}", api.err(e)));
        }
        Ok(())
    }

    pub fn set_property(&self, name: &str, value: &Value) -> Result<(), String> {
        let (api, handle) = self.handle()?;
        let mut v = text(value).unwrap_or_default();
        // Muted whatever the interface asks for (FPUI_MUTE=1): the options alone would not hold,
        // the interface sets both from its saved preferences after a file loads.
        if self.mute && matches!(name, "mute" | "volume" | "ao") {
            v = match name {
                "mute" => "yes",
                "volume" => "0",
                _ => "null",
            }
            .into();
        }
        let (n, vc) = (cstr(name)?, cstr(&v)?);
        let e = unsafe { (api.set_property_string)(handle.0, n.as_ptr(), vc.as_ptr()) };
        if e < 0 {
            return Err(format!("Failed to set property '{name}' to '{v}': {}", api.err(e)));
        }
        self.preview.changed(name, &v);
        Ok(())
    }

    pub fn get_property(&self, name: &str, format: &str) -> Result<Value, String> {
        let (api, handle) = self.handle()?;
        let n = cstr(name)?;
        let code = format_code(format);
        unsafe {
            let mut buf = [0u64; 1];
            let data = buf.as_mut_ptr().cast::<c_void>();
            let e = (api.get_property)(handle.0, n.as_ptr(), code, data);
            if e < 0 {
                return Err(format!("Failed to get property '{name}': {}", api.err(e)));
            }
            let value = read_value(code, data);
            if code == FORMAT_STRING {
                let p = *(data as *const *mut c_char);
                if !p.is_null() {
                    (api.free)(p.cast());
                }
            }
            Ok(value)
        }
    }

    pub fn destroy(&self) {
        self.preview.detach();
        let Some(mut live) = self.live.lock().unwrap().take() else { return };
        live.stop.store(true, Ordering::Relaxed);
        // The render context goes before the handle it was made from.
        if let Some(r) = live.render.take() {
            let _ = r.join();
        }
        unsafe { (live.api.wakeup)(live.handle.0) };
        for t in live.threads.drain(..) {
            let _ = t.join();
        }
        unsafe { (live.api.terminate_destroy)(live.handle.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(dw: i32, dh: i32) -> PicLayout {
        PicLayout { dw, dh, w: dw, h: dh, keepaspect: true, unscaled: 0, recenter: false, panscan: 0.0, zoom: 0.0, pan: [0.0; 2], align: [0.0; 2], scale: [1.0; 2], margin: [0.0; 4] }
    }

    /// A laid-out picture (the onboarding sun: a disc of radius 0.42 of `min(h, 0.75 w)` about a centre 0.166 of
    /// it left of the middle and 0.03 under it) as a chain of one size shows it in a box of another: the disc's
    /// centre and radius on screen against what a chain of the box's own size would draw.
    fn disc(chain: (u32, u32), b: [f64; 4]) -> ([f64; 3], [f64; 3]) {
        let k = 0.75;
        let at = |w: f64, h: f64| { let u = laid_unit(k, w, h); [w / 2.0 - 0.166 * u, h / 2.0 + 0.03 * u, 0.42 * u] };
        let [s, _, ox, oy] = laid_fit(k, chain, b);
        let c = at(chain.0 as f64, chain.1 as f64);
        let want = at(b[2], b[3]);
        ([ox as f64 + s as f64 * c[0], oy as f64 + s as f64 * c[1], s as f64 * c[2]], [b[0] + want[0], b[1] + want[1], want[2]])
    }

    #[test]
    fn a_laid_out_picture_is_one_picture_at_any_size_of_the_box() {
        // The window onboarding opens, the screen, a tall drag, a wide one; each chain as `laid_chain` makes it.
        for (from, to) in [((1650, 1050), (3840, 2160)), ((3840, 2160), (1650, 1050)), ((1650, 1050), (1650, 1200)), ((1650, 1050), (1860, 1050)), ((1100, 700), (2560, 1440))] {
            let chain = laid_chain(0.75, 16.0 / 9.0, from.0, from.1, false);
            let (got, want) = disc(chain, [7.0, 3.0, to.0 as f64, to.1 as f64]);
            for i in 0..3 {
                assert!((got[i] - want[i]).abs() < 0.01, "{from:?} -> {to:?}: {got:?} against {want:?}");
            }
            assert!(laid_covers(0.75, chain, to.0, to.1), "{chain:?} does not cover {to:?}");
        }
    }

    #[test]
    fn a_laid_out_chain_is_the_box_at_rest_and_wider() {
        // The screen's shape at the box's height, the box's width's parity: its window on the chain is whole pixels.
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 1650, 1050, false), (1868, 1050));
        assert_eq!(laid_visible(0.75, (1868, 1050), 1650, 1050), [109, 0, 1650, 1050]);
        assert_eq!(laid_fit(0.75, (1868, 1050), [0.0, 0.0, 1650.0, 1050.0]), [1.0, 1.0, -109.0, 0.0]);
        // Already the screen's shape, or wider: the box itself.
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 3840, 2160, false), (3840, 2160));
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 2400, 1000, false), (2400, 1000));
        // In a sizing loop: a quarter wider than the box when that is more than the screen's shape.
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 1650, 1050, true), (2064, 1050));
        // Narrower than its measure by height allows: the box's own, a quarter taller in a sizing loop.
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 900, 1300, false), (900, 1300));
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 900, 1300, true), (900, 1626));
        assert_eq!(laid_chain(0.75, 16.0 / 9.0, 901, 1051, true), (901, 1315));
        assert!(!laid_covers(0.75, (1868, 1050), 2000, 1050));
        assert!(laid_covers(0.75, (2064, 1050), 2000, 1050));
    }

    #[test]
    fn a_span_holds_the_picture_of_both_ends_of_a_fullscreen_change() {
        let k = 0.75;
        // Ordinary windows need none: wide to wide, and a narrow box to a narrow screen.
        assert_eq!(span_for(k, (1650.0, 1050.0), (3840.0, 2160.0)), None);
        assert_eq!(span_for(k, (720.0, 1350.0), (1080.0, 1920.0)), None);
        assert_eq!(span_for(k, (1440.0, 1080.0), (3840.0, 2160.0)), None);
        // 480x900 CSS px at 150 % to a 4K screen, and back.
        for (a, b) in [((720.0, 1350.0), (3840.0, 2160.0)), ((3840.0, 2160.0), (720.0, 1350.0)), ((1200.0, 1050.0), (3840.0, 2160.0))] {
            let ((cw, ch), unit, f) = span_for(k, a, b).unwrap();
            // As wide and as tall, in measures, as either box asks.
            for (w, h) in [a, b] {
                let u = laid_unit(k, w, h);
                assert!(cw as f64 / unit >= w / u && ch as f64 / unit >= h / u, "{a:?} {b:?}: {cw}x{ch} at {unit} for {w}x{h}");
            }
            // The shader, given its lengths times f, draws for that measure: its own measure times f.
            assert!((laid_unit(k, cw as f64, ch as f64) * f - unit).abs() < 1e-6);
            assert!(f > 0.2 && f < 1.0 && (cw as u64 * ch as u64) < 12_500_000, "{cw}x{ch} f {f}");
        }
        assert_eq!(span_opts("sun_x=-0.166,sun_y=-0.03,sun_r=0.42,sun_glow=1.4,sun_fps=60", 0.75), "sun_x=-0.124500,sun_y=-0.022500,sun_r=0.315000,sun_glow=1.4,sun_fps=60");
        assert_eq!(span_opts("sun_fps=30", 0.5), "sun_fps=30,sun_r=0.185000");
    }

    #[test]
    fn a_laid_out_picture_never_leaves_its_box_uncovered() {
        // A side dragged in from the window onboarding opens: the chain of the start, kept through the drag.
        let chain = laid_chain(0.75, 16.0 / 9.0, 1650, 1050, true);
        for w in (400..=1650).step_by(50) {
            let [s, _, ox, oy] = laid_fit(0.75, chain, [0.0, 0.0, w as f64, 1050.0]);
            let (s, ox, oy) = (s as f64, ox as f64, oy as f64);
            assert!(ox <= 0.01 && oy <= 0.01 && ox + s * chain.0 as f64 >= w as f64 - 0.01 && oy + s * chain.1 as f64 >= 1049.99, "{w}: {s} at {ox},{oy}");
            // At the scale of the two measures while the chain covers at it, and only then; larger otherwise.
            let exact = (1050.0f64).min(0.75 * w as f64) / 1050.0;
            assert_eq!(laid_covers(0.75, chain, w, 1050), w >= 1400, "{w}");
            assert!(if w >= 1400 { (s - exact).abs() < 1e-6 } else { s > exact }, "{w}: {s} against {exact}");
            // What the glass is given is what the box shows.
            let [vx, vy, vw, vh] = laid_visible(0.75, chain, w, 1050);
            assert!(vx + vw <= chain.0 && vy + vh <= chain.1 && ((vw as f64 * s) - w as f64).abs() <= s.max(1.0) && ((vh as f64 * s) - 1050.0).abs() <= s.max(1.0), "{w}: {vw}x{vh}");
        }
        // The narrow box's chain of a sizing loop: the same picture at the measures' scale for a side dragged in by
        // a fifth, the bottom dragged out by a quarter, and back out to where the measure becomes the height.
        let chain = laid_chain(0.75, 16.0 / 9.0, 1200, 1050, true);
        assert_eq!(chain, (1200, 1314));
        for to in [(1200, 1050), (960, 1050), (1200, 1310), (1000, 900), (1400, 1050)] {
            assert!(laid_covers(0.75, chain, to.0, to.1), "{chain:?} does not cover {to:?}");
            let (got, want) = disc(chain, [7.0, 3.0, to.0 as f64, to.1 as f64]);
            for i in 0..3 {
                assert!((got[i] - want[i]).abs() < 0.01, "{to:?}: {got:?} against {want:?}");
            }
        }
        // Outrun, or wider than the measure by width serves: not covered at that scale, so remade at once.
        assert!(!laid_covers(0.75, chain, 900, 1050));
        assert!(!laid_covers(0.75, chain, 1500, 1050));
        // A box of no size: shown as it is.
        assert_eq!(laid_fit(0.75, (0, 0), [5.0, 6.0, 100.0, 100.0]), [1.0, 1.0, 5.0, 6.0]);
    }

    /// Where `fit` puts the chain's picture in the window: x0, y0, x1, y1.
    fn shown(l: &PicLayout, chain: (u32, u32), b: [f64; 4], fill: bool) -> [f64; 4] {
        let [sx, sy, ox, oy] = SkVisual::fit_in(l, chain, b, fill);
        let p = l.rect(chain.0 as i32, chain.1 as i32).unwrap();
        [ox as f64 + sx as f64 * p[0], oy as f64 + sy as f64 * p[1], ox as f64 + sx as f64 * p[2], oy as f64 + sy as f64 * p[3]]
    }

    #[test]
    fn a_sizing_loop_fills_a_box_that_holds_the_shape() {
        let l = layout(1920, 1080);
        // mpv's own rect in 1268x713 is a pixel short of the width.
        assert_eq!(l.rect(1268, 713), Some([0.0, 0.0, 1267.0, 713.0]));
        let exact = shown(&l, (1280, 720), [0.0, 0.0, 1268.0, 713.0], false);
        assert!((exact[2] - 1267.0).abs() < 0.01, "{exact:?}");
        let filled = shown(&l, (1280, 720), [0.0, 0.0, 1268.0, 713.0], true);
        assert!((filled[2] - 1268.0).abs() < 0.01 && (filled[3] - 713.0).abs() < 0.01, "{filled:?}");
        // Every size a held 16:9 window passes through, from a chain of any of them: the picture is the box, so
        // its far edge moves with the window's and never against it.
        for chain in [(1280u32, 720u32), (1268, 713), (1601, 901)] {
            for w in 400..=2400 {
                let h = (w as f64 * 9.0 / 16.0).round();
                let r = shown(&l, chain, [3.0, 5.0, w as f64, h], true);
                assert!((r[0] - 3.0).abs() < 0.01 && (r[1] - 5.0).abs() < 0.01 && (r[2] - 3.0 - w as f64).abs() < 0.01 && (r[3] - 5.0 - h).abs() < 0.01, "{chain:?} {w}x{h}: {r:?}");
            }
        }
    }

    #[test]
    fn a_box_of_another_shape_keeps_its_bars() {
        let l = layout(1920, 1080);
        // 4:3 box: the bars are mpv's, with or without `fill`.
        let (a, b) = (shown(&l, (1280, 720), [0.0, 0.0, 1200.0, 900.0], false), shown(&l, (1280, 720), [0.0, 0.0, 1200.0, 900.0], true));
        assert_eq!(a, b);
        assert!((a[1] - 112.0).abs() < 1.0 && (a[3] - 787.0).abs() < 1.0, "{a:?}");
        // Outside a sizing loop a chain of the box's size is shown as it is.
        assert_eq!(SkVisual::fit_in(&l, (1268, 713), [0.0, 0.0, 1268.0, 713.0], false), [1.0, 1.0, 0.0, 0.0]);
    }
}
