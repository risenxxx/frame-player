//! The preview core (ROADMAP-v2 V2-12), Windows: a second libmpv core in this process for the frame under
//! a resting cursor. Always paused, no audio, no window, hardware decoding as playback asks for it, its
//! own demuxer and decoder, and a render context of its own on the D3D11 render API (gpu-next, the
//! first renderer this libmpv tries), drawing with playback's colour options into a small texture. The
//! storyboard stays with `thumbs.rs`. The macOS file of the same name is the reference; what differs here
//! is the device, the textures and the measures of memory.
//!
//! The device. A [`Gpu`] is one `ID3D11Device` with the one lock its immediate context needs: render_d3d11.h
//! (mpv PR #18845) says no other thread may use the immediate context while an `mpv_render_*` function runs,
//! and libplacebo's teardown (`d3d11_gpu_destroy`) calls `ClearState` on it. So every `mpv_render_*` call of
//! every core on a device, and anything else of ours on its immediate context, holds [`Gpu::lock`]. mpv's
//! d3d11va decoder threads do not: mpv turns on the device's multithread protection for them
//! (hwdec_d3d11va.c), and we turn it on as well, for a core that decodes in software. One device per core
//! (the default) or one for playback and the preview core (`--shared` in the selftest).
//!
//! Threads: a control thread (mpv's events, the seeks) and a render thread, which calls only
//! `mpv_render_*` as render.h asks. A hover is one `seek <pos> absolute+exact`, what a click on the
//! seekbar does in playback, so the frame shown is the frame a click lands on.
//!
//! Which render is the answer to a seek. mpv sends `playback-restart` and queues the frame to the
//! video output on its next turn (playloop.c `handle_playback_restart`, then `write_video`), so the
//! frame's update callback fires after the event was sent, though perhaps before this thread reads
//! it. A seek also redraws the old frame at its start (vo_libmpv.c `VOCTRL_RESET`). So the answer is
//! the first render of a frame mpv decoded (not a redraw, by render.h's frame info) that took in an
//! update callback no older than `SETTLE` before the event was read;
//! if none comes (the callback was taken in by an earlier render), one is forced after `FORCE_AFTER`.
//!
//! The target follows the display, as playback's default `sklayer` route does, whatever the file. An SDR
//! display: 8-bit (R8G8B8A8) with playback's SDR `target-trc` (mpv.rs: `FPUI_SDR_TRC`, else the page's,
//! else `auto`), so an HDR file is tone-mapped as playback tone-maps it there. An HDR display: what that
//! route gives its swap chain (R10G10B10A2, ST 2084 in BT.2020) with the same `target-*` and
//! `hdr-reference-white` options its control thread sets — for an SDR file too, because playback draws
//! one into its HDR10 chain as well, through mpv's own SDR curve (BT.1886): an 8-bit sRGB answer, which
//! Windows decodes with the sRGB curve, showed a 50 % grey at 51 nits against playback's 45 (white 240).

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use windows::core::{Interface, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HMODULE, LUID, WAIT_OBJECT_0};
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

use super::{
    cstr, Api, D3d11Fbo, D3d11Init, Handle, MpvEventEndFile, Raw, RenderParam, FORMAT_DOUBLE, FORMAT_FLAG, FORMAT_INT64, FORMAT_STRING,
    PARAM_API_TYPE, PARAM_BLOCK_FOR_TARGET_TIME, PARAM_D3D11_FBO, PARAM_D3D11_INIT_PARAMS, PARAM_END, PARAM_SKIP_RENDERING, UPDATE_FRAME,
};

/// render.h's `mpv_render_frame_info`, for [`PARAM_NEXT_FRAME_INFO`]: whether a render draws a frame
/// decoded since the last one.
#[repr(C)]
#[derive(Default)]
struct FrameInfo {
    flags: u64,
    target_time: i64,
}
const PARAM_NEXT_FRAME_INFO: c_int = 11;
const INFO_PRESENT: u64 = 1;
const INFO_REDRAW: u64 = 2;

/// An update callback this much older than the read of `playback-restart` is still the new frame's.
const SETTLE: Duration = Duration::from_millis(3);
/// No render after `playback-restart` for this long: draw what the video output holds.
const FORCE_AFTER: Duration = Duration::from_millis(40);
/// A seek without its `playback-restart` (superseded seeks share one): ask the core whether it is done.
const POLL_AFTER: Duration = Duration::from_millis(150);
/// A poll that keeps reading the request's own time as `time-pos` takes it after this (see the poll).
const POLL_GIVE: Duration = Duration::from_millis(1500);
/// Software decoding's thread cap, the storyboard's own (`thumbs.rs` `DECODE_THREADS`).
const SOFTWARE_THREADS: &str = "3";
const HDR_FORMAT: DXGI_FORMAT = DXGI_FORMAT_R10G10B10A2_UNORM;
const SDR_FORMAT: DXGI_FORMAT = DXGI_FORMAT_R8G8B8A8_UNORM;

/// A read-back: the bytes (rows packed), the size and the format.
type Readback = (Vec<u8>, (u32, u32), DXGI_FORMAT);
/// The owner's callback for every answered hover's picture.
type FrameFn = Box<dyn FnMut(&Frame) + Send>;

// ---- the device ------------------------------------------------------------------------------------

/// A D3D11 device and the lock of its immediate context (see the header).
pub struct Gpu {
    pub dev: ID3D11Device,
    ctx: ID3D11DeviceContext,
    ctx4: ID3D11DeviceContext4,
    adapter: IDXGIAdapter3,
    pub name: String,
    lock: Mutex<()>,
}

unsafe impl Send for Gpu {}
unsafe impl Sync for Gpu {}

impl Gpu {
    /// A device on the adapter with that id (`luid`: Skathi's, as playback's own device is made in mpv.rs
    /// `own_device`), else on the adapter of that index in DXGI's order (`None`: the first), made as playback
    /// makes its own: BGRA and video support, not single-threaded.
    pub fn new(adapter: Option<u32>, luid: Option<LUID>) -> Result<Self, String> {
        unsafe {
            let factory: IDXGIFactory4 = CreateDXGIFactory1().map_err(|e| format!("CreateDXGIFactory1: {e}"))?;
            let a: IDXGIAdapter1 = match luid {
                Some(l) => factory.EnumAdapterByLuid(l).map_err(|e| format!("EnumAdapterByLuid: {e}"))?,
                None => factory.EnumAdapters1(adapter.unwrap_or(0)).map_err(|e| format!("EnumAdapters1({}): {e}", adapter.unwrap_or(0)))?,
            };
            let desc = a.GetDesc1().map_err(|e| e.to_string())?;
            let name = String::from_utf16_lossy(&desc.Description).trim_end_matches('\0').to_string();
            let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
            let levels = [D3D_FEATURE_LEVEL_12_1, D3D_FEATURE_LEVEL_12_0, D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
            let mut dev = None;
            D3D11CreateDevice(&a, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), flags, Some(&levels), D3D11_SDK_VERSION, Some(&mut dev), None, None)
                .map_err(|e| format!("D3D11CreateDevice: {e}"))?;
            let dev: ID3D11Device = dev.ok_or("D3D11CreateDevice gave no device")?;
            // mpv's d3d11va does this too; a software-decoding core on a shared device needs it as much.
            if let Ok(mt) = dev.cast::<ID3D11Multithread>() {
                let _ = mt.SetMultithreadProtected(true);
            }
            let ctx = dev.GetImmediateContext().map_err(|e| format!("immediate context: {e}"))?;
            let ctx4 = ctx.cast::<ID3D11DeviceContext4>().map_err(|e| format!("ID3D11DeviceContext4: {e}"))?;
            let adapter = a.cast::<IDXGIAdapter3>().map_err(|e| format!("IDXGIAdapter3: {e}"))?;
            Ok(Self { dev, ctx, ctx4, adapter, name, lock: Mutex::new(()) })
        }
    }

    /// The immediate context, for work of the caller's under [`Gpu::lock`] (preview_layer.rs: the copy into
    /// its swap chain and the present).
    pub fn context(&self) -> &ID3D11DeviceContext {
        &self.ctx
    }

    /// The DXGI factory of the device's adapter, for a swap chain on this device.
    pub fn factory(&self) -> Result<IDXGIFactory2, String> {
        unsafe { self.adapter.GetParent::<IDXGIFactory2>() }.map_err(|e| format!("IDXGIFactory2: {e}"))
    }

    /// Held across every `mpv_render_*` call on this device and any use of its immediate context.
    pub fn lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// This process's use of the adapter's memory, in MiB: local (dedicated on a discrete GPU) and
    /// non-local (shared system memory).
    pub fn video_memory(&self) -> (f64, f64) {
        let q = |group| {
            let mut i = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            unsafe { self.adapter.QueryVideoMemoryInfo(0, group, &mut i) }.map(|()| i.CurrentUsage as f64 / 1048576.0).unwrap_or(-1.0)
        };
        (q(DXGI_MEMORY_SEGMENT_GROUP_LOCAL), q(DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL))
    }

    /// A texture mpv can draw into.
    fn target(&self, w: u32, h: u32, format: DXGI_FORMAT) -> Result<ID3D11Texture2D, String> {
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
            MiscFlags: 0,
        };
        let mut tex = None;
        unsafe { self.dev.CreateTexture2D(&desc, None, Some(&mut tex)) }.map_err(|e| format!("CreateTexture2D {w}x{h}: {e}"))?;
        tex.ok_or_else(|| "no texture".into())
    }

    /// A texture's bytes as they are (rows packed), through a staging copy: what a poster read-back costs.
    /// `staging` is reused while its size and format fit.
    pub fn read(&self, tex: &ID3D11Texture2D, staging: &mut Option<ID3D11Texture2D>) -> Result<Readback, String> {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            tex.GetDesc(&mut desc);
            let fits = staging.as_ref().is_some_and(|s| {
                let mut d = D3D11_TEXTURE2D_DESC::default();
                s.GetDesc(&mut d);
                d.Width == desc.Width && d.Height == desc.Height && d.Format == desc.Format
            });
            if !fits {
                let sd = D3D11_TEXTURE2D_DESC {
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    MiscFlags: 0,
                    ..desc
                };
                let mut s = None;
                self.dev.CreateTexture2D(&sd, None, Some(&mut s)).map_err(|e| format!("staging texture: {e}"))?;
                *staging = s;
            }
            let s = staging.as_ref().ok_or("no staging texture")?;
            let row = desc.Width as usize * 4;
            let mut out = vec![0u8; row * desc.Height as usize];
            let _g = self.lock();
            self.ctx.CopyResource(s, tex);
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            self.ctx.Map(s, 0, D3D11_MAP_READ, 0, Some(&mut m)).map_err(|e| format!("Map: {e}"))?;
            for y in 0..desc.Height as usize {
                let src = std::slice::from_raw_parts((m.pData as *const u8).add(y * m.RowPitch as usize), row);
                out[y * row..(y + 1) * row].copy_from_slice(src);
            }
            self.ctx.Unmap(s, 0);
            Ok((out, (desc.Width, desc.Height), desc.Format))
        }
    }
}

