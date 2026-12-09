//! The preview core's keeper (ROADMAP-v2 V2-12), Windows: when there is one, on which file, with which of
//! playback's options, and when it goes. The rules are the macOS keeper's (macos/preview_host.rs):
//!
//! - Made by the first resting hover on a file, closed [`IDLE`] after the last one, and before
//!   playback opens another file: its decoder session and its memory are held only while a viewer
//!   is at the seekbar.
//! - Local files and links (step 4 of the roadmap, preview_link.rs): a link is opened as playback opened
//!   it, with playback's network options, and is neither measured nor judged by Auto. A torrent's
//!   loopback address is refused: the page asks with its file on disk, where it has arrived.
//! - Playback first: the core asks for playback's own `hwdec`, and mpv itself falls back to software
//!   when the hardware has no session left for it. Should playback be found without its hardware
//!   decoder after the core opened, the core is made again in software and playback is asked to take
//!   the decoder back.
//! - Nothing is written anywhere: the frame goes from the core's texture to the layer
//!   (preview_layer.rs), so a private file leaves no trace by construction.
//! - Any failure is an error to the page, which then asks `thumbs.rs`.
//! - Auto (the setting's default): the first rests on a kind of file are measured and the verdict is
//!   kept in a file (preview_verdict.rs), keyed by the adapter and its driver's version; a kind whose
//!   verdict is "off" is answered with [`AUTO_OFF`](crate::preview_verdict::AUTO_OFF), and the page keeps
//!   the storyboard's frame. A kind with a verdict opens on the decoder it names, without timing the two
//!   again. "Always" takes the decoder from the same file and ignores an "off".
//!
//! What is Windows' own: the core draws on a D3D11 device of its own on the adapter Skathi composes on
//! (by the adapter's id, as playback's own device is made), not on playback's (the measurements in the
//! roadmap: sharing buys ~45 ms once per file and puts the preview's renders in front of playback's
//! presents); and the display the core draws for is the one Skathi's display-change callback last gave,
//! as playback's `sklayer` target follows it. A display that changed since the core was made (HDR turned
//! on or off, another SDR white or peak) makes the core again at the next hover.

use std::ffi::CStr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows::core::Interface;
use windows::Win32::Foundation::LUID;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter1, IDXGIDevice, IDXGIFactory4};

use super::preview::{Carried, Display, Preview, Settings};
use super::preview_layer;
use super::{Api, Raw};
use crate::preview_link::CARRIED;
use crate::preview_release::Releases;
use crate::preview_verdict::{self as verdict, Baseline, Counters, Measure, Store, Timing};

/// The core is closed this long after the last hover it answered.
const IDLE: Duration = Duration::from_secs(6);
/// A core that shows no first frame within this is given up.
const OPEN_WITHIN: Duration = Duration::from_secs(8);
/// A hover not answered within this is the page's to answer another way.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
/// A hover window ends this long after its last answered hover: playback's drops show up within a
/// frame or two of the decode that caused them, and a second covers a 24 fps file's worst.
const WINDOW_TAIL: Duration = Duration::from_secs(1);
/// Playback's drops count towards its own rate ([`Baseline`]) only this long after the last hover.
const QUIET: Duration = Duration::from_secs(2);

/// What shapes playback's picture, which the page sets with commands: the core is made with the
/// same, so its frame has the shape of the page's box (`dwidth`/`dheight`, which follow both). Not
/// the viewer's rotation, which that box and the storyboard's frames do not follow either.
const PICTURE: [&CStr; 2] = [c"video-crop", c"video-aspect-override"];

struct Open {
    path: String,
    width: u32,
    picture: [String; 2],
    display: (bool, i64, i64),
    preview: Arc<Preview>,
}

impl Drop for Open {
    fn drop(&mut self) {
        // The layer keeps the last picture on screen while it is shown, and lets it go once hidden.
        preview_layer::core_closed();
    }
}

