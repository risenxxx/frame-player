//! The video as what the control bar's glass sees (Skathi 0.9 layer pictures, #129 #132).
//!
//! `FPUI_GLASS=slang` (the default): the control bar is drawn by a `[SkBackdrop]` effect over the `sklayer` route.
//! The video layer (`<sk-layer name="video">`, `SkVideoLayer`) names a picture surface (`Layer::picture`,
//! [`picture`]); a backdrop over the layer reads the page over that picture. While a backdrop reads it
//! (`info().visible`), the render thread copies each frame mpv drew into the chain's back buffer, before the chain is
//! presented, into a small ring of shared textures, each with a shared fence, and presents it with
//! `present_shared_fenced`: Skathi copies it on its own queue after a GPU wait on the fence and signals the release
//! value, after which the texture may be written again. Skathi keeps that copy, so the picture stays the last one
//! handed over while nothing reads it.
//!
//! An 8-bit chain is copied as it is. An HDR10 chain (R10G10B10A2, PQ BT.2020) is mapped into an 8-bit sRGB texture
//! by one pass: a surface takes 8-bit sRGB or half floats, and half floats are clipped at 1.0 in Skathi's 8-bit
//! window; the pass keeps the earlier curve (mpv's SDR white at the desktop's SDR white, a shoulder from 0.8).
//!
//! While nothing reads the picture the ring is dropped and playing frames are not copied, but a render at another
//! placement (a fullscreen change, a resize) or a paused redraw is still handed over, so the picture follows the layer
//! for the next show.
//!
//! Same refresh (`FPUI_GLASS_SYNC`, `sync_mode`): while the picture is read, the chain's `Present` waits for one DWM
//! composition (`DwmFlush`), so the picture lands on the refresh the page frame compositing its copy lands on, and then
//! (`dwm-take`) until the page has taken the copy, at most `TAKE_MS`: a page frame named it (`LayerFrame::picture`,
//! d438b7d5, #139) or, heard earlier, `stats().shown` rose since the hand-over (see `TAKEN`).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use skathi::{FrameEvent, SurfaceError, SurfaceEvent, SurfaceHandle};
use windows::core::{Interface, PCSTR};
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;

use crate::mpv::Slot;

/// The picture surface's name: not `video`, which the split route's `<sk-surface>` shows.
pub const PICTURE: &str = "fpui-video-picture";

pub fn enabled() -> bool {
    crate::glass::mode().starts_with("slang")
}

/// `FPUI_GLASS_SYNC`: `dwm` the chain's `Present` after one DWM composition (`DwmFlush`), which is the refresh the
/// page with the copy lands on (measured 119-120/120 and 299/300 video frames in the same 240 Hz refresh, beta.12).
/// `0`: free, the glass a refresh late most of the time.
///
/// `dwm-take` (unset: the default since beta.13): `dwm`, and then, if the page has not yet taken the copy into a
/// frame, also until it has (at most `TAKE_MS`). `dwm` is in step only because the page's frame for the copy starts on
/// the tick the `DwmFlush` returns on. While the UI thread is busy (dragging the seekbar) that frame starts a tick or
/// more later, the video lands first and the glass shows the frame before it; waiting for the take keeps the two
/// together then. (`page`, the present-with-page hold of the local patch, is gone with it: on Windows it was in step
/// only about half the time.)
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Sync {
    Free,
    Dwm,
    DwmTake,
}

pub fn sync_mode() -> Sync {
    static M: OnceLock<Sync> = OnceLock::new();
    *M.get_or_init(|| match std::env::var("FPUI_GLASS_SYNC").as_deref() {
        Ok("0") => Sync::Free,
        Ok("dwm") => Sync::Dwm,
        _ => Sync::DwmTake,
    })
}

/// The longest the video waits for the page to take its copy, after the `DwmFlush`. A UI thread stalled longer
/// costs the sync, not the video.
const TAKE_MS: u64 = 40;

/// The newest copy handed over: its sequence, the picture's frame id `present_shared_fenced` returned for it, and
/// `stats().shown` right before that present.
static LAST: Mutex<(u64, u64, u64)> = Mutex::new((0, 0, 0));

/// The newest picture frame id a submitted page frame composited from the video layer (`LayerFrame::picture`). Ids
/// rise by one a present, so the page has taken copy `id` (or a newer one) once this is at least `id`.
///
/// It is heard late, though: `frame_submitted` runs after the window's `draw`, which on Windows includes the
/// window's own `Present`; while the page animates (the bar fading in or out) that returns 4-6.5 ms after the tile
/// write, past the refresh the copy was taken for. Waiting for it alone held the video's present a refresh or two
/// (2160p60, two runs: 16 of 24 shows and 14 of 22 hides with a video frame held > 1.6 periods, beta.19 5 and 4)
/// and bought no glass accuracy. So a hold also ends on `shown` rising since the hand-over, which Skathi counts at
/// the tile write, before `draw`; that can count a take of the frame before (beta.19: 1 glass change of 357 a refresh
/// early once, 0 of 1432 on 2026-11-26), which `take_previous` counts once the page frame names its picture.
static TAKEN: AtomicU64 = AtomicU64::new(0);