/// The display the preview is for: what playback's `sklayer` route reads from Skathi's display.
#[derive(Clone, Copy, Debug)]
pub struct Display {
    pub hdr: bool,
    /// SDR white and peak in nits (`hdr-reference-white`, `target-peak` of an HDR10 target).
    pub white: f64,
    pub peak: f64,
}

/// The render target's options for that display (see the header). `sdr_trc`: playback's own SDR transfer
/// (mpv.rs: `FPUI_SDR_TRC`, else the page's `target-trc`, else `auto`); `None` reads `FPUI_SDR_TRC` or
/// takes `auto`, as the selftest does.
fn target(d: &Display, sdr_trc: Option<&str>) -> Vec<(&'static str, String)> {
    if d.hdr {
        vec![("target-trc", "pq".into()), ("target-prim", "bt.2020".into()), ("target-peak", format!("{:.0}", d.peak)), ("hdr-reference-white", format!("{:.0}", d.white))]
    } else {
        let trc = sdr_trc.map(str::to_string).unwrap_or_else(|| std::env::var("FPUI_SDR_TRC").unwrap_or_else(|_| "auto".into()));
        vec![("target-trc", trc), ("target-prim", "bt.709".into()), ("target-peak", "auto".into()), ("hdr-reference-white", "auto".into())]
    }
}

// ---- the core --------------------------------------------------------------------------------------

/// What a preview core is made with.
#[derive(Clone)]
pub struct Settings {
    /// `hwdec`: playback's own value, or `no`.
    pub hwdec: String,
    /// Playback's render options (colour, scalers), as the page set them; the targets go after.
    pub render: Vec<(String, String)>,
    /// The preview's width in device pixels; the height follows the video's shape.
    pub width: u32,
    pub display: Display,
    /// Playback's SDR `target-trc` ([`target`]); `None`: `FPUI_SDR_TRC` or `auto`.
    pub sdr_trc: Option<String>,
    /// The device to draw on: playback's, or none for one of its own on the adapter `luid` names (Skathi's),
    /// else on DXGI's adapter `adapter`.
    pub gpu: Option<Arc<Gpu>>,
    pub adapter: Option<u32>,
    pub luid: Option<LUID>,
    /// The selftest's stand-in for playback: plays, at this fixed size, instead of holding still.
    pub play: Option<(u32, u32)>,
    /// Time the hardware decoder against the software one on this file and keep the faster ([`Step`]).
    pub tune: bool,
    /// A link's options, carried from playback (preview_link.rs); empty for a file.
    pub carried: Vec<Arc<Carried>>,
}

/// One of playback's options, read as a node and set on the core as it is: a link's headers, cookies,
/// proxy (`preview_link::CARRIED`). A node rather than a string, so a list keeps its items whole (a
/// header with a comma in it) without escaping of our own.
pub struct Carried {
    name: CString,
    node: super::Node,
    api: Arc<Api>,
}

// The node is plain data mpv allocated for this caller, read and freed by whoever holds it.
unsafe impl Send for Carried {}
unsafe impl Sync for Carried {}

impl Carried {
    /// `name` as `handle` has it now; `None` when it has no value.
    ///
    /// # Safety
    /// `handle` is a live mpv handle of `api`.
    pub(super) unsafe fn read(api: &Arc<Api>, handle: Raw, name: &CStr) -> Option<Self> {
        let mut node = super::Node { u: std::ptr::null_mut(), format: super::FORMAT_NONE };
        if (api.get_property)(handle.0, name.as_ptr(), super::FORMAT_NODE, (&raw mut node).cast()) < 0 {
            return None;
        }
        Some(Carried { name: name.to_owned(), node, api: api.clone() })
    }

    /// Sets it on a core not yet initialized.
    fn set(&self, api: &Api, handle: Raw) {
        let node = (&raw const self.node).cast_mut().cast();
        let e = unsafe { (api.set_option)(handle.0, self.name.as_ptr(), super::FORMAT_NODE, node) };
        if e < 0 {
            eprintln!("[fpui preview] option {}: {}", self.name.to_string_lossy(), api.err(e));
        }
    }
}

impl Drop for Carried {
    fn drop(&mut self) {
        unsafe { (self.api.free_node_contents)(&raw mut self.node) };
    }
}

/// One answered hover.
#[derive(Clone, Debug)]
pub struct Shot {
    pub pos: f64,
    /// The frame's time, mpv's `time-pos` after the seek.
    pub pts: f64,
    /// From the request to the picture complete on the GPU.
    pub took: Duration,
    /// From the seek command to `playback-restart`: demuxing and decoding.
    pub seek: Duration,
    pub size: (u32, u32),
    pub hdr: bool,
    /// `hwdec-current` at that moment.
    pub hwdec: String,
}

/// The last completed render.
#[derive(Default, Clone, Copy)]
struct Rendered {
    seq: u64,
    /// The newest update callback this render took in, and when it began and was complete (ns of `base`).
    cb_ns: u64,
    start_ns: u64,
    done_ns: u64,
    slot: usize,
    size: (u32, u32),
    hdr: bool,
    /// mpv drew the picture it already had (a seek's start redraws the old one, vo.c `do_redraw`),
    /// not a frame it decoded since: never a seek's answer by itself.
    redraw: bool,
}

struct Shared {
    base: Instant,
    stop: AtomicBool,
    /// 0 = starting, 1 = the render context is there, 2 = failed.
    phase: AtomicU64,
    error: Mutex<String>,
    pending: Mutex<bool>,
    cond: Condvar,
    kick: AtomicBool,
    cb_ns: AtomicU64,
    /// The size and format the render thread draws at; 0 until the file's shape is known.
    want_w: AtomicU32,
    want_h: AtomicU32,
    want_hdr: AtomicBool,
    rendered: Mutex<Rendered>,
    /// The newest hover not yet sent to mpv, and when it was asked.
    request: Mutex<Option<(f64, Instant)>>,
    /// Answers: every completed hover, newest last (the selftest and the host read them).
    shots: Mutex<Vec<Shot>>,
    shots_cv: Condvar,
    /// The first frame is in the texture, and when (ns of `base`); the file failed to open.
    loaded_ns: AtomicU64,
    failed: AtomicBool,
    renders: AtomicU64,
    /// The textures a render went into, for whoever shows or reads them.
    textures: Mutex<Vec<ID3D11Texture2D>>,
    /// The device the render thread drew on, once it has one.
    gpu: Mutex<Option<Arc<Gpu>>>,
    on_frame: Mutex<Option<FrameFn>>,
    /// Counts the requests: a waiting one learns that a newer one took its place.
    asks: AtomicU64,
    /// The decoder the timing chose: 0 = not decided, 1 = hardware, 2 = software, 3 = no timing will
    /// come (software from the start, no hardware decoder for the file, or it gave up).
    tuned: AtomicU32,
    /// The timing's times on the hardware and on the software decoder, ms from the request to the
    /// picture: set before `tuned` says which won, for the keeper's Auto (preview_verdict.rs).
    timed: Mutex<(Vec<f64>, Vec<f64>)>,
}

unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}

/// An answered hover's picture, handed to the owner's callback on the control thread: the texture (drawn
/// into again by the render after the next) and the device it is on, whose [`Gpu::lock`] the callback
/// takes for anything it does on the immediate context.
pub struct Frame<'a> {
    pub texture: &'a ID3D11Texture2D,
    pub gpu: &'a Arc<Gpu>,
    pub size: (u32, u32),
    pub hdr: bool,
}

impl Shared {
    fn ns(&self, t: Instant) -> u64 {
        t.saturating_duration_since(self.base).as_nanos() as u64
    }
    fn now(&self) -> u64 {
        self.ns(Instant::now())
    }
    fn wake_render(&self) {
        *self.pending.lock().unwrap() = true;
        self.cond.notify_one();
    }
    fn fail(&self, e: String) {
        eprintln!("[fpui preview] {e}");
        *self.error.lock().unwrap() = e;
        self.phase.store(2, Ordering::Release);
        self.failed.store(true, Ordering::Release);
        self.shots_cv.notify_all();
    }
}

extern "C" fn on_update(ctx: *mut c_void) {
    let shared = unsafe { &*(ctx as *const Shared) };
    shared.cb_ns.store(shared.now(), Ordering::Release);
    shared.wake_render();
}

unsafe fn get_f64(api: &Api, h: Raw, name: &CStr) -> Option<f64> {
    let mut v = 0f64;
    ((api.get_property)(h.0, name.as_ptr(), FORMAT_DOUBLE, (&mut v as *mut f64).cast()) >= 0).then_some(v)
}

unsafe fn get_i64(api: &Api, h: Raw, name: &CStr) -> i64 {
    let mut v = 0i64;
    if (api.get_property)(h.0, name.as_ptr(), FORMAT_INT64, (&mut v as *mut i64).cast()) < 0 { 0 } else { v }
}

unsafe fn get_flag(api: &Api, h: Raw, name: &CStr) -> Option<bool> {
    let mut v: c_int = 0;
    ((api.get_property)(h.0, name.as_ptr(), FORMAT_FLAG, (&mut v as *mut c_int).cast()) >= 0).then_some(v != 0)
}

