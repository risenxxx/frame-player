//! mpv's picture as the backdrop of the page's glass: Skathi's layer picture (`Layer::picture`,
//! argon-chat/skathi#129, upstream since `f6a7062d`).
//!
//! `FPUI_GLASS=slang` (the default): the control bar is drawn by the `liquid-plus` effect
//! (`[SkBackdrop]`, `app/shaders/liquid-plus.slang`) with no native view. The video layer
//! (`<sk-layer name="video">`, child.rs) names [`picture`] as its picture; while the bar's effect
//! reads it (`info().visible`), the render thread hands each drawable to that surface in the command
//! buffer that presents it (backdrop.m). Skathi copies it after a GPU wait on our event and
//! composites it under the page in the snapshot the effect samples.
//!
//! Present-with-page (on by default, `FPUI_GLASS_SYNC`, see `sync_mode`): while the page takes the
//! pictures, the drawable is held and presented with the page frame that took it
//! ([`page_submitted`], from `Layer::frame_submitted`), so glass and video change on the same
//! refresh; 50 ms fallback.
//!
//! The strip (`FPUI_GLASS_STRIP`, CSS px, default 320; 0 = the whole picture): only the bottom of
//! the drawable is handed over, as on Windows, where the whole 4K picture cost about 140 MB private
//! and 55 MB GPU memory in fullscreen. The `<sk-layer>` fits the strip with `object-fit: contain;
//! object-position: 50% 100%` (Root.svelte): it is as wide as the box, so it lands on the bottom
//! `strip` rows of the video at scale 1. The video's own letterboxing is inside the drawable, so it
//! is copied as it is. ASSUMPTION: the control bar is the only backdrop reader and lies, with its
//! effect's reach, within the strip; a reader higher up sees no video (FPUI_GLASS_STRIP=0 for the
//! measurement presets that place readers elsewhere).

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

extern "C" {
    fn fp_backdrop_prepare(
        cb: *mut c_void,
        src: *mut c_void,
        strip: u32,
        released: u64,
        out: *mut *mut c_void,
        event: *mut *mut c_void,
        value: *mut u64,
        hdr: *mut i32,
    ) -> i32;
    fn fp_backdrop_set_release(slot: i32, value: u64);
    fn fp_backdrop_bytes() -> i64;
    fn fp_backdrop_trim(released: u64);
    fn fp_backdrop_flush_held() -> u64;
    fn fp_backdrop_held_seq() -> u64;
    fn fp_backdrop_tex_size(tex: *mut c_void, w: *mut u32, h: *mut u32);
    fn fp_backdrop_release_held(upto: u64, page: u64, at: f64);
    fn fp_backdrop_not_before() -> f64;
    fn fp_backdrop_hold(drawable: *mut c_void, seq: u64, fallback_ms: f64);
    fn fp_backdrop_hold_stats(out: *mut i64, ms: *mut f64);
    fn fp_backdrop_watch_window(window: *mut c_void);
}

thread_local! {
    /// The render thread's: the drawable `on_present` just handed over should be held (its sequence).
    static HOLD: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
}