#[derive(Default)]
struct State {
    /// Playback's options the preview draws with, in the order they were set.
    options: Vec<(String, String)>,
    hwdec: String,
    /// Playback's SDR transfer (mpv.rs `Core::init`'s `sdr_trc`).
    sdr_trc: String,
    open: Option<Open>,
    /// A file the core could not open: not tried again until another file was.
    failed: Option<String>,
    /// A link the core could not open, and how many times: a network's failure may pass, so it is tried
    /// again at later rests, [`LINK_TRIES`] times in all before it counts as `failed`.
    link_failed: Option<(String, u32)>,
    /// Playback lost its hardware decoder to a preview core once: software from then on.
    software: bool,
    used: Option<Instant>,
    reaper: bool,
    /// Auto: the verdicts file, read for the adapter it was read for; the kind being measured;
    /// playback's own rate of drops on the file it plays, and the last look at its counters.
    store: Option<((i32, u32), Store)>,
    measure: Option<Measure>,
    /// Numbers the measurements: a hover adds to the one it was admitted in, and to no later one.
    measure_id: u64,
    baseline: Baseline,
    looked: Option<(Instant, Counters, bool)>,
    /// The viewer's limit on the time to the exact frame, as the last hover gave it.
    limit_ms: f64,
    /// How far apart the keyframes of the last file asked about are: read once a file.
    gap: Option<(String, Option<f64>)>,
    /// Counts playback's closes: a hover admitted before one is for a file playback has left.
    generation: u64,
    /// A core being opened outside the lock: set to give it up. Its opener holds the other reference
    /// until the core it made is gone or installed.
    opening: Option<Arc<AtomicBool>>,
}

/// What a core is made with, taken under the lock for an open outside it.
struct Wanted {
    options: Vec<(String, String)>,
    hwdec: String,
    software: bool,
    sdr_trc: String,
}

#[derive(Default)]
pub struct Host {
    state: Arc<Mutex<State>>,
    /// Playback's handle, for the keeper's own thread to read its frame counters: taken away (under
    /// this lock) before the handle is destroyed. Every read of playback goes through it
    /// ([`on_playback`]), a hover's and a core opener's too, so none reads a handle quit has freed.
    playback: Arc<Mutex<Option<Playback>>>,
    /// Cores taken out of the state (by the reaper, a hover replacing a stale one, or playback's close)
    /// and let go outside the locks: playback's close waits for them, bounded, so the decoder is free
    /// first. Counted, not locked: a lock held through the drop was waited for under playback's lock.
    releases: Arc<Releases>,
}

/// `f` on playback's handle while it is there: an error once `detach` took it away.
fn on_playback<T>(playback: &Mutex<Option<Playback>>, f: impl FnOnce(&Api, Raw) -> T) -> Result<T, String> {
    let p = playback.lock().unwrap();
    let (api, raw) = p.as_ref().ok_or("playback is closing")?;
    Ok(f(api, *raw))
}

/// A failure of this hover only (the page asks again at the next rest), as against one of the file
/// ([`TRANSIENT`](verdict::TRANSIENT)).
fn transient(e: impl std::fmt::Display) -> String {
    format!("{}{e}", verdict::TRANSIENT)
}

/// Playback's core: its functions and its handle.
type Playback = (Arc<Api>, Raw);

/// Whether the preview draws with this option of playback's: colour management, tone and gamut
/// mapping, the scalers, dithering and debanding, the picture controls. Not the targets, which the
/// core sets for its own texture, and not what shapes or filters the picture.
fn carried(name: &str) -> bool {
    const PREFIXES: [&str; 13] = [
        "tone-mapping", "gamut-mapping", "inverse-tone-mapping", "hdr-", "icc-", "deband", "dither", "sigmoid-", "scale", "cscale", "dscale", "hwdec-", "vd-lavc-",
    ];
    const EXACT: [&str; 9] =
        ["correct-downscaling", "linear-downscaling", "linear-upscaling", "brightness", "contrast", "saturation", "gamma", "hue", "video-output-levels"];
    name != "hdr-compute-peak" && name != "hdr-reference-white" && name != "vd-lavc-threads" && (EXACT.contains(&name) || PREFIXES.iter().any(|p| name.starts_with(p)))
}

unsafe fn string(api: &Api, mpv: Raw, name: &CStr) -> String {
    let mut p: *mut std::ffi::c_char = std::ptr::null_mut();
    if (api.get_property)(mpv.0, name.as_ptr(), super::FORMAT_STRING, (&mut p as *mut *mut std::ffi::c_char).cast()) < 0 || p.is_null() {
        return String::new();
    }
    let s = CStr::from_ptr(p).to_string_lossy().into_owned();
    (api.free)(p.cast());
    s
}

fn hardware(decoder: &str) -> bool {
    !decoder.is_empty() && decoder != "no"
}

fn log() -> bool {
    std::env::var_os("FPUI_PREVIEW_LOG").is_some()
}