unsafe fn get_string(api: &Api, h: Raw, name: &CStr) -> String {
    let mut p: *mut c_char = std::ptr::null_mut();
    if (api.get_property)(h.0, name.as_ptr(), FORMAT_STRING, (&mut p as *mut *mut c_char).cast()) < 0 || p.is_null() {
        return String::new();
    }
    let s = CStr::from_ptr(p).to_string_lossy().into_owned();
    (api.free)(p.cast());
    s
}

unsafe fn set(api: &Api, h: Raw, name: &str, value: &str) {
    if let (Ok(n), Ok(v)) = (cstr(name), cstr(value)) {
        (api.set_property_string)(h.0, n.as_ptr(), v.as_ptr());
    }
}

pub struct Preview {
    api: Arc<Api>,
    handle: Raw,
    shared: Arc<Shared>,
    render: Option<JoinHandle<()>>,
    control: Option<JoinHandle<()>>,
    /// How long each part of the start took: `mpv_create` to initialized, then to the render context
    /// (a device of its own included).
    pub started: (Duration, Duration),
    opened: Instant,
}

impl Preview {
    /// Starts the core and begins opening `path`. Returns once the render context exists; the first
    /// frame arrives later ([`Preview::wait_loaded`]).
    pub(super) fn open(api: Arc<Api>, path: &str, settings: Settings) -> Result<Self, String> {
        Self::open_or(api, path, settings, &AtomicBool::new(false))
    }

    /// [`open`](Self::open), given up as soon as `cancel` is set while it waits for the render context:
    /// the keeper opens a core outside its lock, and playback's close sets it.
    pub(super) fn open_or(api: Arc<Api>, path: &str, settings: Settings, cancel: &AtomicBool) -> Result<Self, String> {
        let opened = Instant::now();
        let handle = Raw(unsafe { (api.create)() });
        if handle.0.is_null() {
            return Err("mpv_create failed".into());
        }
        let play = settings.play.is_some();
        let mut all: Vec<(String, String)> = settings.render.clone();
        let own: &[(&str, &str)] = &[
            ("vo", "libmpv"),
            ("hwdec", &settings.hwdec),
            ("vd-lavc-threads", SOFTWARE_THREADS),
            ("pause", if play { "no" } else { "yes" }),
            ("loop-file", if play { "inf" } else { "no" }),
            ("keep-open", "always"),
            ("idle", "yes"),
            ("aid", "no"),
            ("sid", "no"),
            ("ao", "null"),
            ("audio-display", "no"),
            ("sub-auto", "no"),
            ("audio-file-auto", "no"),
            ("hr-seek", "yes"),
            ("video-sync", "audio"),
            ("hdr-compute-peak", "no"),
            ("osc", "no"),
            ("osd-level", "0"),
            ("ytdl", "no"),
            ("load-scripts", "no"),
            ("load-stats-overlay", "no"),
            ("load-osd-console", "no"),
            ("load-auto-profiles", "no"),
            ("load-select", "no"),
            ("load-positioning", "no"),
            ("load-commands", "no"),
            ("load-context-menu", "no"),
            ("input-default-bindings", "no"),
            ("input-media-keys", "no"),
            ("terminal", "no"),
            ("resume-playback", "no"),
            ("save-position-on-quit", "no"),
        ];
        all.extend(own.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        if !play {
            // A still picture needs no read-ahead: what a seek reads is the one group of pictures it decodes.
            for (k, v) in [("demuxer-readahead-secs", "0"), ("demuxer-max-bytes", "64MiB"), ("demuxer-max-back-bytes", "0"), ("cache", "no"), ("keepaspect", "no")] {
                all.push((k.into(), v.into()));
            }
        }
        all.extend(target(&settings.display, settings.sdr_trc.as_deref()).into_iter().map(|(k, v)| (k.to_string(), v)));
        if let Ok(extra) = std::env::var("FPUI_PREVIEW_EXTRA") {
            all.extend(extra.split(';').filter_map(|kv| kv.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())));
        }
        for (k, v) in &all {
            let (kc, vc) = (cstr(k)?, cstr(v)?);
            let e = unsafe { (api.set_option_string)(handle.0, kc.as_ptr(), vc.as_ptr()) };
            // An option this libmpv does not have (a script it was built without) is not a reason to have no preview.
            if e < 0 {
                eprintln!("[fpui preview] option {k}={v}: {}", api.err(e));
            }
        }
        for carried in &settings.carried {
            carried.set(&api, handle);
        }
        let e = unsafe { (api.initialize)(handle.0) };
        if e < 0 {
            unsafe { (api.terminate_destroy)(handle.0) };
            return Err(format!("mpv_initialize: {}", api.err(e)));
        }
        let initialized = opened.elapsed();

        let shared = Arc::new(Shared {
            base: opened,
            stop: AtomicBool::new(false),
            phase: AtomicU64::new(0),
            error: Mutex::new(String::new()),
            pending: Mutex::new(false),
            cond: Condvar::new(),
            kick: AtomicBool::new(false),
            cb_ns: AtomicU64::new(0),
            want_w: AtomicU32::new(settings.play.map_or(0, |s| s.0)),
            want_h: AtomicU32::new(settings.play.map_or(0, |s| s.1)),
            want_hdr: AtomicBool::new(settings.display.hdr),
            rendered: Mutex::new(Rendered::default()),
            request: Mutex::new(None),
            shots: Mutex::new(Vec::new()),
            shots_cv: Condvar::new(),
            loaded_ns: AtomicU64::new(0),
            failed: AtomicBool::new(false),
            renders: AtomicU64::new(0),
            textures: Mutex::new(Vec::new()),
            gpu: Mutex::new(None),
            on_frame: Mutex::new(None),
            asks: AtomicU64::new(0),
            tuned: AtomicU32::new(0),
            timed: Mutex::new((Vec::new(), Vec::new())),
        });
        let render = {
            let (api, shared, gpu, adapter, luid) = (api.clone(), shared.clone(), settings.gpu.clone(), settings.adapter, settings.luid);
            std::thread::Builder::new().name("mpv-preview-render".into()).spawn(move || render_thread(api, handle, shared, gpu, adapter, luid, play)).unwrap()
        };
        // vo=libmpv needs the render context before a file opens.
        while shared.phase.load(Ordering::Acquire) == 0 && opened.elapsed() < Duration::from_secs(5) && !cancel.load(Ordering::Acquire) {
            std::thread::sleep(Duration::from_millis(1));
        }
        if shared.phase.load(Ordering::Acquire) != 1 {
            shared.stop.store(true, Ordering::Relaxed);
            shared.wake_render();
            let _ = render.join();
            unsafe { (api.terminate_destroy)(handle.0) };
            let e = shared.error.lock().unwrap().clone();
            return Err(if !e.is_empty() {
                e
            } else if cancel.load(Ordering::Acquire) {
                "playback opened another file".into()
            } else {
                "the preview's render context did not start".into()
            });
        }
        let context = opened.elapsed() - initialized;
        let control = {
            let (api, shared, settings) = (api.clone(), shared.clone(), settings.clone());
            std::thread::Builder::new().name("mpv-preview-control".into()).spawn(move || control_thread(api, handle, shared, settings)).unwrap()
        };
        let (c, p) = (CString::new("loadfile").unwrap(), cstr(path)?);
        let args = [c.as_ptr(), p.as_ptr(), std::ptr::null()];
        let e = unsafe { (api.command)(handle.0, args.as_ptr()) };
        let me = Self { api, handle, shared, render: Some(render), control: Some(control), started: (initialized, context), opened };
        if e < 0 {
            let text = me.api.err(e);
            drop(me);
            return Err(format!("loadfile: {text}"));
        }
        Ok(me)
    }

    /// Called on the control thread with every answered hover's picture.
    pub fn on_frame(&self, f: impl FnMut(&Frame) + Send + 'static) {
        *self.shared.on_frame.lock().unwrap() = Some(Box::new(f));
    }

    /// The first frame is in the texture: how long after `open` began. `None`: it did not come.
    pub fn wait_loaded(&self, timeout: Duration) -> Option<Duration> {
        self.wait_loaded_or(timeout, &AtomicBool::new(false))
    }