/// The copy's frame id a hold ended on `shown` for, until the next page frame names what it took (0: none pending).
static SHOWN_RELEASE: AtomicU64 = AtomicU64::new(0);

/// The render thread's wake for the take wait: `frame_submitted` and the picture's change events.
static WAKE: (Mutex<()>, Condvar) = (Mutex::new(()), Condvar::new());

/// The newest sequence handed over when the page stopped reading the picture (`visible` turned false: the bar faded
/// out, or the effect is off). A copy at or under it will not be taken by the page any more, so nothing waits for that.
static SKIPPED_AT: AtomicU64 = AtomicU64::new(0);

/// The newest sequence handed over when a page frame went out without compositing the picture (`picture: None`: no
/// backdrop drew the layer in it, the freeze after a hide; also a present that did not return `S_OK`). It comes with
/// that frame's submit, a tick before `visible` turns false (#139's gap 3), so a hold waiting for the take ends there.
static UNPICTURED_AT: AtomicU64 = AtomicU64::new(0);

/// `FPUI_OSC_LOG`'s window (`osc_log_presents`): until this time (monotonic ns) each picture frame's fate is logged.
static LOG_FRAMES_UNTIL: AtomicU64 = AtomicU64::new(0);

fn log_on() -> bool {
    static L: OnceLock<bool> = OnceLock::new();
    *L.get_or_init(|| std::env::var("FPUI_GLASS_LOG").is_ok())
}

struct Watches {
    _change: skathi::SurfaceWatch,
    _frames: Option<skathi::FrameWatch>,
}

/// The video layer's picture surface, when this run draws the bar with a Slang backdrop effect.
pub fn picture() -> Option<&'static SurfaceHandle> {
    static PIC: OnceLock<(SurfaceHandle, Watches)> = OnceLock::new();
    enabled().then(|| {
        &PIC.get_or_init(|| {
            let pic = skathi::surface(PICTURE);
            // The page stopped reading the picture: a copy waiting for the page will not be taken (the freeze after
            // a hide, glass4-mac 690280c / 9a5592a). Comes on the UI thread at the tick after the frame without it.
            let change = pic.on_change(|s, e| {
                if let SurfaceEvent::Changed(info) = e {
                    if !info.visible {
                        let at = LAST.lock().unwrap().0;
                        SKIPPED_AT.fetch_max(at, Ordering::AcqRel);
                    }
                    if log_on() {
                        eprintln!("[frameplayer backdrop] t={:.1} picture {} (shown {})", ms(), if info.visible { "read" } else { "unread" }, s.stats().shown);
                    }
                    notify();
                }
            });
            // `FPUI_GLASS_LOG` / the OSC log's windows: each picture frame's fate, on the page's refresh clock.
            let frames = (log_on() || crate::glass::osc_log_on()).then(|| {
                pic.on_frame(|e| {
                    if !log_on() && skathi::monotonic_ns() > LOG_FRAMES_UNTIL.load(Ordering::Relaxed) {
                        return;
                    }
                    match e {
                        FrameEvent::Presented { frame, shown_at, .. } => eprintln!("[fp-picture] t={:.1} presented {frame} shown_at {:.1}", ms(), shown_at as f64 / 1e6),
                        FrameEvent::Dropped { frame, reason } => eprintln!("[fp-picture] t={:.1} dropped {frame} {reason:?}", ms()),
                    }
                })
            });
            (pic, Watches { _change: change, _frames: frames })
        })
        .0
    })
}

/// For the OSC log: picture frames are logged for the next `ms`.
pub fn log_frames_for(ms: f64) {
    LOG_FRAMES_UNTIL.store(skathi::monotonic_ns() + (ms.max(0.0) * 1e6) as u64, Ordering::Relaxed);
}

fn notify() {
    let _g = WAKE.0.lock().unwrap();
    WAKE.1.notify_all();
}

/// `Layer::frame_submitted` of the video layer: a page frame went out, with the id of the picture frame it composited
/// from the layer (or none); the take wait looks again.
pub fn page_frame(frame: skathi::LayerFrame) {
    // The page frame whose tile write ended a hold on `shown` is the first submitted after it: did it take the copy
    // the video went out with, or the one before?
    let early = SHOWN_RELEASE.swap(0, Ordering::AcqRel);
    match frame.picture {
        Some(id) => {
            TAKEN.fetch_max(id, Ordering::AcqRel);
            if early != 0 && id < early {
                stats().take_previous.fetch_add(1, Ordering::Relaxed);
            }
        }
        None => {
            let at = LAST.lock().unwrap().0;
            UNPICTURED_AT.fetch_max(at, Ordering::AcqRel);
        }
    }
    if log_on() {
        eprintln!("[frameplayer glass-sync] t={:.1} page frame {} picture {:?}", ms(), frame.sequence, frame.picture);
    }
    notify();
}