/// Present-with-page. Measured on 0.9 (M3 Max, 120 Hz, bar shown): the page reaches the screen
/// about 40 ms after its submit (Skathi's display link), so a drawable presented with the page's
/// submit (`FPUI_GLASS_SYNC=1`) leaves the glass behind (0/60 captures in sync at 2160p60, 40/60
/// at 1080p24) and made playback uneven, while one presented for the page frame's display target
/// (`at`, Skathi d438b7d5's `LayerFrame.target_present_at`) matches (51/60 at 1080p24 and while
/// scrubbing) but puts the video 60-77 ms behind the audio while playing and starves the
/// drawable pool at 60 fps.
///
/// So with the display link (`FPUI_FRAME_SOURCE=link` or `auto`) the target is right only while
/// paused (seeks, scrubbing, frame steps, paused redraws), where no audio plays and frames are
/// sparse: `FPUI_GLASS_SYNC=paused`, the default until 2.0.0-beta.35.
///
/// The default since beta.36 is `at`, always, together with the window's
/// `MetalFrameSource::NextDrawable` (app.rs): there a page frame has no target and the held drawable
/// goes at the submit of the page frame that took its picture, which costs the video a few
/// milliseconds instead of 60-77 (below).
/// `FPUI_GLASS_SYNC`: `at` at the target always, `paused` at the target while paused only, `1` at
/// the submit always, `0` never; unset, `at` with NextDrawable and `paused` with a display link
/// asked for by `FPUI_FRAME_SOURCE`.
///
/// skathi#140's comparison: with `FPUI_FRAME_SOURCE=next` (app.rs, `MetalFrameSource::NextDrawable`)
/// a page frame has no target, so `at` presents the held drawable at the submit of the page frame
/// that took its picture. Measured there (M3 Max, 120 Hz, bar shown, playing): 300 frames per 5 s
/// at 2160p60 with 2 and with 3 drawables and no mpv drops, where the display link's target gave
/// 113-115 and 255-263; the video 5-8 ms later than unheld, against 75-100 ms; the video still
/// one refresh ahead of the glass in most frames (from presented times, no captures yet); and a
/// 0.6 s stall of page and video on entering fullscreen in 4 runs of 11 with that frame source,
/// held or not. That stall was gpui's (argon-chat/skathi-gpui#4): paced frames presented outside the
/// Core Animation transaction after a synchronous one presented inside it. Fixed in Skathi since
/// 0.10; this crate carried the same change as a patch of its gpui from beta.36 until then.
///
/// What the hold costs a 60 fps video in fullscreen (measured with FPUI_VIDEO_LOG, HEVC 2160p60 at
/// 3456x2168): the page takes a median 13.5 ms there, the held drawable is out of the layer's pool
/// of two for that long, `nextDrawable` waits on most frames and mpv drops 1-2 frames in 2.3 s
/// (58.0-59.1 frames a second in 5 spans of 6; unheld 60.0 and none). A third drawable
/// (FPUI_CHILD_DRAWABLES=3) ends the drops (60.1-60.4, none) but 10-25 % of the frames then go
/// unheld and the frames reach the screen less evenly (a capture of a 2160p60 clip, 8 s: 47 and
/// 77 late intervals against 24 and 15 with two), so two stay; a shorter fallback is no cure
/// either (17 ms changed nothing, at 12 ms half the frames went without their page).
#[derive(Clone, Copy, PartialEq)]
enum Sync {
    Off,
    /// Presented right after the page frame that took its picture was submitted.
    Submit,
    /// Presented for that page frame's display target.
    Target,
    /// `Target` while mpv is paused, `Off` while it plays (`paused`).
    TargetPaused,
}

fn sync_mode() -> Sync {
    static S: OnceLock<Sync> = OnceLock::new();
    *S.get_or_init(|| match std::env::var("FPUI_GLASS_SYNC").as_deref() {
        Ok("0") | Ok("off") => Sync::Off,
        Ok("1") => Sync::Submit,
        Ok("paused") => Sync::TargetPaused,
        Ok("at") => Sync::Target,
        // Unset: what suits the window's frame source (app.rs), so FPUI_FRAME_SOURCE=auto alone
        // is beta.35's behaviour.
        _ => match std::env::var("FPUI_FRAME_SOURCE").as_deref() {
            Ok("auto") | Ok("link") => Sync::TargetPaused,
            _ => Sync::Target,
        },
    })
}

/// mpv's `pause`, as the render thread read it for the frame it presents (mpv.rs).
static PAUSED: AtomicBool = AtomicBool::new(false);

/// Render thread, before presenting a frame: whether mpv is paused.
pub fn set_paused(paused: bool) {
    PAUSED.store(paused, Ordering::Relaxed);
}

/// What this frame's hold is, if any: the mode, resolved for paused or playing.
fn hold_mode() -> Sync {
    match sync_mode() {
        Sync::TargetPaused if PAUSED.load(Ordering::Relaxed) => Sync::Target,
        Sync::TargetPaused => Sync::Off,
        m => m,
    }
}



/// Render thread: the host time an unheld present must not precede (a held drawable presented for
/// a time still ahead, `page_submitted`), or 0.
pub fn not_before() -> f64 {
    unsafe { fp_backdrop_not_before() }
}

/// Render thread, after `on_present`: `Some(seq)` when the present must be held for the page.
pub fn take_hold() -> Option<u64> {
    HOLD.with(|h| h.take())
}