    /// [`wait_loaded`](Self::wait_loaded), given up as soon as `cancel` is set: the keeper opens a core
    /// outside its lock, and playback opening another file sets it.
    pub fn wait_loaded_or(&self, timeout: Duration, cancel: &AtomicBool) -> Option<Duration> {
        let until = Instant::now() + timeout;
        loop {
            let ns = self.shared.loaded_ns.load(Ordering::Acquire);
            if ns != 0 {
                return Some(Duration::from_nanos(ns));
            }
            if self.shared.failed.load(Ordering::Acquire) || cancel.load(Ordering::Acquire) || Instant::now() > until {
                return None;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// The core's file failed to open or broke off: it answers no further frame.
    pub fn failed(&self) -> bool {
        self.shared.failed.load(Ordering::Acquire)
    }

    /// Stops the core before its owner lets it go: its threads stop decoding and drawing, and a hover
    /// waiting in [`frame`](Self::frame) is answered at once. The keeper's close, so a hover that still
    /// holds the core does not keep its decoder busy while playback opens another file; the handle and
    /// the decoder session go with the last owner.
    pub fn retire(&self) {
        self.shared.stop.store(true, Ordering::Release);
        self.shared.wake_render();
        unsafe { (self.api.wakeup)(self.handle.0) };
        let shots = self.shared.shots.lock().unwrap();
        self.shared.asks.fetch_add(1, Ordering::AcqRel);
        drop(shots);
        self.shared.shots_cv.notify_all();
    }

    /// Asks for the frame at `pos`; the newest request replaces one not yet sent.
    pub fn request(&self, pos: f64) -> u64 {
        let mut request = self.shared.request.lock().unwrap();
        *request = Some((pos, Instant::now()));
        let ask = self.shared.asks.fetch_add(1, Ordering::AcqRel) + 1;
        drop(request);
        self.shared.shots_cv.notify_all();
        unsafe { (self.api.wakeup)(self.handle.0) };
        ask
    }

    /// Asks and waits for the answer. An error when a newer request took this one's place.
    pub fn frame(&self, pos: f64, timeout: Duration) -> Result<Shot, String> {
        if self.shared.stop.load(Ordering::Relaxed) {
            return Err("the preview core was closed".into());
        }
        let before = self.shared.shots.lock().unwrap().len();
        let ask = self.request(pos);
        let mut shots = self.shared.shots.lock().unwrap();
        let until = Instant::now() + timeout;
        loop {
            if let Some(s) = shots[before.min(shots.len())..].iter().rev().find(|s| s.pos == pos) {
                return Ok(s.clone());
            }
            // Under the lock `retire` notifies under: a retire between the check above and `request` is
            // seen here, not after `timeout`.
            if self.shared.stop.load(Ordering::Acquire) {
                return Err("the preview core was closed".into());
            }
            if self.shared.asks.load(Ordering::Acquire) != ask {
                return Err("superseded".into());
            }
            if self.shared.failed.load(Ordering::Acquire) {
                return Err(self.shared.error.lock().unwrap().clone());
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!("no frame at {pos:.3} within {:.1} s", timeout.as_secs_f64()));
            }
            shots = self.shared.shots_cv.wait_timeout(shots, left).unwrap().0;
        }
    }

    pub fn string(&self, name: &str) -> String {
        cstr(name).map(|n| unsafe { get_string(&self.api, self.handle, &n) }).unwrap_or_default()
    }

    pub fn int(&self, name: &str) -> i64 {
        cstr(name).map(|n| unsafe { get_i64(&self.api, self.handle, &n) }).unwrap_or_default()
    }

    pub fn error(&self) -> String {
        self.shared.error.lock().unwrap().clone()
    }

    /// A render option of playback's that changed while the core is open.
    pub fn set(&self, name: &str, value: &str) {
        unsafe { set(&self.api, self.handle, name, value) };
    }

    /// The decoder the timing kept: `Some(true)` hardware, `Some(false)` software, `None` not decided yet.
    pub fn tuned(&self) -> Option<bool> {
        match self.shared.tuned.load(Ordering::Relaxed) {
            0 | 3 => None,
            v => Some(v == 1),
        }
    }

    /// The timing as the keeper's Auto reads it: the decoder kept and its times, still to come, or none.
    pub fn timing(&self) -> crate::preview_verdict::Timing {
        use crate::preview_verdict::Timing;
        match self.shared.tuned.load(Ordering::Acquire) {
            0 => Timing::Pending,
            3 => Timing::Off,
            v => {
                let (hard, soft) = self.shared.timed.lock().unwrap().clone();
                Timing::Done { hardware: v == 1, ms: if v == 1 { hard } else { soft } }
            }
        }
    }

    /// `FPUI_PREVIEW_DUMP=<dir>`: the last render's pixels as a PNG there (a 10-bit texture's high 8 bits).
    pub fn dump(&self, name: &str) {
        let Some(dir) = std::env::var_os("FPUI_PREVIEW_DUMP") else { return };
        if let (Some((tex, _, _)), Some(g)) = (self.last_texture(), self.gpu()) {
            if let Some((px, size)) = probe::rgba(&g, &tex) {
                let _ = image::save_buffer(std::path::Path::new(&dir).join(name), &px, size.0, size.1, image::ExtendedColorType::Rgba8);
            }
        }
    }

    pub fn renders(&self) -> u64 {
        self.shared.renders.load(Ordering::Relaxed)
    }

    /// The device this core draws on.
    pub fn gpu(&self) -> Option<Arc<Gpu>> {
        self.shared.gpu.lock().unwrap().clone()
    }

    /// The texture the last render went into (the core still owns it and may draw into it again), with its size.
    pub fn last_texture(&self) -> Option<(ID3D11Texture2D, (u32, u32), bool)> {
        let r = *self.shared.rendered.lock().unwrap();
        let t = self.shared.textures.lock().unwrap();
        (r.seq > 0).then(|| t.get(r.slot).map(|p| (p.clone(), r.size, r.hdr))).flatten()
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        let t0 = Instant::now();
        self.shared.stop.store(true, Ordering::Relaxed);
        self.shared.wake_render();
        // The render context goes before the handle it was made from.
        if let Some(r) = self.render.take() {
            let _ = r.join();
        }
        unsafe { (self.api.wakeup)(self.handle.0) };
        if let Some(c) = self.control.take() {
            let _ = c.join();
        }
        unsafe { (self.api.terminate_destroy)(self.handle.0) };
        if std::env::var_os("FPUI_PREVIEW_LOG").is_some() {
            eprintln!("[fpui preview] closed in {:.1} ms after {:.1} s", t0.elapsed().as_secs_f64() * 1e3, self.opened.elapsed().as_secs_f64());
        }
    }
}

fn render_thread(api: Arc<Api>, mpv: Raw, shared: Arc<Shared>, given: Option<Arc<Gpu>>, adapter: Option<u32>, luid: Option<LUID>, play: bool) {
    unsafe {
        let gpu = match given {
            Some(g) => g,
            None => match Gpu::new(adapter, luid) {
                Ok(g) => Arc::new(g),
                Err(e) => return shared.fail(format!("D3D11: {e}")),
            },
        };
        *shared.gpu.lock().unwrap() = Some(gpu.clone());
        // The answer's wait for the GPU: a fence signalled after the render, not a query polled under the lock.
        let fence: ID3D11Fence = {
            let mut f: Option<ID3D11Fence> = None;
            match gpu.dev.cast::<ID3D11Device5>().and_then(|d5| d5.CreateFence(0, D3D11_FENCE_FLAG_NONE, &mut f)) {
                Ok(()) if f.is_some() => f.unwrap(),
                e => return shared.fail(format!("CreateFence: {e:?}")),
            }
        };
        let event: HANDLE = match CreateEventW(None, false, false, PCWSTR::null()) {
            Ok(e) => e,
            Err(e) => return shared.fail(format!("CreateEventW: {e}")),
        };
        let api_type = CString::new("d3d11").unwrap();
        let mut init = D3d11Init { device: gpu.dev.as_raw() };
        let mut params = [
            RenderParam { kind: PARAM_API_TYPE, data: api_type.as_ptr() as *mut c_void },
            RenderParam { kind: PARAM_D3D11_INIT_PARAMS, data: (&mut init as *mut D3d11Init).cast() },
            RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
        ];
        let mut ctx: Handle = std::ptr::null_mut();
        let e = {
            let _g = gpu.lock();
            (api.render_create)(&mut ctx, mpv.0, params.as_mut_ptr())
        };
        if e != 0 {
            let _ = CloseHandle(event);
            return shared.fail(format!("mpv_render_context_create (d3d11): {}", api.err(e)));
        }
        (api.render_set_update_callback)(ctx, Some(on_update), Arc::as_ptr(&shared) as *mut c_void);
        shared.phase.store(1, Ordering::Release);

        let mut made = ((0u32, 0u32), false);
        let mut next = 0usize;
        let mut seq = 0u64;
        let mut fenced = 0u64;
        'run: while !shared.stop.load(Ordering::Relaxed) {
            {
                let mut pending = shared.pending.lock().unwrap();
                if !*pending {
                    pending = shared.cond.wait_timeout(pending, Duration::from_millis(100)).unwrap().0;
                }
                if !*pending {
                    continue;
                }
                *pending = false;
            }
            let cb_ns = shared.cb_ns.load(Ordering::Acquire);
            let start_ns = shared.now();
            let flags = {
                let _g = gpu.lock();
                (api.render_update)(ctx)
            };
            let kicked = shared.kick.swap(false, Ordering::AcqRel);
            if flags & UPDATE_FRAME == 0 && !kicked {
                continue;
            }
            let want = ((shared.want_w.load(Ordering::Relaxed), shared.want_h.load(Ordering::Relaxed)), shared.want_hdr.load(Ordering::Relaxed));
            if want.0 .0 == 0 || want.0 .1 == 0 {
                let mut skip: c_int = 1;
                let mut params = [
                    RenderParam { kind: PARAM_SKIP_RENDERING, data: (&mut skip as *mut c_int).cast() },
                    RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
                ];
                let _g = gpu.lock();
                (api.render_render)(ctx, params.as_mut_ptr());
                continue;
            }
            if want != made {
                let ((w, h), hdr) = want;
                let mut ts = Vec::new();
                for _ in 0..2 {
                    match gpu.target(w, h, if hdr { HDR_FORMAT } else { SDR_FORMAT }) {
                        Ok(t) => ts.push(t),
                        Err(e) => {
                            // Through the teardown below: the callback, the render context and the event go.
                            shared.fail(format!("the preview's texture: {e}"));
                            break 'run;
                        }
                    }
                }
                // mpv keeps no reference to a target texture after a render returns (render_d3d11.h).
                *shared.textures.lock().unwrap() = ts;
                made = want;
                next = 0;
            }
            let i = next;
            next = (next + 1) % 2;
            let tex = shared.textures.lock().unwrap()[i].clone();
            // Whether mpv draws a frame decoded since or the one it had (render.h's frame info): taken
            // just before the render takes the frame in.
            let mut info = FrameInfo::default();
            let redraw = (api.render_get_info)(ctx, RenderParam { kind: PARAM_NEXT_FRAME_INFO, data: (&mut info as *mut FrameInfo).cast() }) >= 0
                && (info.flags & INFO_PRESENT == 0 || info.flags & INFO_REDRAW != 0);
            let mut fbo = D3d11Fbo { tex: tex.as_raw() };
            let mut block: c_int = 0;
            let mut params = [
                RenderParam { kind: PARAM_D3D11_FBO, data: (&mut fbo as *mut D3d11Fbo).cast() },
                RenderParam { kind: PARAM_BLOCK_FOR_TARGET_TIME, data: (&mut block as *mut c_int).cast() },
                RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
            ];
            let e = {
                let _g = gpu.lock();
                let e = (api.render_render)(ctx, params.as_mut_ptr());
                if e == 0 && !play {
                    fenced += 1;
                    let _ = gpu.ctx4.Signal(&fence, fenced);
                    gpu.ctx.Flush();
                }
                e
            };
            if e != 0 {
                eprintln!("[fpui preview] render: {}", api.err(e));
                continue;
            }
            // The preview's answer is a picture that is there: wait for the GPU. Playback's stand-in does not.
            // The event is one for every value: a render that timed out leaves its registration behind,
            // and its late signal wakes this wait too. Only the fence's own value says this one is done.
            if !play && fence.GetCompletedValue() < fenced {
                let until = Instant::now() + Duration::from_secs(2);
                let mut done = fence.SetEventOnCompletion(fenced, event).is_ok();
                while done && fence.GetCompletedValue() < fenced {
                    let left = until.saturating_duration_since(Instant::now()).as_millis() as u32;
                    done = left > 0 && WaitForSingleObject(event, left) == WAIT_OBJECT_0;
                }
                if !done {
                    // Not an answer: the hover waits, then is the page's to answer another way.
                    eprintln!("[fpui preview] the GPU did not finish a frame within 2 s");
                    continue;
                }
            }
            seq += 1;
            shared.renders.store(seq, Ordering::Relaxed);
            *shared.rendered.lock().unwrap() = Rendered { seq, cb_ns, start_ns, done_ns: shared.now(), slot: i, size: made.0, hdr: made.1, redraw };
            if !play {
                (api.wakeup)(mpv.0);
            }
        }
        (api.render_set_update_callback)(ctx, None, std::ptr::null_mut());
        {
            // libplacebo's teardown clears the immediate context's state: nobody else may be drawing.
            let _g = gpu.lock();
            (api.render_free)(ctx);
        }
        shared.textures.lock().unwrap().clear();
        let _ = CloseHandle(event);
    }
}

/// Numbers the seeks' command replies ([`Fence`]).
static SEEKS: AtomicU64 = AtomicU64::new(0);
/// A fence not lifted within this is lifted anyway (a seek mpv took in and never started).
const FENCE_WITHIN: Duration = Duration::from_secs(2);

/// Which `playback-restart` can be the newest seek's. Without this, one that was an earlier seek's or a
/// decoder timing step's, read after the hover's seek was sent, looked like the hover's own: `time-pos`
/// already answers the new target while no frame of it is shown (mpv's placeholder), so the "close to the
/// request" test passed, and a hover that came during the decoder timing was answered with the timing's
/// picture (measured on a 10 s GOP: two of eight hovers showed another position's frame, 18.933 for 54.078).
///
/// The seek is sent with `mpv_command_async`; its reply is queued as mpv takes the command in, so a restart
/// read before it was queued before the seek existed. That is not enough: a seek under way can finish in the
/// same turn of mpv's loop that takes the next one in, and its restart comes after the reply. So the fence
/// stays up until the first `seek` event after the reply: mpv sends one as it starts carrying a seek out, a
/// seek it took in and had not started is replaced rather than carried out, and a seek it started sent its
/// event before the reply. Every restart before that event is an earlier one's.
#[derive(Default)]
struct Fence {
    /// The newest seek's reply, until it is read.
    reply: u64,
    /// The reply is read; its `seek` event is still to come.
    start: bool,
    at: Option<Instant>,
}

impl Fence {
    fn up(&mut self) -> bool {
        if (self.reply != 0 || self.start) && self.at.is_some_and(|t| t.elapsed() > FENCE_WITHIN) {
            *self = Fence::default();
        }
        self.reply != 0 || self.start
    }
}

/// `seek <pos> absolute+exact`: what a click on the seekbar is (see [`Fence`]).
unsafe fn seek(api: &Api, mpv: Raw, fence: &mut Fence, pos: f64) -> bool {
    let text = CString::new(format!("{pos:.6}")).unwrap();
    let args = [c"seek".as_ptr(), text.as_ptr(), c"absolute+exact".as_ptr(), std::ptr::null()];
    let id = SEEKS.fetch_add(1, Ordering::Relaxed) + 1;
    let e = (api.command_async)(mpv.0, id, args.as_ptr());
    if e < 0 {
        eprintln!("[fpui preview] seek {pos:.3}: {}", api.err(e));
    } else {
        *fence = Fence { reply: id, start: false, at: Some(Instant::now()) };
    }
    e >= 0
}

/// The timing's `i`th position around the answered hover at `pos`.
fn tune_pos(pos: f64, i: usize, duration: f64) -> f64 {
    let at = pos + TUNE_AT[i];
    if duration > 0.0 && at > duration - 0.2 { (pos - TUNE_AT[i]).max(0.0) } else { at }
}

/// A seek sent to mpv and not yet answered.
struct Flight {
    pos: f64,
    asked: Instant,
    sent: Instant,
    /// `playback-restart` for it: when it was read, the frame's time, and whether a render was forced.
    restart: Option<(Instant, f64, Option<Instant>)>,
    /// Seeks sent since the last `playback-restart`: with one, that event is this seek's.
    outstanding: u32,
    /// Not a hover: a step of the decoder timing.
    step: Option<Step>,
}

/// Which decoder answers a hover sooner is the machine's and the file's to say (measured on Apple
/// silicon: VideoToolbox three to four times ahead of software on 4K HEVC, behind it on 1080p H.264
/// and far behind on 4K60 VP9; on an RTX 5080 d3d11va was ahead on every kind measured, 1080p H.264
/// included, by 2x to 15x). So once, after the first answered hover and with the cursor at rest,
/// the same positions are sought with the hardware decoder and then with the software one, and the
/// faster is kept, for this core and for the next of the file's kind. Several positions
/// ([`TUNE_AT`]), because next to a keyframe either decoder has one or two frames to decode and the
/// difference between them is not the one a hover deep in a group of pictures meets. A hover that
/// comes meanwhile is answered by whichever decoder is set, and the timing starts over after it.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Step {
    /// Back on the hardware decoder after an interrupted timing (mpv seeks to its frame by itself).
    Rearm,
    /// The positions of [`TUNE_AT`], hardware.
    Hard(usize),
    /// `hwdec=no`: mpv makes the decoder anew and seeks to its frame.
    Soften,
    /// The same positions, software.
    Soft(usize),
    /// The verdict applied (`hwdec` set one way or the other); nothing more to time.
    Settle,
}