/// Counters for the log and the report.
#[derive(Default)]
pub struct Stats {
    pub copies: AtomicU64,
    pub copy_ns: AtomicU64,
    pub skipped_busy: AtomicU64,
    pub present_errors: AtomicU64,
    pub waits: AtomicU64,
    pub wait_ns: AtomicU64,
    pub ring_bytes: AtomicU64,
    /// `dwm-take`: presents the page had not taken the copy for when the `DwmFlush` returned, the time waited for
    /// it, and the waits that ran out.
    pub late_takes: AtomicU64,
    pub take_ns: AtomicU64,
    pub take_timeouts: AtomicU64,
    /// Take waits the page's stop reading the picture ended (`SKIPPED_AT`).
    pub take_skipped: AtomicU64,
    /// Take waits a page frame without the picture ended (`UNPICTURED_AT`) before `visible` turned false.
    pub take_unpictured: AtomicU64,
    /// Take waits `shown` rising ended before the exact take was heard, and of those, the ones whose page frame
    /// then named the picture before ours (the glass a frame behind the video for one refresh).
    pub take_by_shown: AtomicU64,
    pub take_previous: AtomicU64,
    /// Waits for Skathi's copy before a ring texture could be written again.
    pub busy_waits: AtomicU64,
    /// Presents not held because the page does not read the picture.
    pub unheld: AtomicU64,
    /// Copies handed over while nothing read the picture (a move, a paused redraw).
    pub unread_copies: AtomicU64,
}

pub static STATS: OnceLock<Stats> = OnceLock::new();
fn stats() -> &'static Stats {
    STATS.get_or_init(Stats::default)
}

/// Whether a frame of the picture was ever handed over (a paused picture needs one turn). Skathi keeps the last one
/// through hidden time, so this is false only before the first copy (or after `wants_frame` cleared one placed for
/// another layer box).
pub static HAVE: AtomicBool = AtomicBool::new(false);

/// Where the layer's picture lies: the chain's size, the element's box (device px) and the chain's format. The
/// picture is the whole chain, which Skathi fits into the box (`object-fit: fill`), so it is right only while all
/// three are the same.
pub type Place = ((u32, u32), [i32; 4], DXGI_FORMAT);

/// A render presented longer than this after the one before is a redraw of a paused picture (a seek, the OSD, a
/// resize, the end of a transition), not a frame of playback.
const PAUSED_GAP: Duration = Duration::from_millis(100);

/// While nothing reads the picture, a frame of playback is still handed over this often. The bar's first frames
/// after a show are drawn over the picture Skathi holds, until a copy made for the show lands (28 ms, measured): a
/// picture last handed over when the file opened is a film's black opening, seconds old, under glass that is
/// already a tenth there (measured with a clip that opens black: the bar darker than the bare picture for 19 and
/// 27 ms at the first show after a start, never at the second, whose picture is the one the last show left).
/// `FPUI_GLASS_KEEP=<ms>` sets it; `0`: as before, nothing while unread but a moved or a paused render.
fn unread_keep() -> Option<Duration> {
    static K: OnceLock<Option<Duration>> = OnceLock::new();
    *K.get_or_init(|| match std::env::var("FPUI_GLASS_KEEP").ok().and_then(|v| v.parse::<u64>().ok()) {
        Some(0) => None,
        Some(ms) => Some(Duration::from_millis(ms)),
        None => Some(Duration::from_millis(250)),
    })
}

/// Ring textures: Skathi's copy of one runs on its queue right after our fence, so two are enough.
const RING: usize = 2;

/// `FPUI_GLASS_STRIP`: how much of the picture the glass is given, in CSS px from the bottom of the layer's box (320:
/// the bar, 16 px under it and up to ~130 px tall, plus its reach, 40 px, and the local-darkening radius, 24 px, with
/// room to spare). 0: the whole picture. A full 2160p picture cost +140 MB private and +0.05 ms of GPU a 240 Hz
/// refresh in fullscreen against beta.18's read region (measured).
fn strip_css() -> u32 {
    static S: OnceLock<u32> = OnceLock::new();
    *S.get_or_init(|| std::env::var("FPUI_GLASS_STRIP").ok().and_then(|v| v.parse().ok()).unwrap_or(320))
}

/// The layer's scale factor (device px per CSS px), from its last placement.
static SCALE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0x3f80_0000);

pub fn note_scale(scale: f32) {
    if scale > 0.0 {
        SCALE.store(scale.to_bits(), Ordering::Relaxed);
    }
}

fn scale() -> f32 {
    f32::from_bits(SCALE.load(Ordering::Relaxed))
}

/// How long an unread ring is kept after its last hand-over.
const RING_KEEP: Duration = Duration::from_secs(2);