/// The kind of `path` (preview_verdict.rs `kind`), read from playback, which has that file open: `None`
/// for another file or one whose video is not known yet.
unsafe fn kind_of(api: &Api, playback: Raw, path: &str, gap: Option<f64>) -> Option<String> {
    if string(api, playback, c"path") != path {
        return None;
    }
    let int = |name: &CStr| string(api, playback, name).parse::<i64>().unwrap_or(0);
    let hw = string(api, playback, c"video-params/hw-pixelformat");
    let pixfmt = if hw.is_empty() { string(api, playback, c"video-params/pixelformat") } else { hw };
    let fps = string(api, playback, c"container-fps").parse::<f64>().unwrap_or(0.0);
    verdict::kind(&string(api, playback, c"video-format"), int(c"video-params/w"), int(c"video-params/h"), &pixfmt, fps, gap)
}

/// What playback opened for the link `path`: the stream a resolver gave (`stream-open-filename`, an EDL of
/// separate video and audio among them), or the link itself. An error when playback is on another file.
unsafe fn link_target(api: &Api, playback: Raw, path: &str) -> Result<String, String> {
    if string(api, playback, c"path") != path {
        return Err("playback opened another file".into());
    }
    let opened = string(api, playback, c"stream-open-filename");
    Ok(if opened.is_empty() { path.to_string() } else { opened })
}

/// How many times a link's core may fail to open before the link counts as one it cannot open.
const LINK_TRIES: u32 = 3;

/// A link's options as playback has them ([`CARRIED`]), read only while playback is on that link and
/// opened it as `target`, before and after: a file change between the hover's admission and this read
/// would otherwise give the next file's headers and cookies to the previous link.
unsafe fn link_carried(api: &Arc<Api>, playback: Raw, path: &str, target: &str) -> Result<Vec<Arc<Carried>>, String> {
    let on = || link_target(api, playback, path).is_ok_and(|t| t == target);
    if !on() {
        return Err("playback opened another file".into());
    }
    let carried = CARRIED.iter().filter_map(|name| Carried::read(api, playback, name)).map(Arc::new).collect();
    if !on() {
        return Err("playback opened another file".into());
    }
    Ok(carried)
}

/// How long playback's close waits for a hover to let a retired core go ([`Host::close`]): the hover
/// is answered at once, so this is only a bound.
const RELEASE_WITHIN: Duration = Duration::from_secs(2);

/// Playback's frame counters, and whether it is playing (not paused, seeking or waiting for data).
unsafe fn counters(api: &Api, playback: Raw) -> (Counters, bool) {
    let int = |name: &CStr| string(api, playback, name).parse::<u64>().unwrap_or(0);
    let drops = int(c"frame-drop-count") + int(c"decoder-frame-drop-count");
    let playing = string(api, playback, c"core-idle") == "no";
    (Counters { drops, delayed: int(c"vo-delayed-frame-count") }, playing)
}

/// The machine a verdict holds for: the adapter Skathi composes on (the core's own device is made on
/// it) and its user-mode driver's version, which is what a driver update changes.
fn machine(adapter: LUID) -> String {
    unsafe {
        let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory4>() else { return "unknown adapter".into() };
        let Ok(a) = factory.EnumAdapterByLuid::<IDXGIAdapter1>(adapter) else { return "unknown adapter".into() };
        let name = a.GetDesc1().map_or_else(|_| "unknown adapter".into(), |d| String::from_utf16_lossy(&d.Description).trim_end_matches('\0').to_string());
        // The UMD version, four 16-bit parts (DXGI's documented way to read it).
        let driver = a.CheckInterfaceSupport(&IDXGIDevice::IID).map_or_else(
            |_| "unknown".into(),
            |v| format!("{}.{}.{}.{}", (v >> 48) & 0xffff, (v >> 32) & 0xffff, (v >> 16) & 0xffff, v & 0xffff),
        );
        format!("{name} / driver {driver}")
    }
}

impl Host {
    /// Playback's options at its start (mpv.rs `init`), and the SDR transfer playback draws an 8-bit layer with.
    pub fn options(&self, all: &[(String, String)], sdr_trc: &str) {
        let mut s = self.state.lock().unwrap();
        s.options = all.iter().filter(|(k, _)| carried(k)).cloned().collect();
        s.hwdec = all.iter().rev().find(|(k, _)| k == "hwdec").map_or_else(|| "no".into(), |(_, v)| v.clone());
        s.sdr_trc = sdr_trc.to_string();
    }

