//! The preview core (ROADMAP-v2 V2-12): a second libmpv core in this process for the frame under a
//! resting cursor. Always paused, no audio, no window, hardware decoding, its own demuxer and
//! decoder, and a render context of its own on the Vulkan render API, drawing with playback's colour
//! options into a small IOSurface. The storyboard stays with `thumbs.rs`.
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
//! update callback no older than `SETTLE` before the event was read; if none comes (the callback was
//! taken in by an earlier render), one is forced after `FORCE_AFTER`.

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::{
    cstr, Api, Handle, MpvEventEndFile, Raw, RenderParam, FORMAT_DOUBLE, FORMAT_FLAG, FORMAT_INT64, FORMAT_STRING,
    PARAM_ADVANCED_CONTROL, PARAM_API_TYPE, PARAM_BLOCK_FOR_TARGET_TIME, PARAM_END, PARAM_SKIP_RENDERING, UPDATE_FRAME,
};
use crate::vk::{self, Slot, VkEnv};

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
/// A poll that keeps reading the request's own time (mpv's placeholder, or a request on a frame's start).
const POLL_GIVE: Duration = Duration::from_millis(1500);
/// Software decoding's thread cap, the storyboard's own (`thumbs.rs` `DECODE_THREADS`).
const SOFTWARE_THREADS: &str = "3";

/// What a preview core is made with.
#[derive(Clone)]
pub struct Settings {
    /// `hwdec`: playback's own value, or `no`.
    pub hwdec: String,
    /// Playback's render options (colour, scalers), as the page set them; the targets below go after.
    pub render: Vec<(String, String)>,
    /// The preview's width in device pixels; the height follows the video's shape.
    pub width: u32,
    /// Whether the file is HDR, when playback already knows; corrected from the file at its first frame.
    pub hdr: bool,
    /// The device to draw on: playback's (a [`VkEnv::shared`] one), or none for one of its own.
    pub env: Option<Arc<VkEnv>>,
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
    /// The slot's IOSurfaceRef, and the ring it is of ([`Shared::ring`]): an address alone can be a
    /// surface of a ring made since.
    surface: usize,
    ring: u64,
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
    /// The first frame is on the surface, and when (ns of `base`); the file failed to open.
    loaded_ns: AtomicU64,
    failed: AtomicBool,
    renders: AtomicU64,
    /// The surfaces a render went into, for whoever shows or reads them.
    surfaces: Mutex<Vec<usize>>,
    /// Counts the rings, changed under `surfaces`' lock with them.
    ring: AtomicU64,
    on_frame: Mutex<Option<OnFrame>>,
    /// Counts the requests: a waiting one learns that a newer one took its place.
    asks: AtomicU64,
    /// The decoder the timing chose: 0 = not decided, 1 = hardware, 2 = software, 3 = no timing will
    /// come (software from the start, no hardware decoder for the file, or it gave up).
    tuned: AtomicU32,
    /// The timing's times on the hardware and on the software decoder, ms from the request to the
    /// picture: set before `tuned` says which won, for the keeper's Auto (preview_verdict.rs).
    timed: Mutex<(Vec<f64>, Vec<f64>)>,
}

type OnFrame = Box<dyn FnMut(&Frame) + Send>;