const HLSL: &str = r#"
Texture2D<float4> src : register(t0);
cbuffer C : register(b0) { float sdr_nits; float top; float left; float pad; };
float4 vs(uint id : SV_VertexID) : SV_Position {
    float2 u = float2((id << 1) & 2, id & 2);
    return float4(u * float2(2., -2.) + float2(-1., 1.), 0., 1.);
}
float3 pq_to_nits(float3 e) {
    const float m1 = 0.1593017578125, m2 = 78.84375, c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
    float3 p = pow(saturate(e), 1. / m2);
    return pow(max(p - c1, 0.) / (c2 - c3 * p), 1. / m1) * 10000.;
}
float3 bt2020_to_709(float3 c) {
    return float3(dot(c, float3(1.6605, -0.5876, -0.0728)),
                  dot(c, float3(-0.1246, 1.1329, -0.0083)),
                  dot(c, float3(-0.0182, -0.1006, 1.1187)));
}
// SDR from extended linear: identity to 0.8, then a shoulder that reaches 1.0 at infinity, on the largest channel
// so hues hold.
float3 to_sdr(float3 c) {
    c = max(c, 0.);
    float m = max(max(c.r, c.g), c.b);
    if (m <= 0.8) return c;
    float k = 0.8 + 0.2 * (1. - exp(-(m - 0.8) / 0.2));
    return c * (k / m);
}
float3 linear_to_srgb(float3 c) {
    return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1. / 2.4) - 0.055;
}
float4 ps(float4 p : SV_Position) : SV_Target {
    float3 e = src.Load(int3(p.xy + float2(left, top), 0)).rgb;
    float3 lin = bt2020_to_709(pq_to_nits(e) / max(sdr_nits, 1.));
    return float4(linear_to_srgb(to_sdr(lin)), 1.);
}
"#;

/// The HDR10 → 8-bit sRGB pass.
struct PqPass {
    vs: ID3D11VertexShader,
    ps: ID3D11PixelShader,
    cb: ID3D11Buffer,
    /// The SDR white and the strip's first row and column the constant buffer holds.
    cb_now: [f32; 3],
    /// A render-target view per ring texture (by its pointer), made once; cleared with the ring.
    rtvs: Vec<(usize, ID3D11RenderTargetView)>,
}

impl PqPass {
    unsafe fn new(dev: &ID3D11Device) -> Result<Self, String> {
        let compile = |entry: &[u8], target: &[u8]| -> Result<Vec<u8>, String> {
            let (mut code, mut errors) = (None, None);
            let r = D3DCompile(HLSL.as_ptr().cast(), HLSL.len(), PCSTR::null(), None, None, PCSTR(entry.as_ptr()), PCSTR(target.as_ptr()), 0, 0, &mut code, Some(&mut errors));
            let text = |b: &ID3DBlob| std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()).to_vec();
            match (r, code) {
                (Ok(()), Some(code)) => Ok(text(&code)),
                (e, _) => Err(format!("D3DCompile (picture {}): {e:?} {}", String::from_utf8_lossy(entry), errors.as_ref().map(|b| String::from_utf8_lossy(&text(b)).into_owned()).unwrap_or_default())),
            }
        };
        let (mut vs, mut ps, mut cb) = (None, None, None);
        dev.CreateVertexShader(&compile(b"vs\0", b"vs_5_0\0")?, None, Some(&mut vs)).map_err(|e| format!("CreateVertexShader: {e}"))?;
        dev.CreatePixelShader(&compile(b"ps\0", b"ps_5_0\0")?, None, Some(&mut ps)).map_err(|e| format!("CreatePixelShader: {e}"))?;
        let desc = D3D11_BUFFER_DESC { ByteWidth: 16, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() };
        dev.CreateBuffer(&desc, None, Some(&mut cb)).map_err(|e| format!("CreateBuffer: {e}"))?;
        Ok(Self { vs: vs.ok_or("no vertex shader")?, ps: ps.ok_or("no pixel shader")?, cb: cb.ok_or("no buffer")?, cb_now: [-1.0; 3], rtvs: Vec::new() })
    }

    /// `src` (the HDR10 back buffer, bound as a shader resource) from column and row `from` on into `dst` (8-bit,
    /// `size`).
    /// The back buffer's view is made per frame: a view held across frames would keep a reference to the chain's
    /// buffers, and `ResizeBuffers` fails while one exists.
    #[allow(clippy::too_many_arguments)]
    unsafe fn run(&mut self, dev: &ID3D11Device, ctx: &ID3D11DeviceContext, src: &ID3D11Texture2D, dst: &ID3D11Texture2D, size: (u32, u32), from: (u32, u32), sdr_nits: f32) -> Result<(), String> {
        let mut srv = None;
        dev.CreateShaderResourceView(src, None, Some(&mut srv)).map_err(|e| format!("CreateShaderResourceView (back buffer): {e}"))?;
        let key = dst.as_raw() as usize;
        let rtv = match self.rtvs.iter().find(|(k, _)| *k == key) {
            Some((_, v)) => v.clone(),
            None => {
                let mut rtv = None;
                dev.CreateRenderTargetView(dst, None, Some(&mut rtv)).map_err(|e| format!("CreateRenderTargetView (picture): {e}"))?;
                let rtv = rtv.ok_or("no view")?;
                self.rtvs.push((key, rtv.clone()));
                rtv
            }
        };
        ctx.ClearState();
        if self.cb_now != [sdr_nits, from.1 as f32, from.0 as f32] {
            self.cb_now = [sdr_nits, from.1 as f32, from.0 as f32];
            let cb = [sdr_nits, from.1 as f32, from.0 as f32, 0.0];
            ctx.UpdateSubresource(&self.cb, 0, None, cb.as_ptr().cast(), 0, 0);
        }
        ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx.RSSetViewports(Some(&[D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: size.0 as f32, Height: size.1 as f32, MinDepth: 0.0, MaxDepth: 1.0 }]));
        ctx.OMSetRenderTargets(Some(&[Some(rtv)]), None);
        ctx.VSSetShader(&self.vs, None);
        ctx.PSSetShader(&self.ps, None);
        ctx.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
        ctx.PSSetShaderResources(0, Some(&[srv]));
        ctx.Draw(3, 0);
        ctx.ClearState();
        Ok(())
    }
}