    /// Playback's core is up: the keeper's thread starts watching its frame counters, so that its own
    /// rate of drops is known before the first rest.
    pub(super) fn start(&self, api: Arc<Api>, playback: Raw) {
        *self.playback.lock().unwrap() = Some((api, playback));
        let mut s = self.state.lock().unwrap();
        self.reap(&mut s);
    }

    /// Playback's core goes: the core with it, and the keeper's thread stops reading its counters.
    pub fn detach(&self) {
        self.close();
        *self.playback.lock().unwrap() = None;
    }

    /// The page set a property of playback's.
    pub fn changed(&self, name: &str, value: &str) {
        if name != "hwdec" && !carried(name) {
            return;
        }
        let mut s = self.state.lock().unwrap();
        if name == "hwdec" {
            // The decoder is chosen when the core is made: the next one takes the new value.
            s.hwdec = value.to_string();
            return;
        }
        s.options.retain(|(k, _)| k != name);
        s.options.push((name.to_string(), value.to_string()));
        if let Some(o) = &s.open {
            o.preview.set(name, value);
        }
    }

    /// The generation a hover is admitted in, or why it is not: playback left the file since.
    fn admitted(s: &State, generation: u64) -> Result<(), String> {
        if s.generation == generation { Ok(()) } else { Err("playback opened another file".into()) }
    }

    /// `path`'s keyframe distance for its kind, read from the container at the first rest on the file
    /// (outside the lock: it opens the file).
    fn keyframe_gap(&self, path: &str) -> Option<f64> {
        if let Some((of, gap)) = &self.state.lock().unwrap().gap {
            if of == path {
                return *gap;
            }
        }
        let gap = crate::thumbs::keyframe_gap(path);
        self.state.lock().unwrap().gap = Some((path.to_string(), gap));
        gap
    }