/// Render thread: hold `drawable` (after its command buffer was committed) for the page.
pub fn hold(drawable: *mut c_void, seq: u64) {
    unsafe { fp_backdrop_hold(drawable, seq, 50.0) };
}

/// (page, fallback, superseded) presents of held drawables since the last call, and the time
/// held (avg, max ms).
pub fn hold_stats() -> ([i64; 3], [f64; 2]) {
    let mut o = [0i64; 3];
    let mut ms = [0f64; 2];
    unsafe { fp_backdrop_hold_stats(o.as_mut_ptr(), ms.as_mut_ptr()) };
    (o, ms)
}

/// What the page must do before a held drawable may go with it.
#[derive(Clone, Copy)]
struct Held {
    /// Our sequence (backdrop.m's hold).
    seq: u64,
    /// The picture surface's frame id.
    frame: u64,
    /// Presented for the page frame's target (else right after its submit).
    at_target: bool,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);
static SEQ: AtomicU64 = AtomicU64::new(0);
static COPYING: AtomicBool = AtomicBool::new(false);
/// The picture holds a frame (handed over since the start).
static HAS_FRAME: AtomicBool = AtomicBool::new(false);
/// `child::ms()` of the last present, and of the last redraw asked for, as f64 bits.
static LAST_PRESENT: AtomicU64 = AtomicU64::new(0);
static LAST_KICK: AtomicU64 = AtomicU64::new(0);
/// The size of the frame the picture keeps (w << 32 | h).
static KEPT_SIZE: AtomicU64 = AtomicU64::new(0);
/// The picture frame the last page frame composited (`LayerFrame.picture`), 0 for none.
static TAKEN: AtomicU64 = AtomicU64::new(0);
/// The picture frame handed over last while read; 0 after an unread one.
static HANDED: AtomicU64 = AtomicU64::new(0);
/// A video frame went to the screen while nobody read the picture and was not handed over: the
/// kept frame may be an older picture than the one on screen.
static CONTENT_STALE: AtomicBool = AtomicBool::new(false);

pub fn enabled() -> bool {
    crate::glass::mode().starts_with("slang")
}

/// The video layer's picture surface, when this run draws the bar with the Slang effect.
pub fn picture() -> Option<&'static skathi::SurfaceHandle> {
    static PICTURE: OnceLock<skathi::SurfaceHandle> = OnceLock::new();
    enabled().then(|| {
        PICTURE.get_or_init(|| {
            let surface = skathi::surface("fpui-video-picture");
            // A frame drawn without a backdrop reading the picture (the bar faded out, the effect is
            // off): a held drawable would only wait for the 50 ms fallback, a visible stall at
            // every hide. Present it now. UI thread.
            let watch = surface.on_change(|_, event| {
                if let skathi::SurfaceEvent::Changed(info) = event {
                    if !info.visible {
                        flush_held(crate::child::ms(), "the page stopped reading the picture");
                    } else if RETURNED.swap(false, Ordering::Relaxed) {
                        // The first read after the window came back (`fp_backdrop_window_seen`): a present
                        // handed over while read wakes the page for a frame that takes it.
                        crate::child::kick();
                    }
                }
            });
            // For the life of the process.
            std::mem::forget(watch);
            watch_reads(surface.clone());
            surface
        })
    })
}

/// The strip's height in CSS px (`FPUI_GLASS_STRIP`), 0 for the whole picture.
fn strip_css() -> f64 {
    static S: OnceLock<f64> = OnceLock::new();
    *S.get_or_init(|| {
        std::env::var("FPUI_GLASS_STRIP").ok().and_then(|v| v.trim().parse::<f64>().ok()).map_or(320.0, |v| v.max(0.0))
    })
}

/// The strip in the drawable's rows: CSS px times the layer's scale (the drawable is the box in
/// device px), 0 for the whole picture. A strip as tall as the drawable (the mini player) is the
/// whole picture (backdrop.m).
fn strip_rows() -> u32 {
    let css = strip_css();
    if css <= 0.0 {
        return 0;
    }
    (css * crate::child::scale()).round().max(1.0) as u32
}