pub struct BackdropPass {
    ring: Vec<Slot>,
    /// The ring's size; its format is always 8-bit (BGRA8).
    ring_size: (u32, u32),
    index: usize,
    sequence: u64,
    /// The picture's frame id of the last hand-over (`present_shared_fenced`), 0 before the first.
    frame: u64,
    copying: bool,
    logged: u32,
    /// The placement the picture's frame was copied at (`None`: nothing handed over yet).
    kept_place: Option<Place>,
    /// A frame of playback went to the screen while nothing read the picture and was not copied: Skathi's frame is an
    /// older picture than the screen's.
    stale: bool,
    /// The last render `run` saw, for telling a paused redraw from playback.
    last_run: Option<Instant>,
    /// The last hand-over: the ring is dropped once nothing read the picture or was handed over for `RING_KEEP` and
    /// Skathi's copies of it finished (`tidy`), not after each unread copy (a resize's steps made a ring each).
    last_hand: Option<Instant>,
    pq: Option<PqPass>,
    stop: AtomicBool,
    /// The part of the chain the box shows, as the last `run` was told.
    visible: [u32; 4],
}

impl BackdropPass {
    pub unsafe fn new(_dev: &ID3D11Device) -> Result<Self, String> {
        picture().ok_or("no picture surface")?;
        Ok(Self {
            ring: Vec::new(),
            ring_size: (0, 0),
            index: 0,
            sequence: 0,
            frame: 0,
            copying: false,
            logged: 0,
            kept_place: None,
            stale: false,
            last_run: None,
            last_hand: None,
            pq: None,
            stop: AtomicBool::new(false),
            visible: [0; 4],
        })
    }

    /// Drops the ring once it has been idle for `RING_KEEP` with nothing reading the picture. Skathi keeps its own copy
    /// of the last frame, so the picture stays.
    fn tidy(&mut self) {
        if self.copying || self.ring.is_empty() || self.last_hand.is_some_and(|t| t.elapsed() < RING_KEEP) {
            return;
        }
        // SAFETY: reading a fence's completed value.
        if self.ring.iter().all(|s| unsafe { s.fence.GetCompletedValue() } >= s.last_release) {
            self.ring.clear();
            if let Some(pq) = self.pq.as_mut() {
                pq.rtvs.clear();
            }
            stats().ring_bytes.store(0, Ordering::Relaxed);
            if log_on() {
                eprintln!("[frameplayer backdrop] t={:.1} ring dropped (unread)", ms());
            }
        }
    }

    fn read() -> bool {
        picture().is_some_and(|p| p.info().visible)
    }

    /// Whether a frame is wanted although mpv has none: a backdrop reads the picture and it has no frame, or its frame
    /// is older than the screen (playback went on unread, then paused), or was placed for another layer box than
    /// `place` (now). A frame of another placement is cleared first: Skathi fits a frame into the layer's box as it
    /// is now, so it would show the picture stretched; a plate for the turn the redraw takes is the lesser harm.
    pub fn wants_frame(&mut self, place: Option<Place>) -> bool {
        self.tidy();
        if !Self::read() {
            return false;
        }
        if HAVE.load(Ordering::Relaxed) && !self.copying && place.is_some() && self.kept_place.is_some() && self.kept_place != place {
            if let Some(p) = picture() {
                p.clear();
            }
            HAVE.store(false, Ordering::Relaxed);
            if log_on() {
                eprintln!("[frameplayer backdrop] t={:.1} read: kept frame placed at {:?}, layer at {place:?}: cleared, redraw", ms(), self.kept_place);
            }
        }
        !HAVE.load(Ordering::Relaxed) || (self.stale && !self.copying)
    }