    /// The frame a click at `pos` would land on, on the preview layer: its time, once it is there.
    /// `display`: what the core draws for (Skathi's display-change callback, as playback's target);
    /// `adapter`: the adapter Skathi composes on; `always`: the setting is "Always", which ignores a
    /// verdict of "off"; `limit_ms`: Auto's limit on the median time to the exact frame. `source`: what
    /// playback opened for it (a torrent's loopback address where `path` is its file on disk), by which
    /// its kind is read.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn frame(&self, api: Arc<Api>, path: &str, source: &str, pos: f64, width: u32, display: Display, adapter: LUID, always: bool, limit_ms: f64) -> Result<f64, String> {
        // Admitted now: reading the file's keyframes below can outlast playback's move to another file.
        let generation = self.state.lock().unwrap().generation;
        let limit_ms = verdict::limit_ms(limit_ms);
        if !preview_layer::ready() {
            return Err("the preview has no layer: the window does not compose through DirectComposition".into());
        }
        // A link (preview_link.rs): opened as playback opened it, never measured, no verdict.
        let link = crate::preview_link::is_link(path);
        if !link && (path.contains("://") || !Path::new(path).is_file()) {
            return Err("the preview core opens local files and links only".into());
        }
        let shown_for = (display.hdr, display.white.round() as i64, display.peak.round() as i64);
        let picture = on_playback(&self.playback, |api, playback| PICTURE.map(|name| unsafe { string(api, playback, name) }))?;
        let target = if link { Some(on_playback(&self.playback, |api, playback| unsafe { link_target(api, playback, path) })??) } else { None };
        let kind = if link {
            None
        } else {
            let gap = self.keyframe_gap(path);
            on_playback(&self.playback, |api, playback| unsafe { kind_of(api, playback, source, gap) })?
        };
        let (known, wanted, measuring) = {
            // Playback's lock before the state's, as everywhere: the counters below are read under both.
            let held = self.playback.lock().unwrap();
            let Some((papi, playback)) = held.as_ref().map(|(a, r)| (a.clone(), *r)) else { return Err("playback is closing".into()) };
            let mut s = self.state.lock().unwrap();
            Self::admitted(&s, generation)?;
            let luid = (adapter.HighPart, adapter.LowPart);
            if s.store.as_ref().is_none_or(|(l, _)| *l != luid) {
                s.store = Some((luid, Store::load(&verdict::path(), &machine(adapter))));
            }
            let known = kind.as_deref().and_then(|k| s.store.as_ref().and_then(|(_, store)| store.get(k)));
            s.limit_ms = limit_ms;
            if known.is_some_and(|e| !e.exact(limit_ms)) && !always {
                return Err(verdict::AUTO_OFF.into());
            }
            s.used = Some(Instant::now());
            // The first rest on a kind is measured; so is one on a kind whose drops are still unjudged,
            // while playback plays. Not after playback lost its decoder to a core: that is a session
            // limit of the moment, not the machine's verdict.
            if let Some(kind) = &kind {
                if s.measure.as_ref().is_some_and(|m| m.path != path || &m.kind != kind) {
                    s.measure = None;
                }
                let (now, playing) = unsafe { counters(&papi, playback) };
                if s.measure.is_none() && !s.software && known.is_none_or(|e| !e.drops_checked && playing) {
                    s.measure = Some(Measure::new(path, kind, known, now, playing));
                    s.measure_id += 1;
                }
            }
            let measuring = s.measure.as_ref().map(|_| s.measure_id);
            let stale = s.open.as_ref().is_some_and(|o| o.path != path || o.width != width || o.display != shown_for || o.picture != picture);
            let old = if stale { s.open.take() } else { None };
            let wanted = if s.open.is_some() {
                None
            } else if s.failed.as_deref() == Some(path) {
                return Err("the preview core could not open this file".into());
            } else if s.opening.is_some() {
                return Err(transient("another preview core is opening"));
            } else {
                let cancel = Arc::new(AtomicBool::new(false));
                s.opening = Some(cancel.clone());
                Some((cancel, Wanted { options: s.options.clone(), hwdec: s.hwdec.clone(), software: s.software, sdr_trc: s.sdr_trc.clone() }))
            };
            // A stale core goes outside the locks, and playback's close waits for it (`releases`).
            let old = old.map(|o| self.releases.hold(o));
            drop(s);
            drop(held);
            drop(old);
            (known, wanted, measuring)
        };
        // The core opens outside the lock (its first frame can take seconds): playback's close meanwhile
        // gives it up, and it is installed only if playback is still on the file it was asked for.
        if let Some((cancel, wanted)) = wanted {
            let (made, lost) = open(&wanted, &cancel, &api, &self.playback, path, target.as_deref(), width, &picture, display, adapter, known.map(|e| e.hardware));
            let mut s = self.state.lock().unwrap();
            if s.opening.as_ref().is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
                s.opening = None;
            }
            if let Err(e) = Self::admitted(&s, generation) {
                drop(s);
                // The decoder goes before playback's close, which waits for `cancel`, goes on.
                drop(made);
                drop(cancel);
                return Err(e);
            }
            if lost {
                // A session limit of the moment, not the machine's verdict: software from here on, whether
                // or not the core then opened in software, and nothing is measured. Only for the file
                // playback is still on (`admitted`): a superseded opener changes nothing.
                s.software = true;
                s.measure = None;
            }
            match made {
                Ok(preview) => {
                    s.failed = None;
                    s.link_failed = None;
                    // A carried option playback changed while the core was opening reached no core
                    // (`changed` had none to give it to): it is given now, so the preview never draws
                    // with a setting playback no longer has.
                    for (k, v) in &s.options {
                        if !wanted.options.iter().any(|(wk, wv)| wk == k && wv == v) {
                            preview.set(k, v);
                        }
                    }
                    s.open = Some(Open { path: path.to_string(), width, picture, display: shown_for, preview });
                }
                Err(e) => {
                    eprintln!("[fpui preview] {e}");
                    // No core answered: the measurement had nothing of its own to time or to blame.
                    s.measure = None;
                    if link {
                        let tries = match &s.link_failed {
                            Some((of, n)) if of == path => n + 1,
                            _ => 1,
                        };
                        if tries < LINK_TRIES {
                            s.link_failed = Some((path.to_string(), tries));
                            return Err(transient(e));
                        }
                    }
                    s.failed = Some(path.to_string());
                    return Err(e);
                }
            }
            self.reap(&mut s);
        }
        let preview = {
            let s = self.state.lock().unwrap();
            Self::admitted(&s, generation)?;
            s.open.as_ref().ok_or_else(|| transient("the preview core was closed"))?.preview.clone()
        };
        wait_as_if_slow();
        let shot = preview.frame(pos, ANSWER_WITHIN);
        preview.dump(&format!("hover-{pos:.3}.png"));
        {
            let mut s = self.state.lock().unwrap();
            if let Ok(shot) = &shot {
                LAST_MS.store(shot.took.as_millis() as u64, std::sync::atomic::Ordering::Relaxed);
            }
            // Only into the measurement this hover was admitted in, while playback is still on its file.
            if s.generation == generation {
                s.used = Some(Instant::now());
                let id = s.measure_id;
                if let (Ok(shot), Some(m)) = (&shot, s.measure.as_mut().filter(|m| m.path == path && measuring == Some(id))) {
                    m.hover(hardware(&shot.hwdec), shot.took.as_secs_f64() * 1e3);
                }
            }
        }
        // A link whose core failed (the stream broke off, the server stopped answering it) is not asked
        // again: the next rest opens a fresh core. One that only timed out or was superseded stays open.
        let dead = (link && shot.is_err() && preview.failed())
            .then(|| {
                let mut s = self.state.lock().unwrap();
                let ours = s.open.as_ref().is_some_and(|o| Arc::ptr_eq(&o.preview, &preview));
                if ours { s.open.take().map(|o| self.releases.hold(o)) } else { None }
            })
            .flatten();
        drop(preview);
        // Let go outside the lock, counted in `releases` like the reaper's.
        drop(dead);
        if log() {
            match &shot {
                Ok(s) => eprintln!(
                    "[fpui preview] hover {pos:.3}: {:.1} ms (seek and decode {:.1}), frame {:.3}, {}x{} {}, decoder '{}'",
                    s.took.as_secs_f64() * 1e3,
                    s.seek.as_secs_f64() * 1e3,
                    s.pts,
                    s.size.0,
                    s.size.1,
                    if s.hdr { "HDR" } else { "SDR" },
                    s.hwdec
                ),
                Err(e) => eprintln!("[fpui preview] hover {pos:.3}: {e}"),
            }
        }
        // A hover a newer one or a close took the place of is that hover's failure, not the file's.
        // A link's seek that failed is the network's at that moment (a timeout), not the link's: asked
        // again at the next rest.
        let pts = shot.map_err(|e| if link || e == "superseded" || e == "the preview core was closed" { transient(e) } else { e })?.pts;
        // The answer's picture went to the layer from the core's control thread: it is there unless that
        // failed, which is this hover's failure.
        preview_layer::shown().map(|()| pts).map_err(transient)
    }

    /// Playback opens another file, or goes: the core's decoder session is free before it asks for one.
    /// A measurement under way ends here with what it has; playback's rate of drops was this file's.
    /// A core being opened is given up, and one a hover still holds is stopped: both are waited for
    /// (at most [`RELEASE_WITHIN`]), so neither keeps a decoder while playback opens the next file, and so
    /// is a core the reaper let go. Both answer within milliseconds of the stop (`Preview::frame` and
    /// `Preview::open_or` look at it while they wait); the bound is for a thread stalled elsewhere, which
    /// can then hold a decoder session while playback opens the next file, never playback's handle.
    pub fn close(&self) {
        let until = Instant::now() + RELEASE_WITHIN;
        let playback = self.playback.lock().unwrap();
        let mut s = self.state.lock().unwrap();
        if let Some((api, raw)) = playback.as_ref() {
            settle(&mut s, api, *raw, true);
        }
        s.generation += 1;
        s.measure = None;
        s.baseline = Baseline::default();
        s.looked = None;
        let open = s.open.take().map(|o| self.releases.hold(o));
        let opening = s.opening.take();
        // Under playback's lock: an opener that reads or sets playback's decoder under it and finds `cancel`
        // clear is reading this file's, before playback opens the next.
        if let Some(cancel) = &opening {
            cancel.store(true, Ordering::Release);
        }
        drop(s);
        drop(playback);
        if let Some(o) = &open {
            o.preview.retire();
        }
        let held = || open.as_ref().is_some_and(|o| Arc::strong_count(&o.preview) > 1) || opening.as_ref().is_some_and(|c| Arc::strong_count(c) > 1);
        while held() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(1));
        }
        let stalled = held();
        if stalled {
            eprintln!("[fpui preview] a preview core was not let go within {:.0} s: playback goes on", RELEASE_WITHIN.as_secs_f64());
        }
        // The last reference may be this one, and `Preview`'s drop joins its render thread: on a thread of
        // its own. That drop, and those of cores the reaper or a hover let go, are waited for within the
        // same bound and under no lock, so a render thread stalled in one cannot hold the switch.
        if let Some(open) = open {
            let _ = std::thread::Builder::new().name("mpv-preview-close".into()).spawn(move || drop(open));
        }
        if !self.releases.wait(until) && !stalled {
            eprintln!("[fpui preview] a preview core did not close within {:.0} s: playback goes on", RELEASE_WITHIN.as_secs_f64());
        }
    }

    /// One thread for the life of the process, started with playback or the first core: closes an idle
    /// core, and for Auto looks at playback's frame counters once a second.
    fn reap(&self, s: &mut State) {
        if std::mem::replace(&mut s.reaper, true) {
            return;
        }
        let (state, playback, releases) = (self.state.clone(), self.playback.clone(), self.releases.clone());
        let _ = std::thread::Builder::new().name("mpv-preview-idle".into()).spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let idle = {
                let playback = playback.lock().unwrap();
                let mut s = state.lock().unwrap();
                if let Some((api, raw)) = playback.as_ref() {
                    settle(&mut s, api, *raw, false);
                }
                // Not while a hover holds it: that hover is the core's use, and its owner then.
                let idle = s.open.as_ref().is_some_and(|o| Arc::strong_count(&o.preview) == 1) && s.used.is_none_or(|t| t.elapsed() >= IDLE);
                // Let go outside the locks, counted in `releases`, which playback's close waits for.
                if idle { s.open.take().map(|o| releases.hold(o)) } else { None }
            };
            drop(idle);
        });
    }
}