/// The timing's positions, in seconds from the answered hover (before it at the file's end).
const TUNE_AT: [f64; 3] = [0.0, 0.83, 1.71];
/// A hover must be this long answered before the timing takes the core.
const TUNE_REST: Duration = Duration::from_millis(150);
/// Software is kept when it takes less than this share of the hardware decoder's time.
const SOFT_WINS_BELOW: f64 = 0.85;
/// The timing gives up after this many starts cut short by hovers.
const TUNE_TRIES: u32 = 4;

/// What the timing found, by the kind of file (codec, size, rate): `true` is hardware.
static VERDICTS: Mutex<Vec<(String, bool)>> = Mutex::new(Vec::new());

fn control_thread(api: Arc<Api>, mpv: Raw, shared: Arc<Shared>, settings: Settings) {
    let play = settings.play.is_some();
    let mut loaded = false;
    // Opening is the first flight: its answer is the first frame.
    let mut flight = Some(Flight { pos: 0.0, asked: shared.base, sent: shared.base, restart: None, outstanding: 1, step: None });
    let mut hwdec = String::new();
    // The decoder timing: the file's kind, whether there is anything left to decide, whether `hwdec` is
    // `no` by our hand, the hardware decoder's time, the last answered hover, and the starts so far.
    let mut kind = String::new();
    let mut tuning = settings.tune && !play && settings.hwdec != "no";
    let mut softened = false;
    // A kind of file known to be faster in software: `hwdec=no` once the first frame is answered.
    let mut soften_known = false;
    let mut duration = 0.0f64;
    let (mut hard, mut soft) = (Duration::ZERO, Duration::ZERO);
    let mut answered: Option<(f64, Instant)> = None;
    let mut tries = 0u32;
    // Up while a restart cannot be the newest seek's ([`Fence`]).
    let mut fence = Fence::default();
    // The timing's times, for the keeper (`Shared::timed`).
    let (mut hard_ms, mut soft_ms) = (Vec::<f64>::new(), Vec::<f64>::new());
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    if !tuning {
        shared.tuned.store(3, Ordering::Release);
    }
    unsafe {
        loop {
            let event = &*(api.wait_event)(mpv.0, if flight.is_some() { 0.01 } else { 0.25 });
            if shared.stop.load(Ordering::Relaxed) || event.event_id == 1 {
                break;
            }
            match event.event_id {
                // COMMAND_REPLY: the newest seek is in mpv's hands; its start is the next `seek` event.
                5 if fence.reply != 0 && event.reply_userdata == fence.reply => {
                    fence.reply = 0;
                    fence.start = true;
                }
                // SEEK after the reply: the newest seek has started; restarts from here on may be its.
                20 if fence.reply == 0 && fence.start => fence.start = false,
                // PLAYBACK_RESTART before the newest seek started: an earlier one's.
                21 if loaded && fence.up() => {
                    if let Some(f) = &mut flight {
                        f.outstanding = f.outstanding.saturating_sub(1).max(1);
                    }
                }
                // END_FILE with an error: the file did not open.
                7 => {
                    let end = &*(event.data as *const MpvEventEndFile);
                    if end.reason == 4 {
                        shared.fail(format!("the preview core could not open the file: {}", api.err(end.error)));
                    }
                }
                // PLAYBACK_RESTART
                21 => {
                    let now = Instant::now();
                    let pts = get_f64(&api, mpv, c"time-pos").unwrap_or(f64::NAN);
                    hwdec = get_string(&api, mpv, c"hwdec-current");
                    if !loaded {
                        loaded = true;
                        // The picture's shape.
                        if !play {
                            let (mut w, mut h) = (get_i64(&api, mpv, c"video-out-params/dw").max(1) as f64, get_i64(&api, mpv, c"video-out-params/dh").max(1) as f64);
                            if get_i64(&api, mpv, c"video-out-params/rotate").rem_euclid(180) == 90 {
                                std::mem::swap(&mut w, &mut h);
                            }
                            let pw = (settings.width.max(16) as f64).min(w);
                            shared.want_w.store(pw.round() as u32, Ordering::Relaxed);
                            shared.want_h.store((pw * h / w).round().max(2.0) as u32, Ordering::Relaxed);
                        }
                        // The frame's update came while there was nothing to draw into: draw it now.
                        shared.kick.store(true, Ordering::Release);
                        shared.wake_render();
                        if let Some(f) = &mut flight {
                            f.restart = Some((now, pts, Some(now)));
                        }
                        duration = get_f64(&api, mpv, c"duration").unwrap_or(0.0);
                        // Software from the start, or a kind of file already timed: nothing to decide.
                        if tuning {
                            kind = format!(
                                "{} {}x{} {:.0}",
                                get_string(&api, mpv, c"video-format"),
                                get_i64(&api, mpv, c"video-params/w"),
                                get_i64(&api, mpv, c"video-params/h"),
                                get_f64(&api, mpv, c"container-fps").unwrap_or(0.0)
                            );
                            let known = VERDICTS.lock().unwrap().iter().find(|(k, _)| *k == kind).map(|(_, hw)| *hw);
                            if hwdec.is_empty() || hwdec == "no" {
                                tuning = false;
                                shared.tuned.store(3, Ordering::Release);
                            } else if let Some(hw) = known {
                                tuning = false;
                                shared.tuned.store(if hw { 1 } else { 2 }, Ordering::Relaxed);
                                soften_known = !hw;
                            }
                        }
                    } else if let Some(f) = &mut flight {
                        if f.outstanding <= 1 || (pts - f.pos).abs() < 1.0 {
                            f.restart = Some((now, pts, None));
                        } else {
                            // An earlier seek's: this one's event is still to come.
                            f.outstanding = 1;
                        }
                    }
                }
                _ => {}
            }
            if play || !loaded {
                if play && loaded {
                    flight = None;
                    if shared.loaded_ns.load(Ordering::Relaxed) == 0 && shared.rendered.lock().unwrap().seq > 0 {
                        shared.loaded_ns.store(shared.now(), Ordering::Release);
                    }
                }
                continue;
            }
            // The newest hover goes to mpv at once; a seek under way is superseded there.
            if let Some((pos, asked)) = shared.request.lock().unwrap().take() {
                let sent = Instant::now();
                if seek(&api, mpv, &mut fence, pos) {
                    let outstanding = flight.as_ref().map_or(0, |f| if f.restart.is_some() { 0 } else { f.outstanding }) + 1;
                    flight = Some(Flight { pos, asked, sent, restart: None, outstanding, step: None });
                }
            }
            // The cursor rests on an answered hover: the next step of the decoder timing.
            if flight.is_none() {
                let now = Instant::now();
                let own = |step| Some(Flight { pos: answered.map_or(0.0, |a| a.0), asked: now, sent: now, restart: None, outstanding: 1, step: Some(step) });
                if soften_known {
                    // The change is a seek of mpv's own, to the frame it shows.
                    soften_known = false;
                    softened = true;
                    set(&api, mpv, "hwdec", "no");
                    flight = own(Step::Settle);
                } else if tuning && tries < TUNE_TRIES && answered.is_some_and(|(_, at)| at.elapsed() >= TUNE_REST) {
                    tries += 1;
                    if softened {
                        softened = false;
                        set(&api, mpv, "hwdec", &settings.hwdec);
                        flight = own(Step::Rearm);
                    } else if let Some((pos, _)) = answered {
                        hard = Duration::ZERO;
                        hard_ms.clear();
                        if seek(&api, mpv, &mut fence, tune_pos(pos, 0, duration)) {
                            flight = own(Step::Hard(0));
                        }
                    }
                } else if tuning && tries >= TUNE_TRIES {
                    tuning = false;
                    shared.tuned.store(3, Ordering::Release);
                    // The last start was cut short in its software half: without a verdict the core stays on
                    // the decoder it was set up with (measured: a 10 s GOP with hovers 3 s apart was left on
                    // software for good, 680-1370 ms a hover instead of 150-260).
                    if softened {
                        softened = false;
                        set(&api, mpv, "hwdec", &settings.hwdec);
                        flight = own(Step::Settle);
                    }
                }
            }
            let Some(f) = &mut flight else { continue };
            match &mut f.restart {
                None => {
                    // Superseded seeks share one event, and its frame time may be far from this request's
                    // (the end of the file): once the core says it is not seeking, what it shows is the answer.
                    // Unless `time-pos` is the request itself: mpv's placeholder while no frame of the seek is
                    // shown, which is what it says while it makes a decoder anew (the decoder timing's switch),
                    // `seeking` false meanwhile (measured: a 10 s GOP's hover answered with the timing's picture).
                    // A request on a frame's very start says the same, so after `POLL_GIVE` it is taken as it is.
                    if !fence.up() && f.sent.elapsed() > POLL_AFTER && f.outstanding > 1 && get_flag(&api, mpv, c"seeking") == Some(false) {
                        let pts = get_f64(&api, mpv, c"time-pos").unwrap_or(f64::NAN);
                        if (pts - f.pos).abs() > 1e-6 || f.sent.elapsed() > POLL_GIVE {
                            f.restart = Some((Instant::now(), pts, None));
                        }
                    }
                }
                Some((read, pts, forced)) => {
                    let r = *shared.rendered.lock().unwrap();
                    // A redraw of the old picture can land as close to the event as the new frame does.
                    let fresh = r.seq > 0 && !r.redraw && r.cb_ns + SETTLE.as_nanos() as u64 >= shared.ns(*read);
                    let by_force = forced.is_some_and(|at| r.seq > 0 && r.start_ns >= shared.ns(at));
                    if fresh || by_force {
                        let done = shared.base + Duration::from_nanos(r.done_ns);
                        let shot = Shot {
                            pos: f.pos,
                            pts: *pts,
                            took: done.saturating_duration_since(f.asked),
                            seek: read.saturating_duration_since(f.sent),
                            size: r.size,
                            hdr: r.hdr,
                            hwdec: hwdec.clone(),
                        };
                        let step = f.step;
                        flight = None;
                        let now = Instant::now();
                        let own = |pos: f64, step| Some(Flight { pos, asked: now, sent: now, restart: None, outstanding: 1, step: Some(step) });
                        match step {
                            None if shared.loaded_ns.load(Ordering::Relaxed) == 0 => shared.loaded_ns.store(r.done_ns.max(1), Ordering::Release),
                            None => {
                                // The answer's picture to whoever shows it, before the answer itself.
                                let texture = shared.textures.lock().unwrap().get(r.slot).cloned();
                                let gpu = shared.gpu.lock().unwrap().clone();
                                if let (Some(f), Some(texture), Some(gpu)) = (shared.on_frame.lock().unwrap().as_mut(), texture, gpu) {
                                    f(&Frame { texture: &texture, gpu: &gpu, size: r.size, hdr: r.hdr });
                                }
                                answered = Some((shot.pos, now));
                                shared.shots.lock().unwrap().push(shot);
                                shared.shots_cv.notify_all();
                            }
                            Some(Step::Rearm) | Some(Step::Soften) => {
                                // The decoder is the other one now: the positions, for its time.
                                let hw = step == Some(Step::Rearm);
                                if hw {
                                    hard = Duration::ZERO;
                                    hard_ms.clear();
                                } else {
                                    soft = Duration::ZERO;
                                    soft_ms.clear();
                                }
                                if seek(&api, mpv, &mut fence, tune_pos(shot.pos, 0, duration)) {
                                    flight = own(shot.pos, if hw { Step::Hard(0) } else { Step::Soft(0) });
                                }
                            }
                            Some(Step::Hard(_)) if shot.hwdec.is_empty() || shot.hwdec == "no" => {
                                tuning = false;
                                shared.tuned.store(3, Ordering::Release);
                            }
                            Some(Step::Hard(i)) => {
                                hard += shot.seek;
                                hard_ms.push(ms(shot.took));
                                if i + 1 < TUNE_AT.len() {
                                    if seek(&api, mpv, &mut fence, tune_pos(shot.pos, i + 1, duration)) {
                                        flight = own(shot.pos, Step::Hard(i + 1));
                                    }
                                } else {
                                    softened = true;
                                    set(&api, mpv, "hwdec", "no");
                                    flight = own(shot.pos, Step::Soften);
                                }
                            }
                            Some(Step::Soft(i)) if i + 1 < TUNE_AT.len() => {
                                soft += shot.seek;
                                soft_ms.push(ms(shot.took));
                                if seek(&api, mpv, &mut fence, tune_pos(shot.pos, i + 1, duration)) {
                                    flight = own(shot.pos, Step::Soft(i + 1));
                                }
                            }
                            Some(Step::Soft(_)) => {
                                soft += shot.seek;
                                soft_ms.push(ms(shot.took));
                                let soft_wins = soft.as_secs_f64() < hard.as_secs_f64() * SOFT_WINS_BELOW;
                                tuning = false;
                                *shared.timed.lock().unwrap() = (hard_ms.clone(), soft_ms.clone());
                                shared.tuned.store(if soft_wins { 2 } else { 1 }, Ordering::Release);
                                let mut verdicts = VERDICTS.lock().unwrap();
                                verdicts.retain(|(k, _)| *k != kind);
                                verdicts.push((kind.clone(), !soft_wins));
                                drop(verdicts);
                                if std::env::var_os("FPUI_PREVIEW_LOG").is_some() {
                                    eprintln!("[fpui preview] {kind}: hardware {:.1} ms, software {:.1} ms over {} seeks from {:.3}", hard.as_secs_f64() * 1e3, soft.as_secs_f64() * 1e3, TUNE_AT.len(), shot.pos);
                                }
                                if !soft_wins {
                                    softened = false;
                                    set(&api, mpv, "hwdec", &settings.hwdec);
                                    flight = own(shot.pos, Step::Settle);
                                }
                            }
                            Some(Step::Settle) => {}
                        }
                    } else if forced.is_none() && read.elapsed() > FORCE_AFTER {
                        *forced = Some(Instant::now());
                        shared.kick.store(true, Ordering::Release);
                        shared.wake_render();
                    }
                }
            }
        }
    }
}