    /// After mpv drew into `tex` (the chain's back buffer: `chain` px, `format`), shown in the window's box `bounds`
    /// (device px): hands the frame to the picture while a backdrop reads it, or when it moved or is a paused redraw.
    /// `sdr_nits`: mpv's SDR white on an HDR10 chain.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn run(&mut self, dev: &ID3D11Device, ctx: &ID3D11DeviceContext, ctx4: &ID3D11DeviceContext4, tex: &ID3D11Texture2D, chain: (u32, u32), format: DXGI_FORMAT, bounds: [i32; 4], sdr_nits: f32, visible: [u32; 4]) {
        // The part of the chain the box shows (x, y, width, height): all of a film's; the middle of a picture
        // that is laid out in the window, whose chain is wider than its box (mpv.rs `laid_chain`).
        self.visible = visible;
        let Some(pic) = picture() else { return };
        let place: Place = (chain, bounds, format);
        let now = Instant::now();
        let gap = self.last_run.replace(now).map_or(Duration::MAX, |t| now - t);
        if !Self::read() {
            // Nobody reads it: stop copying. Skathi keeps the last frame handed over as the picture. A render at another
            // placement (a paused mpv redraws for a fullscreen change or a resize) or a paused redraw is handed over
            // even unread (glass4-mac 1d2294b, 3d6d321), so the picture stays the screen's; playing frames are not, and
            // mark it stale for `wants_frame`.
            if self.copying {
                self.copying = false;
                if log_on() {
                    eprintln!("[frameplayer backdrop] t={:.1} unread: copying stopped, last frame kept", ms());
                }
            }
            let moved = self.kept_place != Some(place);
            // ...and a frame of playback now and then (`unread_keep`), so the next show starts over a picture of now.
            let due = unread_keep().is_some_and(|keep| self.last_hand.is_none_or(|t| t.elapsed() >= keep));
            if moved || gap >= PAUSED_GAP || due {
                if self.hand_over(dev, ctx, ctx4, pic, tex, place, sdr_nits) {
                    self.stale = false;
                    stats().unread_copies.fetch_add(1, Ordering::Relaxed);
                    if log_on() {
                        eprintln!("[frameplayer backdrop] t={:.1} unread render handed over ({place:?}, moved {moved}, gap {:.0} ms, due {due})", ms(), gap.as_secs_f64() * 1e3);
                    }
                }
            } else {
                self.stale = true;
            }
            return;
        }
        self.stale = false;
        if self.hand_over(dev, ctx, ctx4, pic, tex, place, sdr_nits) && !self.copying {
            self.copying = true;
            if log_on() {
                eprintln!("[frameplayer backdrop] t={:.1} read: copying", ms());
            }
        }
    }

    /// Copies (or, from HDR10, maps) the back buffer into the next ring texture and presents it to the picture. Whether
    /// it was handed over.
    #[allow(clippy::too_many_arguments)]
    unsafe fn hand_over(&mut self, dev: &ID3D11Device, ctx: &ID3D11DeviceContext, ctx4: &ID3D11DeviceContext4, pic: &SurfaceHandle, tex: &ID3D11Texture2D, place: Place, sdr_nits: f32) -> bool {
        let (chain, bounds, format) = place;
        if chain.0 < 2 || chain.1 < 2 {
            return false;
        }
        // The strip: the bottom rows of what the box shows of the chain (all of it, for a film), its full width
        // (Root.svelte fits it to the box's width and lays it at the bottom), `FPUI_GLASS_STRIP` CSS px of the box
        // tall in the chain's rows, in steps of 32; all of the rows when that is most of them.
        let [vx, vy, vw, vh] = if self.visible[2] >= 2 && self.visible[3] >= 2 && self.visible[0] + self.visible[2] <= chain.0 && self.visible[1] + self.visible[3] <= chain.1 { self.visible } else { [0, 0, chain.0, chain.1] };
        let rows = match strip_css() {
            0 => vh,
            css => {
                let box_h = bounds[3].max(1) as f64;
                let r = (css as f64 * scale() as f64 * vh as f64 / box_h).ceil() as u32;
                let r = r.div_ceil(32) * 32;
                if r * 20 >= vh * 17 { vh } else { r }
            }
        };
        let top = vy + vh - rows;
        let size = (vw, rows);
        let t0 = Instant::now();
        if self.ring.is_empty() || self.ring_size != size {
            match (0..RING).map(|_| crate::mpv::make_slot(&self.stop, dev, size.0, size.1, DXGI_FORMAT_B8G8R8A8_UNORM)).collect::<Result<Vec<_>, _>>() {
                Ok(ring) => {
                    self.ring = ring;
                    if let Some(pq) = self.pq.as_mut() {
                        pq.rtvs.clear();
                    }
                    self.ring_size = size;
                    self.index = 0;
                    stats().ring_bytes.store(RING as u64 * size.0 as u64 * size.1 as u64 * 4, Ordering::Relaxed);
                    if log_on() || self.logged < 6 {
                        self.logged += 1;
                        eprintln!("[frameplayer backdrop] ring {}x{} BGRA8 x{RING} (chain {}x{} {format:?}, scale {})", size.0, size.1, chain.0, chain.1, scale());
                    }
                }
                Err(e) => {
                    if self.logged < 20 {
                        self.logged += 1;
                        eprintln!("[frameplayer backdrop] {e}");
                    }
                    return false;
                }
            }
        }
        if format == DXGI_FORMAT_R10G10B10A2_UNORM && self.pq.is_none() {
            match PqPass::new(dev) {
                Ok(p) => self.pq = Some(p),
                Err(e) => {
                    if self.logged < 20 {
                        self.logged += 1;
                        eprintln!("[frameplayer backdrop] {e}");
                    }
                    return false;
                }
            }
        }
        // A ring texture is written again once Skathi's copy of it ran (its release value): at most 20 ms, then the
        // frame is not handed over.
        let slot = &mut self.ring[self.index];
        if slot.fence.GetCompletedValue() < slot.last_release {
            stats().busy_waits.fetch_add(1, Ordering::Relaxed);
            let until = Instant::now() + Duration::from_millis(20);
            while slot.fence.GetCompletedValue() < slot.last_release && Instant::now() < until {
                std::thread::sleep(Duration::from_micros(200));
            }
            if slot.fence.GetCompletedValue() < slot.last_release {
                stats().skipped_busy.fetch_add(1, Ordering::Relaxed);
                return false;
            }
        }
        if format == DXGI_FORMAT_R10G10B10A2_UNORM {
            if let Err(e) = self.pq.as_mut().unwrap().run(dev, ctx, tex, &slot.tex, size, (vx, top), sdr_nits) {
                if self.logged < 20 {
                    self.logged += 1;
                    eprintln!("[frameplayer backdrop] {e}");
                }
                return false;
            }
        } else {
            let b = D3D11_BOX { left: vx, top, front: 0, right: vx + vw, bottom: top + rows, back: 1 };
            ctx.CopySubresourceRegion(&slot.tex, 0, 0, 0, 0, tex, 0, Some(&b));
        }
        let (wait, release) = (slot.next, slot.next + 1);
        slot.next += 2;
        if let Err(e) = ctx4.Signal(&slot.fence, wait) {
            eprintln!("[frameplayer backdrop] Signal: {e}");
        }
        ctx.Flush();
        let shown = pic.stats().shown;
        match pic.present_shared_fenced(&slot.shared, wait, release) {
            Ok(id) => {
                slot.last_release = release;
                self.sequence += 1;
                self.frame = id;
                *LAST.lock().unwrap() = (self.sequence, id, shown);
                self.index = (self.index + 1) % self.ring.len();
                self.kept_place = Some(place);
                HAVE.store(true, Ordering::Relaxed);
                stats().copies.fetch_add(1, Ordering::Relaxed);
                stats().copy_ns.fetch_add(t0.elapsed().as_nanos() as u64, Ordering::Relaxed);
                self.last_hand = Some(Instant::now());
                true
            }
            Err(e) => {
                stats().present_errors.fetch_add(1, Ordering::Relaxed);
                if self.logged < 20 {
                    self.logged += 1;
                    eprintln!("[frameplayer backdrop] present: {e}");
                }
                if matches!(e, SurfaceError::DeviceChanged) {
                    // The renderer has another device: the textures are opened on it again.
                    self.ring.clear();
                }
                false
            }
        }
    }

    /// Right before the chain's `Present`, while a backdrop reads the picture: the hold `FPUI_GLASS_SYNC` names. Every
    /// present of the layer route comes here (a seek's redraw and a forced turn too).
    pub fn wait_presented(&self) {
        let mode = sync_mode();
        if mode == Sync::Free || !self.copying {
            return;
        }
        if !Self::read() {
            // The page does not read the picture (any more): a hold would wait for a frame that never comes.
            stats().unheld.fetch_add(1, Ordering::Relaxed);
            if log_on() {
                eprintln!("[frameplayer glass-sync] t={:.1} present seq {} unheld (picture unread)", ms(), self.sequence);
            }
            return;
        }
        let t0 = Instant::now();
        // SAFETY: no arguments; blocks until DWM's next composition.
        let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
        let dwm = t0.elapsed();
        stats().waits.fetch_add(1, Ordering::Relaxed);
        stats().wait_ns.fetch_add(dwm.as_nanos() as u64, Ordering::Relaxed);
        let (seq, id) = (self.sequence, self.frame);
        let mut exact = taken(id);
        let mut taken = exact || shown_rose(seq);
        let mut skipped = skipped(seq);
        let mut took = Duration::ZERO;
        if mode == Sync::DwmTake && !taken && !skipped {
            let t1 = Instant::now();
            let until = t1 + Duration::from_millis(TAKE_MS);
            let mut g = WAKE.0.lock().unwrap();
            loop {
                exact = self::taken(id);
                taken = exact || shown_rose(seq);
                skipped = self::skipped(seq) || !Self::read();
                let now = Instant::now();
                if taken || skipped || now >= until {
                    break;
                }
                // Woken by a page frame (`TAKEN`, `UNPICTURED_AT`) or a change of the picture, each stored before the
                // wake takes this lock; `shown` rises in the tick with no wake, so 1 ms at most.
                g = WAKE.1.wait_timeout(g, (until - now).min(Duration::from_millis(1))).unwrap().0;
            }
            drop(g);
            took = t1.elapsed();
            stats().late_takes.fetch_add(1, Ordering::Relaxed);
            stats().take_ns.fetch_add(took.as_nanos() as u64, Ordering::Relaxed);
            if skipped && !taken {
                if SKIPPED_AT.load(Ordering::Acquire) < seq {
                    stats().take_unpictured.fetch_add(1, Ordering::Relaxed);
                } else {
                    stats().take_skipped.fetch_add(1, Ordering::Relaxed);
                }
            } else if !taken {
                stats().take_timeouts.fetch_add(1, Ordering::Relaxed);
            }
        }
        if taken && !exact {
            stats().take_by_shown.fetch_add(1, Ordering::Relaxed);
            SHOWN_RELEASE.store(id, Ordering::Release);
        }
        if log_on() {
            // seq: this present's copy; taken: whether a page frame had taken it when the video presents (exact: a
            // submitted page frame named it; otherwise `shown` rose).
            eprintln!(
                "[frameplayer glass-sync] t={:.1} present seq {seq} picture {id} taken {taken} exact {exact} (page at {}) skipped {skipped} shown {} dwm {:.2} ms take-wait {:.2} ms",
                ms(),
                TAKEN.load(Ordering::Acquire),
                picture().map_or(0, |p| p.stats().shown),
                dwm.as_secs_f64() * 1e3,
                took.as_secs_f64() * 1e3
            );
        }
    }
}