/// `child::ms()` of the last hand-over, as f64 bits: the ring is kept for 2 s after it while
/// unread, so the resize steps of a start or a show do not remake it.
static LAST_HAND: AtomicU64 = AtomicU64::new(0);

/// Skathi's release event, as the render thread last asked for it: `page_submitted` runs inside
/// Skathi's present and only reads the event's value, not the surface.
static EVENT: Mutex<Option<skathi::MetalEvent>> = Mutex::new(None);

/// Render thread: Skathi's release event's value now; every copy with a release value at or under
/// it is done.
fn released(picture: &skathi::SurfaceHandle) -> u64 {
    match picture.release_event() {
        Ok(e) => {
            let v = e.signaled_value();
            *EVENT.lock().unwrap() = Some(e);
            v
        }
        Err(_) => 0,
    }
}

/// Any thread: the release event's value, from the event the render thread last had.
fn released_cached() -> u64 {
    EVENT.lock().unwrap().as_ref().map_or(0, |e| e.signaled_value())
}

/// UI thread (`Layer::frame_submitted`): a page frame was handed to Core Animation, and it
/// composited picture frame `taken` (Skathi's `LayerFrame.picture`; `None`: it read no picture).
/// A held drawable goes when that page frame took its picture or a newer one: at once
/// (`FPUI_GLASS_SYNC=1`) or for the page frame's display target (`at`, when Skathi has one); a page
/// frame that took no picture lets it go at once (the bar faded out, 690280c's case).
pub fn page_submitted(page: u64, taken: Option<u64>, target_ns: Option<u64>) {
    if picture().is_none() {
        return;
    }
    TAKEN.store(taken.unwrap_or(0), Ordering::Relaxed);
    let held = unsafe { fp_backdrop_held_seq() };
    if held == 0 {
        return;
    }
    let now = crate::child::ms();
    let Some(taken) = taken else {
        flush_held(now, "the page frame took no picture");
        return;
    };
    let Some(h) = *HELD.lock().unwrap() else { return };
    if h.seq != held || taken < h.frame {
        return;
    }
    // Core Animation shows a drawable at the first refresh at or after its time: 1 ms early.
    let at = match (h.at_target, target_ns) {
        (true, Some(t)) => t.saturating_sub(1_000_000) as f64 / 1e9,
        _ => 0.0,
    };
    unsafe { fp_backdrop_release_held(held, h.frame, at) };
    if log_on() {
        eprintln!("[fpui backdrop] t={now:.1} held seq {held} (picture {}) presented with page frame {page} (took {taken}) at {at:.4}", h.frame);
    }
}

/// FPUI_PAGE_LOG: the submit times (`LayerFrame.submitted_at`) of the first page frames that took
/// each picture, until `FrameEvent::Presented` names the picture.
static PAGE_SUBMITS: Mutex<std::collections::VecDeque<(u64, u64)>> = Mutex::new(std::collections::VecDeque::new());

/// UI thread (child.rs, FPUI_PAGE_LOG): a page frame that composited `picture` was submitted.
pub fn page_log_submit(picture: u64, submitted_at: u64) {
    let mut q = PAGE_SUBMITS.lock().unwrap();
    if q.back().is_some_and(|(p, _)| *p >= picture) {
        return;
    }
    q.push_back((picture, submitted_at));
    while q.len() > 256 {
        q.pop_front();
    }
}

fn page_log_take(picture: u64) -> Option<u64> {
    let mut q = PAGE_SUBMITS.lock().unwrap();
    while let Some(&(p, at)) = q.front() {
        if p > picture {
            break;
        }
        q.pop_front();
        if p == picture {
            return Some(at);
        }
    }
    None
}

/// FPUI_BENCH=1 (mpv.rs `bench::start`): the presented times of the page frames that took pictures.
pub fn bench_pages() {
    let Some(picture) = picture() else { return };
    let watch = picture.on_frame(|event| {
        if let skathi::FrameEvent::Presented { frame, shown_at, .. } = event {
            extern "C" {
                fn fp_bench_page_shown(id: u64, at: u64);
            }
            // FPUI_PAGE_LOG: from the submit of the first page frame that took this picture to
            // the refresh it was shown on.
            if let Some(submitted) = page_log_take(frame) {
                eprintln!("[page] shown picture {frame} {:.2} ms after its submit", (shown_at as f64 - submitted as f64) / 1e6);
            }
            unsafe { fp_bench_page_shown(frame, shown_at) };
        }
    });
    std::mem::forget(watch);
}