// ---- the selftest --------------------------------------------------------------------------------

mod probe {
    use super::*;

    #[repr(C)]
    #[derive(Default)]
    struct Counters {
        cb: u32,
        page_faults: u32,
        peak_working_set: usize,
        working_set: usize,
        quota_peak_paged: usize,
        quota_paged: usize,
        quota_peak_nonpaged: usize,
        quota_nonpaged: usize,
        pagefile: usize,
        peak_pagefile: usize,
        private: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn K32GetProcessMemoryInfo(process: isize, counters: *mut Counters, cb: u32) -> i32;
        fn GetCurrentProcess() -> isize;
    }

    /// This process's private bytes, and its use of the device's adapter (local, non-local), in MiB.
    pub fn memory(gpu: &Gpu) -> (f64, f64, f64) {
        let mut c = Counters { cb: std::mem::size_of::<Counters>() as u32, ..Default::default() };
        let private = if unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) } != 0 { c.private as f64 / 1048576.0 } else { -1.0 };
        let (local, nonlocal) = gpu.video_memory();
        (private, local, nonlocal)
    }

    /// A texture's pixels as RGBA8 (a 10-bit texture loses its low bits: enough to look at).
    pub fn rgba(gpu: &Gpu, tex: &ID3D11Texture2D) -> Option<(Vec<u8>, (u32, u32))> {
        let (mut raw, size, format) = gpu.read(tex, &mut None).ok()?;
        if format == HDR_FORMAT {
            for px in raw.as_chunks_mut::<4>().0 {
                let v = u32::from_le_bytes([px[0], px[1], px[2], px[3]]);
                px.copy_from_slice(&[(v >> 2) as u8, (v >> 12) as u8, (v >> 22) as u8, 255]);
            }
        } else {
            for px in raw.as_chunks_mut::<4>().0 {
                px[3] = 255;
            }
        }
        Some((raw, size))
    }

    /// The adapters DXGI enumerates, in its order.
    pub fn adapters() -> Vec<String> {
        let mut out = Vec::new();
        unsafe {
            let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
            let mut i = 0;
            while let Ok(a) = factory.EnumAdapters1(i) {
                if let Ok(d) = a.GetDesc1() {
                    let name = String::from_utf16_lossy(&d.Description).trim_end_matches('\0').to_string();
                    let software = d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0;
                    out.push(format!(
                        "{i}: {name} (dedicated {} MiB, shared {} MiB{}, vendor {:04x})",
                        d.DedicatedVideoMemory / 1048576,
                        d.SharedSystemMemory / 1048576,
                        if software { ", software" } else { "" },
                        d.VendorId
                    ));
                }
                i += 1;
            }
        }
        out
    }

    /// The display of the adapter's first output that has one: whether Windows drives it in HDR, and its peak.
    pub fn display(adapter: u32) -> Option<(bool, f64)> {
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
            let a = factory.EnumAdapters1(adapter).ok()?;
            let o = a.EnumOutputs(0).ok()?.cast::<IDXGIOutput6>().ok()?;
            let d = o.GetDesc1().ok()?;
            Some((d.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020, d.MaxLuminance as f64))
        }
    }
}