/// Whether a submitted page frame composited picture frame `id` or a newer one.
fn taken(id: u64) -> bool {
    id != 0 && TAKEN.load(Ordering::Acquire) >= id
}

/// Whether the page's tick wrote a picture frame into its tile since copy `seq` was handed over (`shown` rose): heard
/// before the page frame's `draw`, so in time for its refresh, but not which frame (see `TAKEN`).
fn shown_rose(seq: u64) -> bool {
    let (last, _, shown) = *LAST.lock().unwrap();
    last >= seq && picture().is_some_and(|p| p.stats().shown > shown)
}

/// Whether the page stopped reading the picture once copy `seq` had been handed over: `visible` turned false, or a
/// page frame went out without the picture.
fn skipped(seq: u64) -> bool {
    SKIPPED_AT.load(Ordering::Acquire) >= seq || UNPICTURED_AT.load(Ordering::Acquire) >= seq
}

fn ms() -> f64 {
    skathi::monotonic_ns() as f64 / 1e6
}

/// For the end-of-run log.
pub fn summary() -> Option<String> {
    let s = stats();
    let copies = s.copies.load(Ordering::Relaxed);
    let waits = s.waits.load(Ordering::Relaxed);
    let pic = picture().map(|p| p.stats());
    (copies + waits > 0).then(|| {
        format!(
            "ring {:.1} MB, copies {copies} ({} unread), present errors {}, skipped (texture still being copied) {}, CPU recording copies {:.1} ms; sync waits {waits} ({:.1} ms); page late for the copy {} ({:.1} ms waited, {} ran out, {} ended by the picture going unread, {} by a page frame without it; {} ended on shown before the exact take, {} of them a frame behind); ring waits {}; unheld (unread) {}; picture presented {} shown {}",
            s.ring_bytes.load(Ordering::Relaxed) as f64 / 1048576.0,
            s.unread_copies.load(Ordering::Relaxed),
            s.present_errors.load(Ordering::Relaxed),
            s.skipped_busy.load(Ordering::Relaxed),
            s.copy_ns.load(Ordering::Relaxed) as f64 / 1e6,
            s.wait_ns.load(Ordering::Relaxed) as f64 / 1e6,
            s.late_takes.load(Ordering::Relaxed),
            s.take_ns.load(Ordering::Relaxed) as f64 / 1e6,
            s.take_timeouts.load(Ordering::Relaxed),
            s.take_skipped.load(Ordering::Relaxed),
            s.take_unpictured.load(Ordering::Relaxed),
            s.take_by_shown.load(Ordering::Relaxed),
            s.take_previous.load(Ordering::Relaxed),
            s.busy_waits.load(Ordering::Relaxed),
            s.unheld.load(Ordering::Relaxed),
            pic.map_or(0, |p| p.presented),
            pic.map_or(0, |p| p.shown)
        )
    })
}