/// An answered hover's picture, handed to the owner's callback on the control thread. The surface
/// is drawn into again by the render after the next.
pub struct Frame {
    pub surface: *mut c_void,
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

pub struct Preview {
    api: Arc<Api>,
    handle: Raw,
    shared: Arc<Shared>,
    render: Option<JoinHandle<()>>,
    control: Option<JoinHandle<()>>,
    /// How long each part of the start took: `mpv_create` to initialized, then to the render context.
    pub started: (Duration, Duration),
    opened: Instant,
}

/// The render target for a file's kind, as playback's control thread sets it (mpv.rs `init`): an SDR
/// file in 8-bit sRGB with the page's own `target-trc`; an HDR file as PQ in BT.2020, untouched, for a
/// surface tagged BT.2100 PQ (`FPUI_HDR=linear`: linear light on the headroom instead).
fn target(hdr: bool) -> [(&'static str, String); 3] {
    if !hdr {
        let trc = super::PAGE_TRC.lock().unwrap().clone();
        [("target-prim", "bt.709".into()), ("target-trc", if trc.is_empty() { "auto".into() } else { trc }), ("target-peak", "203".into())]
    } else if super::hdr_pq() {
        [("target-prim", "bt.2020".into()), ("target-trc", "pq".into()), ("target-peak", "10000".into())]
    } else {
        let peak = (203.0 * crate::child::headroom()).max(203.0);
        [("target-prim", "bt.709".into()), ("target-trc", "linear".into()), ("target-peak", format!("{peak:.0}"))]
    }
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
        all.extend(target(settings.hdr).into_iter().map(|(k, v)| (k.to_string(), v)));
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
            want_hdr: AtomicBool::new(settings.hdr),
            rendered: Mutex::new(Rendered::default()),
            request: Mutex::new(None),
            shots: Mutex::new(Vec::new()),
            shots_cv: Condvar::new(),
            loaded_ns: AtomicU64::new(0),
            failed: AtomicBool::new(false),
            renders: AtomicU64::new(0),
            surfaces: Mutex::new(Vec::new()),
            ring: AtomicU64::new(0),
            on_frame: Mutex::new(None),
            asks: AtomicU64::new(0),
            tuned: AtomicU32::new(0),
            timed: Mutex::new((Vec::new(), Vec::new())),
        });
        let render = {
            let (api, shared, env) = (api.clone(), shared.clone(), settings.env.clone());
            std::thread::Builder::new().name("mpv-preview-render".into()).spawn(move || render_thread(api, handle, shared, env, play)).unwrap()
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

    /// The first frame is on the surface: how long after `open` began. `None`: it did not come.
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

    /// `FPUI_PREVIEW_DUMP=<dir>`: the last render's pixels as a PNG there (a 10-bit surface's high 8 bits).
    pub fn dump(&self, name: &str) {
        let Some(dir) = std::env::var_os("FPUI_PREVIEW_DUMP") else { return };
        if let Some((surface, size, _)) = self.last_surface() {
            let _ = image::save_buffer(std::path::Path::new(&dir).join(name), &probe::rgba(surface, size), size.0, size.1, image::ExtendedColorType::Rgba8);
        }
    }

    pub fn renders(&self) -> u64 {
        self.shared.renders.load(Ordering::Relaxed)
    }

    /// The surface the last render went into (an IOSurfaceRef the core still owns), with its size.
    pub fn last_surface(&self) -> Option<(*mut c_void, (u32, u32), bool)> {
        let r = *self.shared.rendered.lock().unwrap();
        let s = self.shared.surfaces.lock().unwrap();
        (r.seq > 0).then(|| s.get(r.slot).map(|p| (*p as *mut c_void, r.size, r.hdr))).flatten()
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

fn render_thread(api: Arc<Api>, mpv: Raw, shared: Arc<Shared>, given: Option<Arc<VkEnv>>, play: bool) {
    unsafe {
        let env = match given {
            Some(env) => env,
            None => match VkEnv::new() {
                Ok(env) => Arc::new(env),
                Err(e) => return shared.fail(format!("Vulkan: {e}")),
            },
        };
        let api_type = CString::new("vulkan").unwrap();
        let mut advanced: c_int = 1;
        let mut params = [
            RenderParam { kind: PARAM_API_TYPE, data: api_type.as_ptr() as *mut c_void },
            RenderParam { kind: vk::PARAM_VULKAN_INIT_PARAMS, data: env.init_params() },
            RenderParam { kind: PARAM_ADVANCED_CONTROL, data: (&mut advanced as *mut c_int).cast() },
            RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
        ];
        let mut ctx: Handle = std::ptr::null_mut();
        let e = (api.render_create)(&mut ctx, mpv.0, params.as_mut_ptr());
        if e != 0 {
            return shared.fail(format!("mpv_render_context_create (vulkan): {}", api.err(e)));
        }
        (api.render_set_update_callback)(ctx, Some(on_update), Arc::as_ptr(&shared) as *mut c_void);
        shared.phase.store(1, Ordering::Release);

        let mut slots: Vec<Slot> = Vec::new();
        let mut made = ((0u32, 0u32), false);
        let mut next = 0usize;
        let mut seq = 0u64;
        let retire = |slots: &mut Vec<Slot>| {
            if slots.is_empty() {
                return;
            }
            (api.render_set_parameter)(ctx, RenderParam { kind: vk::PARAM_VULKAN_RETIRE, data: std::ptr::null_mut() });
            let mut surfaces = shared.surfaces.lock().unwrap();
            surfaces.clear();
            shared.ring.fetch_add(1, Ordering::AcqRel);
            drop(surfaces);
            for slot in slots.drain(..) {
                env.destroy(slot);
            }
        };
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
            let flags = (api.render_update)(ctx);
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
                (api.render_render)(ctx, params.as_mut_ptr());
                continue;
            }
            if want != made {
                retire(&mut slots);
                let ((w, h), hdr) = want;
                for _ in 0..2 {
                    let slot = if !hdr { env.slot_fmt(w, h, false, true) } else if super::hdr_pq() { env.slot_pq10(w, h) } else { env.slot_fmt(w, h, false, false) };
                    match slot {
                        Ok(s) => slots.push(s),
                        Err(e) => {
                            // Through the teardown below: the render context goes before the handle.
                            shared.fail(format!("the preview's surface: {e}"));
                            break 'run;
                        }
                    }
                }
                let mut surfaces = shared.surfaces.lock().unwrap();
                *surfaces = slots.iter().map(|s| s.surface.0 as usize).collect();
                shared.ring.fetch_add(1, Ordering::AcqRel);
                drop(surfaces);
                made = want;
                next = 0;
            }
            let i = next;
            next = (next + 1) % slots.len();
            let slot = &mut slots[i];
            // Whether mpv draws a frame decoded since or the one it had (render.h's frame info): taken
            // just before the render takes the frame in.
            let mut info = FrameInfo::default();
            let redraw = (api.render_get_info)(ctx, RenderParam { kind: PARAM_NEXT_FRAME_INFO, data: (&mut info as *mut FrameInfo).cast() }) >= 0
                && (info.flags & INFO_PRESENT == 0 || info.flags & INFO_REDRAW != 0);
            let mut fbo = slot.fbo();
            let mut block: c_int = 0;
            let mut params = [
                RenderParam { kind: vk::PARAM_VULKAN_FBO, data: (&mut fbo as *mut vk::Fbo).cast() },
                RenderParam { kind: PARAM_BLOCK_FOR_TARGET_TIME, data: (&mut block as *mut c_int).cast() },
                RenderParam { kind: PARAM_END, data: std::ptr::null_mut() },
            ];
            let e = (api.render_render)(ctx, params.as_mut_ptr());
            if e != 0 {
                eprintln!("[fpui preview] render: {}", api.err(e));
                if e == -20 {
                    retire(&mut slots);
                    made = ((0, 0), false);
                    shared.kick.store(true, Ordering::Release);
                    shared.wake_render();
                }
                continue;
            }
            slot.used = true;
            slot.value = fbo.release_value;
            // The preview's answer is a picture that is there: wait for the GPU. Playback's stand-in does not.
            // A frame the GPU has not finished is not an answer (the hover waits, then is the page's to
            // answer another way); the slot's next render waits for this one on the GPU (its timeline).
            if !play && !env.wait(slot, slot.value, Duration::from_secs(2)) {
                eprintln!("[fpui preview] the GPU did not finish a frame within 2 s");
                continue;
            }
            let surface = slot.surface.0 as usize;
            seq += 1;
            shared.renders.store(seq, Ordering::Relaxed);
            *shared.rendered.lock().unwrap() = Rendered { seq, cb_ns, start_ns, done_ns: shared.now(), slot: i, surface, ring: shared.ring.load(Ordering::Acquire), size: made.0, hdr: made.1, redraw };
            if !play {
                (api.wakeup)(mpv.0);
            }
        }
        retire(&mut slots);
        (api.render_set_update_callback)(ctx, None, std::ptr::null_mut());
        (api.render_free)(ctx);
        drop(env);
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
/// and far behind on 4K60 VP9). So once, after the first answered hover and with the cursor at rest,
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
    let mut hdr = settings.hdr;
    // The file is PQ or HLG (read once it has loaded); `hdr` is what is drawn, which the viewer's choice decides too.
    let mut file_hdr = false;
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
            // The viewer's HDR output choice, switched while this core is open: the frame shown is drawn
            // again for the new target, as playback's is (at most one wait, 250 ms, after the switch).
            if loaded && (file_hdr && !crate::hdr_choice::sdr()) != hdr {
                hdr = !hdr;
                for (k, v) in target(hdr) {
                    set(&api, mpv, k, &v);
                }
                shared.want_hdr.store(hdr, Ordering::Relaxed);
                shared.kick.store(true, Ordering::Release);
                shared.wake_render();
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
                        // The file's own word on HDR, unless the viewer chose SDR output (hdr_choice.rs):
                        // then an HDR file is tone-mapped to SDR here as playback draws it (`HDR_NOW`), and
                        // the exact frame matches the played one. And the file's shape.
                        let gamma = get_string(&api, mpv, c"video-params/gamma");
                        file_hdr = gamma == "pq" || gamma == "hlg";
                        let drawn_hdr = file_hdr && !crate::hdr_choice::sdr();
                        if drawn_hdr != hdr {
                            hdr = drawn_hdr;
                            for (k, v) in target(hdr) {
                                set(&api, mpv, k, &v);
                            }
                        }
                        shared.want_hdr.store(hdr, Ordering::Relaxed);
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
                    // the decoder it was set up with (measured on Windows: a 10 s GOP with hovers 3 s apart
                    // was left on software for good, 680-1370 ms a hover instead of 150-260).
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
                    // `seeking` false meanwhile. A request on a frame's very start says the same, so after
                    // `POLL_GIVE` it is taken as it is.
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
                        let held = flight.take();
                        let now = Instant::now();
                        let own = |pos: f64, step| Some(Flight { pos, asked: now, sent: now, restart: None, outstanding: 1, step: Some(step) });
                        match step {
                            None if shared.loaded_ns.load(Ordering::Relaxed) == 0 => shared.loaded_ns.store(r.done_ns.max(1), Ordering::Release),
                            None => {
                                // The answer's picture to whoever shows it, before the answer itself. The
                                // ring is held through the call (the render thread retires a ring only
                                // under this lock, and the callback retains what it keeps), and the render
                                // must be of this ring: one made since has other surfaces of another size,
                                // and may have one at the same address. A render of a ring gone is no
                                // answer: the hover waits for the next one, drawn into the new ring. So is
                                // a render of the other output mode: the HDR output choice switched after it
                                // was drawn and before the ring was replaced; the kick brings one of this mode.
                                let surfaces = shared.surfaces.lock().unwrap();
                                if shared.ring.load(Ordering::Acquire) != r.ring || !surfaces.contains(&r.surface) || r.hdr != hdr {
                                    drop(surfaces);
                                    flight = held;
                                    continue;
                                }
                                if let Some(f) = shared.on_frame.lock().unwrap().as_mut() {
                                    f(&Frame { surface: r.surface as *mut c_void, size: r.size, hdr: r.hdr });
                                }
                                drop(surfaces);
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
    use std::ffi::c_void;

    extern "C" {
        fn IOSurfaceLock(surface: *mut c_void, options: u32, seed: *mut u32) -> i32;
        fn IOSurfaceUnlock(surface: *mut c_void, options: u32, seed: *mut u32) -> i32;
        fn IOSurfaceGetBaseAddress(surface: *mut c_void) -> *mut c_void;
        fn IOSurfaceGetBytesPerRow(surface: *mut c_void) -> usize;
        fn MTLCreateSystemDefaultDevice() -> *mut objc2::runtime::AnyObject;
    }

    /// The surface's pixels as RGBA8 (a 10-bit surface loses its low bits: enough to look at).
    pub fn rgba(surface: *mut c_void, (w, h): (u32, u32)) -> Vec<u8> {
        let ten = crate::child::iosurface_format(surface) == "l10r";
        let mut out = vec![0u8; (w * h * 4) as usize];
        unsafe {
            IOSurfaceLock(surface, 1, std::ptr::null_mut());
            let (base, stride) = (IOSurfaceGetBaseAddress(surface) as *const u8, IOSurfaceGetBytesPerRow(surface));
            for y in 0..h as usize {
                let row = std::slice::from_raw_parts(base.add(y * stride), w as usize * 4);
                for x in 0..w as usize {
                    let px = &row[x * 4..x * 4 + 4];
                    let o = &mut out[(y * w as usize + x) * 4..][..4];
                    if ten {
                        let v = u32::from_le_bytes([px[0], px[1], px[2], px[3]]);
                        o.copy_from_slice(&[(v >> 22) as u8, (v >> 12) as u8, (v >> 2) as u8, 255]);
                    } else {
                        o.copy_from_slice(&[px[2], px[1], px[0], 255]);
                    }
                }
            }
            IOSurfaceUnlock(surface, 1, std::ptr::null_mut());
        }
        out
    }

    /// The surface's bytes copied out as they are: what a poster read-back costs.
    pub fn raw(surface: *mut c_void, h: u32) -> Vec<u8> {
        unsafe {
            IOSurfaceLock(surface, 1, std::ptr::null_mut());
            let (base, stride) = (IOSurfaceGetBaseAddress(surface) as *const u8, IOSurfaceGetBytesPerRow(surface));
            let v = std::slice::from_raw_parts(base, stride * h as usize).to_vec();
            IOSurfaceUnlock(surface, 1, std::ptr::null_mut());
            v
        }
    }

    /// This process's footprint, Metal's allocation for it, and the footprint of the system's video
    /// decoder services (VTDecoderXPCService; every client's, so read as a difference), in MiB.
    pub fn memory() -> (f64, f64, f64) {
        const MIB: f64 = 1048576.0;
        let footprint = |pid: i32| unsafe {
            let mut info: libc::rusage_info_v4 = std::mem::zeroed();
            if libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, (&mut info as *mut libc::rusage_info_v4).cast()) == 0 { info.ri_phys_footprint as f64 / MIB } else { 0.0 }
        };
        let metal = unsafe {
            static DEVICE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
            let device = *DEVICE.get_or_init(|| MTLCreateSystemDefaultDevice() as usize) as *mut objc2::runtime::AnyObject;
            let n: usize = objc2::msg_send![device, currentAllocatedSize];
            n as f64 / MIB
        };
        let decoders = std::process::Command::new("pgrep").args(["-x", "VTDecoderXPCService"]).output().ok();
        let vt: f64 = decoders
            .map(|o| String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| l.trim().parse::<i32>().ok()).map(footprint).sum())
            .unwrap_or(0.0);
        (footprint(std::process::id() as i32), metal, vt)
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
///   --shared          both on one Vulkan device (the queue locked), not one each
///   --sessions=N      open N preview cores on the file at once and report each one's decoder
///   --readback        time copying the stand-in's 3840x2160 frame out (needs --playback)
///   --before          the same hovers through thumbs.rs (`thumb_get` exact), for the comparison
///   --cycles=N        open a core, take a frame and close it N times, with the memory after each
///   --tune            the core times the hardware decoder against the software one and keeps the faster
pub fn selftest(lib_dir: &str, args: &[String]) -> i32 {
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    let (switches, rest): (Vec<&String>, Vec<&String>) = args.iter().partition(|a| a.starts_with("--"));
    let Some((out, files)) = rest.split_first() else {
        eprintln!("usage: frameplayer --preview-selftest OUT_DIR [--hwdec=V] [--width=N] [--playback] [--shared] [--sessions=N] [--readback] [--before] FILE…");
        return 2;
    };
    let value = |name: &str| switches.iter().find_map(|s| s.strip_prefix(name).and_then(|r| r.strip_prefix('=')).map(str::to_string));
    let has = |name: &str| switches.iter().any(|s| s.as_str() == name);
    let hwdec = value("--hwdec").unwrap_or_else(|| "auto-safe".into());
    let width: u32 = value("--width").and_then(|v| v.parse().ok()).unwrap_or(480);
    let sessions: usize = value("--sessions").and_then(|v| v.parse().ok()).unwrap_or(0);
    let cycles: usize = value("--cycles").and_then(|v| v.parse().ok()).unwrap_or(0);
    let (playback, shared, readback, before, tune) = (has("--playback"), has("--shared"), has("--readback"), has("--before"), has("--tune"));
    let out = std::path::PathBuf::from(out);
    let _ = std::fs::create_dir_all(&out);
    vk::default_env();
    let api = match Api::load(lib_dir) {
        Ok(api) => Arc::new(api),
        Err(e) => {
            eprintln!("{e}");
            return 1;
        }
    };
    if before {
        crate::thumbs::init();
    }
    let mut failed = false;
    for (n, file) in files.iter().enumerate() {
        let path = std::fs::canonicalize(file).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| file.to_string());
        let name = std::path::Path::new(&path).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        println!("== {name}  (hwdec {hwdec}, width {width}, playback {playback}, shared device {shared})");
        let env = if shared {
            match VkEnv::shared() {
                Ok(e) => Some(Arc::new(e)),
                Err(e) => {
                    eprintln!("   Vulkan: {e}");
                    return 1;
                }
            }
        } else {
            None
        };
        let m0 = probe::memory();
        let base = Settings { hwdec: "auto-safe".into(), render: Vec::new(), width, hdr: false, env: env.clone(), play: None, tune: false, carried: Vec::new() };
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
        let m1 = probe::memory();
        if playback {
            println!("   memory with playback alone: footprint {:.0} MiB, Metal {:.0} MiB, decoder services {:.0} MiB (before: {:.0} / {:.0} / {:.0})", m1.0, m1.1, m1.2, m0.0, m0.1, m0.2);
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
            eprintln!("   preview core: no first frame ({})", preview.shared.error.lock().unwrap());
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
        let m2 = probe::memory();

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
        let frames_before = stand_in.as_ref().map(|p| (p.renders(), Instant::now()));
        let (mut took, mut seek) = (Vec::new(), Vec::new());
        for (i, f) in HOVERS.iter().enumerate() {
            let pos = duration * f;
            match preview.frame(pos, Duration::from_secs(20)) {
                Ok(s) => {
                    println!("   hover {pos:7.3}: {:7.1} ms (seek+decode {:6.1}) frame {:.3} {}x{} {} decoder '{}'", ms(s.took), ms(s.seek), s.pts, s.size.0, s.size.1, if s.hdr { "PQ" } else { "SDR" }, s.hwdec);
                    took.push(ms(s.took));
                    seek.push(ms(s.seek));
                    if i < 3 {
                        if let Some((surface, size, _)) = preview.last_surface() {
                            let _ = image::save_buffer(out.join(format!("f{n}-{}-{pos:.2}.png", if hwdec == "no" { "sw" } else { "hw" })), &probe::rgba(surface, size), size.0, size.1, image::ExtendedColorType::Rgba8);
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
        if let (Some(p), Some((n0, t))) = (&stand_in, frames_before) {
            println!("   playback stand-in during the hovers: {:.1} frames/s, decoder '{}'", (p.renders() - n0) as f64 / t.elapsed().as_secs_f64(), p.string("hwdec-current"));
        }
        let m3 = probe::memory();
        println!(
            "   memory, preview core added: after its first frame footprint {:+.0} MiB, Metal {:+.0} MiB, decoder services {:+.0} MiB; after the hovers {:+.0} / {:+.0} / {:+.0}",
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
            let m = probe::memory();
            println!("   memory with {} more cores: footprint {:+.0} MiB, Metal {:+.0} MiB, decoder services {:+.0} MiB", cores.len(), m.0 - m3.0, m.1 - m3.1, m.2 - m3.2);
            if let Some(p) = &stand_in {
                println!("   playback stand-in's decoder now: '{}'", p.string("hwdec-current"));
            }
        }

        // The read-back of a presented 4K frame (the poster of step 3).
        if let (true, Some(p)) = (readback, &stand_in) {
            let mut copies = Vec::new();
            let mut bytes = 0;
            for _ in 0..8 {
                std::thread::sleep(Duration::from_millis(60));
                if let Some((surface, size, _)) = p.last_surface() {
                    let t = Instant::now();
                    bytes = probe::raw(surface, size.1).len();
                    copies.push(ms(t.elapsed()));
                }
            }
            let (median, worst, _) = stats(&mut copies);
            println!("   read-back of the 3840x2160 frame ({:.1} MiB, IOSurface lock + copy): median {median:.2} ms, worst {worst:.2} ms", bytes as f64 / 1048576.0);
        }

        let t = Instant::now();
        drop(preview);
        let closed = t.elapsed();
        std::thread::sleep(Duration::from_millis(700));
        let m4 = probe::memory();
        println!("   preview core closed in {:.1} ms; left behind: footprint {:+.0} MiB, Metal {:+.0} MiB, decoder services {:+.0} MiB", ms(closed), m4.0 - m1.0, m4.1 - m1.1, m4.2 - m1.2);
        drop(stand_in);

        // The same hovers through today's path.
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

        // Opened and closed over and over: what a core leaves behind each time.
        if cycles > 0 {
            let start = probe::memory();
            let (mut first, mut rows) = (Vec::new(), Vec::new());
            for i in 0..cycles {
                let Ok(p) = Preview::open(api.clone(), &path, Settings { hwdec: hwdec.clone(), ..base.clone() }) else { break };
                if let Some(l) = p.wait_loaded(Duration::from_secs(20)) {
                    first.push(ms(l));
                }
                let _ = p.frame(duration * HOVERS[i % HOVERS.len()], Duration::from_secs(20));
                drop(p);
                std::thread::sleep(Duration::from_millis(300));
                let m = probe::memory();
                rows.push(format!("{:+.0}/{:+.0}/{:+.0}", m.0 - start.0, m.1 - start.1, m.2 - start.2));
            }
            let (median, worst, best) = stats(&mut first);
            println!("   {cycles} open-hover-close cycles: first frame median {median:.1} ms, worst {worst:.1}, best {best:.1}; footprint/Metal/decoder services after each, MiB: {}", rows.join(" "));
        }
    }
    i32::from(failed)
}