/// The picture keeps its last frame through hidden time (`on_present`). It is empty only before the
/// first copy, and older than the screen only when playback went on unread and then stopped
/// (paused behind a hidden bar). In either case, while the picture is read and nothing was
/// presented for 40 ms, ask mpv for one redraw of its current frame (`child::kick`), at most every
/// 150 ms.
fn watch_reads(picture: skathi::SurfaceHandle) {
    std::thread::Builder::new()
        .name("fpui-backdrop-watch".into())
        .spawn(move || loop {
            // Before mpv's render thread exists (mpv is created on the first open, so the start screen
            // has none) there is no frame to keep and no redraw to ask for: a slow look, not 66 wakeups
            // a second for nothing. Up within a quarter of a second of mpv.
            if crate::child::KICK.get().is_none() {
                std::thread::sleep(std::time::Duration::from_millis(250));
                continue;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
            let visible = picture.info().visible;
            if !visible
                && crate::child::ms() - f64::from_bits(LAST_HAND.load(Ordering::Relaxed)) > 2000.0
                && unsafe { fp_backdrop_bytes() } > 0
            {
                unsafe { fp_backdrop_trim(released_cached()) };
                if log_on() {
                    eprintln!("[fpui backdrop] t={:.1} unread for 2 s: ring freed ({} KiB left)", crate::child::ms(), unsafe { fp_backdrop_bytes() } / 1024);
                }
            }
            if !visible || (HAS_FRAME.load(Ordering::Acquire) && !CONTENT_STALE.load(Ordering::Relaxed)) {
                continue;
            }
            let now = crate::child::ms();
            let presented = f64::from_bits(LAST_PRESENT.load(Ordering::Relaxed));
            let kicked = f64::from_bits(LAST_KICK.load(Ordering::Relaxed));
            if now - presented > 40.0 && now - kicked > 150.0 {
                LAST_KICK.store(now.to_bits(), Ordering::Relaxed);
                if log_on() {
                    eprintln!("[fpui backdrop] t={now:.1} read with no picture: redraw asked");
                }
                crate::child::kick();
            }
        })
        .ok();
}

fn log_on() -> bool {
    static L: OnceLock<bool> = OnceLock::new();
    *L.get_or_init(|| std::env::var("FPUI_GLASS_LOG").is_ok())
}

/// Render thread: `texture` to the picture, written by `cb`. The frame id and its release value.
fn hand_over(picture: &skathi::SurfaceHandle, cb: *mut c_void, texture: *mut c_void) -> Option<(u64, u64, (u32, u32), bool)> {
    let (mut out, mut event, mut value, mut hdr) = (std::ptr::null_mut(), std::ptr::null_mut(), 0u64, 0i32);
    let slot = unsafe { fp_backdrop_prepare(cb, texture, strip_rows(), released(picture), &mut out, &mut event, &mut value, &mut hdr) };
    if slot < -1 {
        return None;
    }
    let (mut w, mut h) = (0u32, 0u32);
    unsafe { fp_backdrop_tex_size(texture, &mut w, &mut h) };
    // SAFETY: `out` is a live MTLTexture (the drawable's, or our ring's) and `event` our
    // MTLSharedEvent, both on the device the command buffer is on.
    match unsafe { picture.present_metal_texture(out, Some((event, value))) } {
        Ok(p) => {
            unsafe { fp_backdrop_set_release(slot, p.release) };
            LAST_HAND.store(crate::child::ms().to_bits(), Ordering::Relaxed);
            KEPT_SIZE.store((u64::from(w) << 32) | u64::from(h), Ordering::Relaxed);
            HAS_FRAME.store(true, Ordering::Release);
            Some((p.frame, p.release, (w, h), hdr != 0))
        }
        Err(e) => {
            static LAST: AtomicU64 = AtomicU64::new(0);
            let now = crate::child::ms();
            // One line a second at most: a Busy surface refuses every frame until it catches up.
            if now - f64::from_bits(LAST.load(Ordering::Relaxed)) > 1000.0 {
                LAST.store(now.to_bits(), Ordering::Relaxed);
                eprintln!("[fpui backdrop] t={now:.1} the picture refused a frame: {e}");
            }
            None
        }
    }
}

/// Render thread, in the command buffer that presents `texture` (the drawable's).
pub fn on_present(cb: *mut c_void, texture: *mut c_void) {
    let Some(picture) = picture() else { return };
    let now = crate::child::ms();
    let gap = now - f64::from_bits(LAST_PRESENT.swap(now.to_bits(), Ordering::Relaxed));
    if !picture.info().visible {
        flush_held(now, "unread");
        HANDED.store(0, Ordering::Relaxed);
        // Nobody reads it: stop handing frames over, but Skathi keeps the last one as the picture,
        // so glass shown again over a paused video has it from its first frame. Our ring goes 2 s
        // after the last hand-over (`watch_reads`).
        if COPYING.swap(false, Ordering::Relaxed) && log_on() {
            eprintln!("[fpui backdrop] t={now:.1} unread: copying stopped, last frame kept");
        }
        // The kept frame must stay the picture that is on screen, at its size: Skathi maps it onto
        // the layer's placement now. A present at another size (a fullscreen change or a resize,
        // which a paused mpv redraws for) or one that follows no other for 100 ms (a redraw of a
        // paused picture: a seek, the OSD, the end of a transition) is handed over even unread;
        // playing frames are not, and mark the kept one as older than the screen (`watch_reads`
        // redraws when the glass is read again).
        let (mut w, mut h) = (0u32, 0u32);
        unsafe { fp_backdrop_tex_size(texture, &mut w, &mut h) };
        let size = (u64::from(w) << 32) | u64::from(h);
        let resized = KEPT_SIZE.load(Ordering::Relaxed) != size;
        // ...and the first present after the window came back into sight (`fp_backdrop_window_seen`).
        let returned = REFRESH.swap(false, Ordering::Relaxed);
        if resized || gap > 100.0 || returned {
            let handed = hand_over(picture, cb, texture);
            CONTENT_STALE.store(handed.is_none(), Ordering::Relaxed);
            if log_on() {
                eprintln!("[fpui backdrop] t={now:.1} unread present handed over ({w}x{h}, resized {resized}, gap {gap:.0} ms, back in sight {returned}, frame {:?})", handed.map(|h| h.0));
            }
        } else {
            CONTENT_STALE.store(true, Ordering::Relaxed);
            if log_on() {
                eprintln!("[fpui backdrop] t={now:.1} present gap {gap:.1} ms unread");
            }
        }
        return;
    }
    CONTENT_STALE.store(false, Ordering::Relaxed);
    REFRESH.store(false, Ordering::Relaxed);
    // Present-with-page only while the page takes the frames: a page that still reads the picture
    // but has not taken the frame handed over last (no new picture shown since) is not composing
    // them, and a drawable held for it would wait for the next one or the 50 ms fallback — the
    // picture stalled and stepped back right after the bars hid (690280c's case).
    // The page took the frame handed over last (or a newer one): `LayerFrame.picture`.
    let last = HANDED.load(Ordering::Relaxed);
    let taking = last == 0 || TAKEN.load(Ordering::Relaxed) >= last;
    let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let handed = hand_over(picture, cb, texture);
    HANDED.store(handed.map_or(0, |h| h.0), Ordering::Relaxed);
    // Playing (or the switch off): never held, and one still held from paused time goes now — a
    // drawable presented earlier for a target still ahead is respected by `not_before`, so the
    // first playing frame neither overtakes it nor waits for a page.
    let mode = hold_mode();
    let hold = handed.is_some() && mode != Sync::Off && taking;
    if let (true, Some((frame, _, _, _))) = (hold, handed) {
        *HELD.lock().unwrap() = Some(Held { seq, frame, at_target: mode == Sync::Target });
        HOLD.with(|h| h.set(Some(seq)));
    } else {
        flush_held(now, "not taken");
    }
    if log_on() {
        let (frame, size, hdr) = handed.map_or((0, (0, 0), false), |h| (h.0, h.2, h.3));
        eprintln!(
            "[fpui backdrop] t={now:.1} present seq {seq} frame {frame} {}x{} hdr {hdr} gap {gap:.1} ms read, {}",
            size.0, size.1, if hold { "held for the page" } else { "unheld" }
        );
    }
    if !COPYING.swap(true, Ordering::Relaxed) && log_on() {
        eprintln!("[fpui backdrop] t={:.1} read: copying (ring {} KiB)", crate::child::ms(), unsafe { fp_backdrop_bytes() } / 1024);
    }
}

/// Presents a held drawable at once, ahead of the present on its way (which must not overtake it).
/// Render thread: a drawable of a new size is about to be shown with its layer's frame (child.rs
/// `first_of_size`); one still held for the page goes first.
pub fn flush_for_resize() {
    if unsafe { fp_backdrop_held_seq() } != 0 {
        flush_held(crate::child::ms(), "a new size");
    }
}

fn flush_held(now: f64, why: &str) {
    let seq = unsafe { fp_backdrop_flush_held() };
    if seq != 0 && log_on() {
        eprintln!("[fpui backdrop] t={now:.1} held seq {seq} presented ({why})");
    }
}

pub fn ring_bytes() -> i64 {
    unsafe { fp_backdrop_bytes() }
}

/// UI thread, once per window (child.rs `attach`): what the window can be seen as is followed.
pub fn watch_window(window: *mut c_void) {
    unsafe { fp_backdrop_watch_window(window) };
}

/// `FPUI_GLASS_RETURN=0`: the picture is not handed over anew when the window comes back into sight, as
/// before KNOWN-ISSUES 63.
fn return_on() -> bool {
    static R: OnceLock<bool> = OnceLock::new();
    *R.get_or_init(|| std::env::var("FPUI_GLASS_RETURN").map_or(true, |v| v != "0"))
}

/// The window can be seen (its occlusion state, as last heard).
static SEEN: AtomicBool = AtomicBool::new(true);
/// The next present is handed over although nobody reads the picture yet (render thread, `on_present`).
static REFRESH: AtomicBool = AtomicBool::new(false);
/// The picture's next first read asks for a present of its own (UI thread, the surface's watcher).
static RETURNED: AtomicBool = AtomicBool::new(false);

/// What a change of the window's being seen asks of the picture: `true` when it has to be handed over anew,
/// which is when a window that could not be seen can be again and the picture holds a frame.
fn return_refresh(was_seen: bool, seen: bool, has_frame: bool) -> bool {
    seen && !was_seen && has_frame
}

/// UI thread (backdrop.m, the window's occlusion state): the window can or cannot be seen. Unseen, the page
/// draws nothing and reads no picture, so playing frames are not handed over (`on_present`) and the kept one
/// grows old; back in sight, the page's first frame would composite that kept frame, and go on showing it
/// until the next video frame was handed over, copied and taken (measured: 20 to 61 ms of glass from the
/// moment the window left, over a video of now). So the frame on screen is drawn once more now and handed
/// over unread, to be there for the page's first frame; and should that frame come first, the picture's first
/// read asks for one present more, which wakes the page.
#[unsafe(no_mangle)]
pub extern "C" fn fp_backdrop_window_seen(seen: i32) {
    let seen = seen != 0;
    let was = SEEN.swap(seen, Ordering::Relaxed);
    if !enabled() || !return_on() || !return_refresh(was, seen, HAS_FRAME.load(Ordering::Acquire)) {
        return;
    }
    REFRESH.store(true, Ordering::Relaxed);
    RETURNED.store(true, Ordering::Relaxed);
    if log_on() {
        eprintln!("[fpui backdrop] t={:.1} the window is back in sight: redraw asked, to be handed over unread", crate::child::ms());
    }
    crate::child::kick();
}

#[cfg(test)]
mod tests {
    use super::return_refresh;

    #[test]
    fn the_picture_is_handed_over_anew_only_when_the_window_comes_back_with_a_frame() {
        assert!(return_refresh(false, true, true));
        // Still in sight (another occlusion notice with nothing changed), going out of sight, staying out.
        assert!(!return_refresh(true, true, true));
        assert!(!return_refresh(true, false, true));
        assert!(!return_refresh(false, false, true));
        // Nothing was ever handed over: there is no old picture to replace.
        assert!(!return_refresh(false, true, false));
    }
}