/// A look at playback for Auto: playback's own rate of drops while nobody hovers, and the end of a hover
/// window ([`WINDOW_TAIL`] after its last hover, or `closing`: the file or the core goes), whose verdict
/// is kept. A window whose decoder timing has not answered waits for it while the core is open, and is
/// dropped with the core: the next rest measures again. (The macOS keeper's, line for line.)
fn settle(s: &mut State, api: &Api, playback: Raw, closing: bool) {
    let (now, playing) = unsafe { counters(api, playback) };
    let at = Instant::now();
    if let Some(m) = s.measure.as_mut() {
        m.look(playing);
    } else if let Some((then, before, was)) = s.looked {
        if was && playing && s.used.is_none_or(|t| t.elapsed() >= QUIET) {
            s.baseline.add(before, now, at.duration_since(then).as_secs_f64());
        }
    }
    s.looked = Some((at, now, playing));
    let Some(m) = s.measure.as_ref() else { return };
    // The core this measurement is for is still opening: no hover of it has been answered, so the window
    // has nothing to time or to blame yet. Given up with the open, the measurement goes with it.
    if s.opening.is_some() {
        if closing {
            s.measure = None;
        }
        return;
    }
    if !closing && m.last.elapsed() < WINDOW_TAIL {
        return;
    }
    let timing = match s.open.as_ref() {
        Some(o) if o.path == m.path => o.preview.timing(),
        // The core went before its timing answered: only a kind whose time is kept can finish.
        _ => Timing::Off,
    };
    if timing == Timing::Pending && !closing {
        return;
    }
    let Some(f) = m.finish(&timing, now, playing, &s.baseline) else {
        if closing || s.open.is_none() {
            s.measure = None;
        }
        return;
    };
    let m = s.measure.take().unwrap();
    if log() {
        eprintln!(
            "[fpui preview] auto, {}: exact frame {}, {} decoder, median {:.0} ms; window {:.1} s {}, {} dropped ({:.1} expected from {:.0} s of playing with no hover), {} delayed: drops {:?}",
            m.kind,
            if f.entry.exact(s.limit_ms) { "on" } else { "off" },
            if f.entry.hardware { "hardware" } else { "software" },
            f.entry.median_ms,
            f.window.secs,
            if f.window.playing { "playing" } else { "not playing throughout" },
            f.window.drops,
            f.expected,
            s.baseline.secs,
            f.delayed,
            f.drops
        );
    }
    if let Some((_, store)) = s.store.as_mut() {
        if let Err(e) = store.put(&m.kind, f.entry) {
            eprintln!("[fpui preview] the verdict for {} was not kept: {e}", m.kind);
        }
    }
}