fn stats(ms: &mut [f64]) -> (f64, f64, f64) {
    ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
    if ms.is_empty() {
        return (0.0, 0.0, 0.0);
    }
    let median = if ms.len() % 2 == 1 { ms[ms.len() / 2] } else { (ms[ms.len() / 2 - 1] + ms[ms.len() / 2]) / 2.0 };
    (median, ms[ms.len() - 1], ms[0])
}

/// The hover positions of a run, as fractions of the duration: spread over the file, none on a
/// keyframe by construction (the clips' keyframes are on whole seconds), in an order that jumps.
const HOVERS: [f64; 12] = [0.1371, 0.5129, 0.8713, 0.0457, 0.6642, 0.3018, 0.9471, 0.4236, 0.7754, 0.2189, 0.5893, 0.0911];

/// `frameplayer --preview-selftest OUT_DIR [switches] FILE…`: the preview core on real files, no window.
///   --hwdec=VALUE     the preview core's `hwdec` (default auto-safe)
///   --width=N         the preview's width in pixels (default 480)
///   --playback        a second core plays the same file at 3840x2160 meanwhile (playback's stand-in)
///   --shared          both on one D3D11 device (its immediate context locked), not one each
///   --sessions=N      open N preview cores on the file at once and report each one's decoder
///   --readback        time copying the stand-in's 3840x2160 frame out (needs --playback)
///   --before          the same hovers through thumbs.rs (`thumb_get` exact), for the comparison
///   --cycles=N        open a core, take a frame and close it N times, with the memory after each
///   --tune            the core times the hardware decoder against the software one and keeps the faster
/// Windows only:
///   --adapter=N       every device on DXGI's adapter N (default 0); the adapters are listed at the start
///   --display=hdr|sdr the display the preview is for (default: what DXGI says of the adapter's first output)
///   --white=N         SDR white in nits on an HDR display (default 203; playback reads Windows' own)
///   --peak=N          the display's peak in nits (default DXGI's, else 1000)
pub fn selftest(dll: &str, args: &[String]) -> i32 {
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    let (switches, rest): (Vec<&String>, Vec<&String>) = args.iter().partition(|a| a.starts_with("--"));
    let Some((out, files)) = rest.split_first() else {
        eprintln!("usage: frameplayer --preview-selftest OUT_DIR [--hwdec=V] [--width=N] [--playback] [--shared] [--sessions=N] [--readback] [--before] [--cycles=N] [--tune] [--adapter=N] [--display=hdr|sdr] [--white=N] [--peak=N] FILE…");
        return 2;
    };
    let value = |name: &str| switches.iter().find_map(|s| s.strip_prefix(name).and_then(|r| r.strip_prefix('=')).map(str::to_string));
    let has = |name: &str| switches.iter().any(|s| s.as_str() == name);
    let hwdec = value("--hwdec").unwrap_or_else(|| "auto-safe".into());
    let width: u32 = value("--width").and_then(|v| v.parse().ok()).unwrap_or(480);
    let sessions: usize = value("--sessions").and_then(|v| v.parse().ok()).unwrap_or(0);
    let cycles: usize = value("--cycles").and_then(|v| v.parse().ok()).unwrap_or(0);
    let adapter: u32 = value("--adapter").and_then(|v| v.parse().ok()).unwrap_or(0);
    let (playback, shared, readback, before, tune) = (has("--playback"), has("--shared"), has("--readback"), has("--before"), has("--tune"));
    let out = std::path::PathBuf::from(out);
    let _ = std::fs::create_dir_all(&out);
    for a in probe::adapters() {
        println!("adapter {a}");
    }
    let seen = probe::display(adapter);
    let display = Display {
        hdr: value("--display").map_or(seen.is_some_and(|d| d.0), |v| v == "hdr"),
        white: value("--white").and_then(|v| v.parse().ok()).unwrap_or(203.0),
        peak: value("--peak").and_then(|v| v.parse().ok()).or(seen.map(|d| d.1).filter(|p| *p >= 203.0)).unwrap_or(1000.0),
    };
    println!("display {display:?} (DXGI says {seen:?})");
    let api = match Api::load(dll) {
        Ok(api) => Arc::new(api),
        Err(e) => {
            eprintln!("{e}");
            return 1;
        }
    };
    if before {
        crate::thumbs::init();
    }
    // The device memory is read on, and for --shared the one device of both cores.
    let probe_gpu = match Gpu::new(Some(adapter), None) {
        Ok(g) => Arc::new(g),
        Err(e) => {
            eprintln!("D3D11: {e}");
            return 1;
        }
    };
    let mut failed = false;
    for (n, file) in files.iter().enumerate() {
        let path = std::fs::canonicalize(file).map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string()).unwrap_or_else(|_| file.to_string());
        let name = std::path::Path::new(&path).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        println!("== {name}  (hwdec {hwdec}, width {width}, playback {playback}, shared device {shared}, adapter {adapter}: {})", probe_gpu.name);
        let gpu = shared.then(|| probe_gpu.clone());
        let m0 = probe::memory(&probe_gpu);
        let base = Settings {
            hwdec: "auto-safe".into(),
            render: Vec::new(),
            width,
            display,
            sdr_trc: None,
            gpu: gpu.clone(),
            adapter: Some(adapter),
            luid: None,
            play: None,
            tune: false,
            carried: Vec::new(),
        };
        // Playback's stand-in: plays the file at 3840x2160, hardware decoding as the player asks for it.
        let stand_in = if playback {
            match Preview::open(api.clone(), &path, Settings { play: Some((3840, 2160)), ..base.clone() }) {
                Ok(p) => {
                    let loaded = p.wait_loaded(Duration::from_secs(20));
                    std::thread::sleep(Duration::from_secs(4));
                    println!("   playback stand-in: first frame {:.0} ms, decoder '{}', {} frames in 4 s", loaded.map_or(-1.0, ms), p.string("hwdec-current"), p.renders());
                    Some(p)
                }
                Err(e) => {
                    eprintln!("   playback stand-in: {e}");
                    failed = true;
                    None
                }
            }
        } else {
            None
        };
        let m1 = probe::memory(&probe_gpu);
        if playback {
            println!("   memory with playback alone: private {:.0} MiB, GPU local {:.0} MiB, GPU non-local {:.0} MiB (before: {:.0} / {:.0} / {:.0})", m1.0, m1.1, m1.2, m0.0, m0.1, m0.2);
        }

        // The preview core's start.
        let t0 = Instant::now();
        let preview = match Preview::open(api.clone(), &path, Settings { hwdec: hwdec.clone(), tune, ..base.clone() }) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("   preview core: {e}");
                failed = true;
                continue;
            }
        };
        let open = t0.elapsed();
        let Some(loaded) = preview.wait_loaded(Duration::from_secs(20)) else {
            eprintln!("   preview core: no first frame ({})", preview.error());
            failed = true;
            continue;
        };
        let decoder = preview.string("hwdec-current");
        let duration: f64 = preview.string("duration").parse().unwrap_or(0.0);
        println!(
            "   preview core start: mpv_create+initialize {:.1} ms, render context {:.1} ms, open() {:.1} ms, first frame at {:.1} ms; decoder '{decoder}', {} {}, duration {duration:.1} s",
            ms(preview.started.0), ms(preview.started.1), ms(open), ms(loaded), preview.string("video-format"), preview.string("video-params/pixelformat"),
        );
        std::thread::sleep(Duration::from_millis(500));
        let m2 = probe::memory(&probe_gpu);

        // The decoder timing, as in the player: after the first answered hover, with the cursor at rest.
        if tune {
            let first = preview.frame(duration * 0.5, Duration::from_secs(20)).map(|s| ms(s.took)).unwrap_or(-1.0);
            let t = Instant::now();
            while preview.tuned().is_none() && t.elapsed() < Duration::from_secs(20) {
                std::thread::sleep(Duration::from_millis(10));
            }
            std::thread::sleep(Duration::from_millis(400));
            println!(
                "   decoder timing: first hover {first:.1} ms, then {:.0} ms to a verdict: {}",
                ms(t.elapsed()) - 400.0,
                match preview.tuned() {
                    Some(true) => "hardware",
                    Some(false) => "software",
                    None => "none (hardware was not in use)",
                }
            );
        }

        // Hovers, one at a time, each a rest of the cursor.
        let drops = |p: &Preview| p.int("frame-drop-count") + p.int("decoder-frame-drop-count");
        let frames_before = stand_in.as_ref().map(|p| (p.renders(), Instant::now(), drops(p)));
        let (mut took, mut seek) = (Vec::new(), Vec::new());
        for (i, f) in HOVERS.iter().enumerate() {
            let pos = duration * f;
            match preview.frame(pos, Duration::from_secs(20)) {
                Ok(s) => {
                    println!("   hover {pos:7.3}: {:7.1} ms (seek+decode {:6.1}) frame {:.3} {}x{} {} decoder '{}'", ms(s.took), ms(s.seek), s.pts, s.size.0, s.size.1, if s.hdr { "PQ" } else { "SDR" }, s.hwdec);
                    took.push(ms(s.took));
                    seek.push(ms(s.seek));
                    if i < 3 {
                        if let (Some((tex, _, _)), Some(g)) = (preview.last_texture(), preview.gpu()) {
                            if let Some((px, size)) = probe::rgba(&g, &tex) {
                                let _ = image::save_buffer(out.join(format!("f{n}-{}-{pos:.2}.png", if hwdec == "no" { "sw" } else { "hw" })), &px, size.0, size.1, image::ExtendedColorType::Rgba8);
                            }
                        }
                    }
                }
                Err(e) => {
                    println!("   hover {pos:7.3}: {e}");
                    failed = true;
                }
            }
            std::thread::sleep(Duration::from_millis(120));
        }
        let (median, worst, best) = stats(&mut took);
        let (seek_median, seek_worst, _) = stats(&mut seek);
        println!("   AFTER  exact frame: median {median:.1} ms, worst {worst:.1} ms, best {best:.1} ms over {} hovers (seek+decode median {seek_median:.1}, worst {seek_worst:.1})", took.len());
        if let (Some(p), Some((n0, t, d0))) = (&stand_in, frames_before) {
            println!(
                "   playback stand-in during the hovers: {:.1} frames/s, {} frames dropped, decoder '{}'",
                (p.renders() - n0) as f64 / t.elapsed().as_secs_f64(),
                drops(p) - d0,
                p.string("hwdec-current")
            );
        }
        let m3 = probe::memory(&probe_gpu);
        println!(
            "   memory, preview core added: after its first frame private {:+.0} MiB, GPU local {:+.0} MiB, GPU non-local {:+.0} MiB; after the hovers {:+.0} / {:+.0} / {:+.0}",
            m2.0 - m1.0, m2.1 - m1.1, m2.2 - m1.2, m3.0 - m1.0, m3.1 - m1.1, m3.2 - m1.2
        );

        // Rapid hovers: each replaces the one before it; only the last has to be answered.
        let t = Instant::now();
        for f in [0.2, 0.25, 0.3, 0.35, 0.4] {
            preview.request(duration * f);
            std::thread::sleep(Duration::from_millis(15));
        }
        match preview.frame(duration * 0.45, Duration::from_secs(20)) {
            Ok(s) => println!("   six hovers 15 ms apart: the last answered {:.1} ms after the first was asked (frame {:.3})", ms(t.elapsed()), s.pts),
            Err(e) => {
                println!("   six hovers 15 ms apart: {e}");
                failed = true;
            }
        }

        // How many decoders at once.
        if sessions > 0 {
            let mut cores = Vec::new();
            for i in 0..sessions {
                match Preview::open(api.clone(), &path, Settings { hwdec: hwdec.clone(), ..base.clone() }) {
                    Ok(p) => {
                        let ok = p.wait_loaded(Duration::from_secs(20)).is_some();
                        let shot = p.frame(duration * HOVERS[i % HOVERS.len()], Duration::from_secs(20)).map(|s| ms(s.took)).unwrap_or(-1.0);
                        println!("   session {:2}: loaded {ok}, decoder '{}', hover {shot:.1} ms", i + 2 + playback as usize, p.string("hwdec-current"));
                        cores.push(p);
                    }
                    Err(e) => {
                        println!("   session {:2}: {e}", i + 2 + playback as usize);
                        break;
                    }
                }
            }
            let m = probe::memory(&probe_gpu);
            println!("   memory with {} more cores: private {:+.0} MiB, GPU local {:+.0} MiB, GPU non-local {:+.0} MiB", cores.len(), m.0 - m3.0, m.1 - m3.1, m.2 - m3.2);
            if let Some(p) = &stand_in {
                let d0 = frames_before.map_or(0, |f| f.2);
                println!("   playback stand-in's decoder now: '{}', {} frames dropped since the hovers began", p.string("hwdec-current"), drops(p) - d0);
            }
        }

        // The read-back of a presented 4K frame (the poster of step 3).
        if let (true, Some(p)) = (readback, &stand_in) {
            let (mut copies, mut first) = (Vec::new(), None);
            let (mut bytes, mut format) = (0, DXGI_FORMAT_UNKNOWN);
            let mut staging = None;
            for _ in 0..9 {
                std::thread::sleep(Duration::from_millis(60));
                if let (Some((tex, _, _)), Some(g)) = (p.last_texture(), p.gpu()) {
                    let t = Instant::now();
                    match g.read(&tex, &mut staging) {
                        Ok((v, _, f)) => {
                            bytes = v.len();
                            format = f;
                            // The first includes making the staging texture.
                            if first.is_none() {
                                first = Some(ms(t.elapsed()));
                            } else {
                                copies.push(ms(t.elapsed()));
                            }
                        }
                        Err(e) => println!("   read-back: {e}"),
                    }
                }
            }
            let (median, worst, _) = stats(&mut copies);
            println!(
                "   read-back of the 3840x2160 frame ({:.1} MiB, {}, CopyResource to staging + Map + copy): median {median:.2} ms, worst {worst:.2} ms over {} (the first, with the staging texture made: {:.2} ms)",
                bytes as f64 / 1048576.0,
                if format == HDR_FORMAT { "R10G10B10A2" } else { "R8G8B8A8" },
                copies.len(),
                first.unwrap_or(-1.0)
            );
        }

        let t = Instant::now();
        drop(preview);
        let closed = t.elapsed();
        std::thread::sleep(Duration::from_millis(700));
        let m4 = probe::memory(&probe_gpu);
        println!("   preview core closed in {:.1} ms; left behind: private {:+.0} MiB, GPU local {:+.0} MiB, GPU non-local {:+.0} MiB", ms(closed), m4.0 - m1.0, m4.1 - m1.1, m4.2 - m1.2);

        // The same hovers through today's path, with the stand-in still playing.
        if before && duration > 0.0 {
            crate::thumbs::forget_thumbs(path.clone());
            let t = Instant::now();
            crate::thumbs::thumb_start(path.clone(), duration);
            // The storyboard first: it and a resting cursor share one decoder.
            loop {
                let (done, cells) = crate::thumbs::storyboard_progress(duration);
                if done >= cells || t.elapsed() > Duration::from_secs(900) {
                    println!("   before: the storyboard's {done}/{cells} cells took {:.1} s", t.elapsed().as_secs_f64());
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let mut took = Vec::new();
            for f in HOVERS {
                let pos = duration * f;
                let t = Instant::now();
                match crate::thumbs::thumb_get(path.clone(), pos, true) {
                    Ok(b) => {
                        let pts = f64::from_le_bytes(b[..8].try_into().unwrap());
                        println!("   before {pos:7.3}: {:7.1} ms frame {pts:.3}", ms(t.elapsed()));
                        took.push(ms(t.elapsed()));
                    }
                    Err(e) => println!("   before {pos:7.3}: {e}"),
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            let (median, worst, best) = stats(&mut took);
            println!("   BEFORE exact frame (thumbs.rs, software, to a JPEG): median {median:.1} ms, worst {worst:.1} ms, best {best:.1} ms over {} hovers", took.len());
            crate::thumbs::release_file(crate::thumbs::state(), &path);
            crate::thumbs::forget_thumbs(path.clone());
        }
        drop(stand_in);

        // Opened and closed over and over: what a core leaves behind each time.
        if cycles > 0 {
            let start = probe::memory(&probe_gpu);
            let (mut first, mut rows) = (Vec::new(), Vec::new());
            for i in 0..cycles {
                let Ok(p) = Preview::open(api.clone(), &path, Settings { hwdec: hwdec.clone(), ..base.clone() }) else { break };
                if let Some(l) = p.wait_loaded(Duration::from_secs(20)) {
                    first.push(ms(l));
                }
                let _ = p.frame(duration * HOVERS[i % HOVERS.len()], Duration::from_secs(20));
                drop(p);
                std::thread::sleep(Duration::from_millis(300));
                let m = probe::memory(&probe_gpu);
                rows.push(format!("{:+.0}/{:+.0}/{:+.0}", m.0 - start.0, m.1 - start.1, m.2 - start.2));
            }
            let (median, worst, best) = stats(&mut first);
            println!("   {cycles} open-hover-close cycles: first frame median {median:.1} ms, worst {worst:.1}, best {best:.1}; private/GPU local/GPU non-local after each, MiB: {}", rows.join(" "));
        }
    }
    i32::from(failed)
}