/// `decoder`: the one a kept verdict names (hardware or not), so the core does not time the two again.
/// Outside the keeper's lock: `cancel` gives it up. With the core or the error, whether playback lost its
/// hardware decoder to it (the next cores are then in software, whether or not this one opened).
/// `target`: for a link, what playback opened for it ([`link_target`]); the core then also takes playback's
/// network options and its decoders are not timed.
#[allow(clippy::too_many_arguments)]
fn open(
    s: &Wanted, cancel: &AtomicBool, api: &Arc<Api>, playback: &Mutex<Option<Playback>>, path: &str, target: Option<&str>, width: u32, picture: &[String; 2],
    display: Display, adapter: LUID, decoder: Option<bool>,
) -> (Result<Arc<Preview>, String>, bool) {
    let mut render = s.options.clone();
    render.extend(PICTURE.iter().zip(picture).map(|(k, v)| (k.to_string_lossy().into_owned(), v.clone())));
    // Read while playback is still on the file (`cancel` clear), as its decoder is below.
    let carried: Vec<Arc<Carried>> = match target {
        None => Vec::new(),
        Some(target) => {
            let read = on_playback(playback, |_, raw| {
                if cancel.load(Ordering::Acquire) {
                    return Err("playback opened another file".to_string());
                }
                unsafe { link_carried(api, raw, path, target) }
            });
            match read.and_then(|r| r) {
                Ok(c) => c,
                Err(e) => return (Err(e), false),
            }
        }
    };
    let make = |hwdec: &str| -> Result<Preview, String> {
        let settings = Settings {
            hwdec: hwdec.to_string(),
            render: render.clone(),
            width,
            display,
            sdr_trc: Some(s.sdr_trc.clone()),
            gpu: None,
            adapter: None,
            luid: Some(adapter),
            play: None,
            tune: decoder.is_none() && target.is_none(),
            carried: carried.clone(),
        };
        let preview = Preview::open_or(api.clone(), target.unwrap_or(path), settings, cancel)?;
        if preview.wait_loaded_or(OPEN_WITHIN, cancel).is_none() {
            if cancel.load(Ordering::Acquire) {
                return Err("playback opened another file".into());
            }
            let e = preview.error();
            return Err(if e.is_empty() { "the preview core showed no first frame".into() } else { e });
        }
        Ok(preview)
    };
    let before = match on_playback(playback, |api, raw| unsafe { string(api, raw, c"hwdec-current") }) {
        Ok(d) => d,
        Err(e) => return (Err(e), false),
    };
    let wanted = if s.software || decoder == Some(false) { "no".to_string() } else { s.hwdec.clone() };
    if log() {
        eprintln!("[fpui preview] opening with hwdec '{wanted}' (kept verdict: {decoder:?}) for {display:?} and playback's {:?}", s.options);
    }
    let mut made = make(&wanted);
    // Playback first, whether or not the core opened: one that took playback's decoder and then showed no
    // frame took it all the same. Playback is read and asked again under its lock and only while `cancel`
    // is clear: `close` sets it under that lock before playback opens another file, whose decoder this core
    // did not take and whose `hwdec` this one's is not.
    let current = |f: &dyn Fn(&Api, Raw) -> String| {
        on_playback(playback, |api, raw| if cancel.load(Ordering::Acquire) { Err("playback opened another file".to_string()) } else { Ok(f(api, raw)) })
            .and_then(|r| r)
    };
    let now = match current(&|api, raw| unsafe { string(api, raw, c"hwdec-current") }) {
        Ok(d) => d,
        Err(e) => return (Err(made.err().unwrap_or(e)), false),
    };
    let lost = hardware(&before) && wanted != "no" && !hardware(&now);
    if lost {
        eprintln!("[fpui preview] playback lost its hardware decoder ('{before}') to the preview core: software previews from here on");
        drop(made);
        let asked = super::cstr(&s.hwdec).and_then(|value| {
            current(&|api, raw| {
                unsafe { (api.set_property_string)(raw.0, c"hwdec".as_ptr(), value.as_ptr()) };
                String::new()
            })
        });
        made = asked.and_then(|_| make("no"));
    }
    let preview = match made {
        Ok(p) => p,
        Err(e) => return (Err(e), lost),
    };
    if log() {
        eprintln!("[fpui preview] core on {} (adapter {:08x}:{:08x})", preview.gpu().map_or_else(String::new, |g| g.name.clone()), adapter.HighPart, adapter.LowPart);
    }
    preview.on_frame(preview_layer::show);
    (Ok(Arc::new(preview)), lost)
}

/// What the last hover took, for [`wait_as_if_slow`].
static LAST_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(80);

/// `FPUI_PREVIEW_WAIT=<ms>`, a developer's switch: every hover is held back so that it takes about
/// that long in all (the last hover's own time is taken off), to judge by eye what wait is too long.
fn wait_as_if_slow() {
    let Some(want) = std::env::var("FPUI_PREVIEW_WAIT").ok().and_then(|v| v.parse::<u64>().ok()) else { return };
    let own = LAST_MS.load(std::sync::atomic::Ordering::Relaxed);
    std::thread::sleep(Duration::from_millis(want.saturating_sub(own)));
}
