//! ThumbService: thumbnails for the seekbar preview.
//!
//! The player's `src-tauri/src/thumb_service.rs` (main `d6ea334`), with Tauri taken out and nothing
//! else changed: the decode, the colour path, the grid/exact semantics, the budget (threads, duty
//! cycle, QoS, battery) and the cache format are the player's. What differs:
//! - an HDR file's cells carry a second picture, in PQ and BT.2020 (`color::yuv444_16_to_pq`), which
//!   the host draws on the preview layer where the file plays as HDR (`thumb_get_pq`; ROADMAP-v2
//!   V2-12, step 5); the cache is v7 for it;
//! - paths: the cache is version 2's own `cache/{thumbs,posters}`, never version 1's;
//! - Tauri's managed `ThumbState` is a process-wide static (`state()`);
//! - Tauri's raw `Response` is a `Vec<u8>`, which Skathi's module hands to JS as a `Uint8Array`;
//! - the `async` commands are plain blocking functions, run by `#[task]` on Skathi's pool;
//! - `ffmpeg::init()` and the log level, which the player does in lib.rs `setup`, are `init()` here.
//!
//! A separate FFmpeg session (so it does not disturb StepEngine's GOP ring):
//! a frame is decoded at the requested position into a ~320px JPEG. A
//! background storyboard warms up thumbnails across the whole file and stores
//! them in a disk cache (keyed by path + size + mtime), so reopening is instant.
//!
//! A single keyframe is not enough: on a file whose GOP is longer than the grid
//! step (a 17-second camera clip has keyframes every 5.3 s against a 0.25 s
//! step), seeking to the nearest keyframe returns the same frame for a couple
//! of dozen neighbouring cells and the preview appears stuck. So after the seek
//! the frame is refined by decoding forward to the exact position — but only
//! when it would otherwise duplicate the neighbouring cell (see `frame_at`),
//! since on a long film that would mean decoding the entire file for a
//! difference the eye cannot see.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::color;
use crate::crop;
use crate::power;
use ffmpeg::media;
use ffmpeg::software::scaling;
use ffmpeg::util::frame::video::Video;
use ffmpeg_the_third as ffmpeg;

const THUMB_WIDTH: u32 = 320;
/// The widest a poster is ever filed or decoded: a saved poster is kept at this size and every card
/// is served from it, scaled to the box the card asks for (`poster_box`).
const POSTER_WIDE: u32 = 960;
/// The narrowest box a card may ask for.
const POSTER_MIN: u32 = 64;
const JPEG_QUALITY: u8 = 78;
const MAX_BUCKETS: usize = 1000;
/// How many grid cells we would like per file (the step is clamped to
/// [MIN_INTERVAL, MAX_INTERVAL] regardless).
const TARGET_BUCKETS: f64 = 240.0;
const MIN_INTERVAL: f64 = 0.25;
const MAX_INTERVAL: f64 = 10.0;
/// Safety valve for files with a pathologically long GOP: the maximum number
/// of frames decoded forward while refining a thumbnail to the exact position.
const MAX_FORWARD_FRAMES: u32 = 900;
/// Thread ceiling for the thumbnail decoder. Scaling by core count took three
/// cores on 4K60 and stole them from playback — the storyboard is in no hurry,
/// the player is.
const DECODE_THREADS: usize = 3;
/// Duty cycle of the background storyboard: after each cell it rests for
/// 1/YIELD_RATIO of the time that cell took, but never longer than
/// MAX_YIELD_MS. Needed even with lowered QoS — Windows and Linux have no QoS
/// classes at all.
///
/// The ratio was tuned twice: 1:1 (rest equals work) together with
/// QOS_BACKGROUND was too much, and a three-minute 4K60 storyboard crawled for
/// minutes.
const YIELD_RATIO: u32 = 3;
const MAX_YIELD_MS: u64 = 120;
/// The same duty cycle on battery, where the trade is the other way round: the
/// storyboard rests *twice* as long as it works, so a pass costs roughly a
/// third of a core instead of two and takes about three times as long.
///
/// Both halves are needed. Measured on a 4K HEVC file, an expensive cell takes
/// ~1.3 s, so on mains the 120 ms ceiling — not the 1:3 ratio — is what
/// actually decides the rate: 1.3 s of work against 120 ms of rest is a ~90 %
/// duty cycle, which is the 164–208 % of processor a fresh 4K file spends for
/// its first ~40 seconds. Raising the ratio without raising the ceiling would
/// change nothing at all on exactly the files where this matters.
const BATTERY_YIELD_MULT: u32 = 2;
const BATTERY_MAX_YIELD_MS: u64 = 2000;
/// Past this distance, decoding forward is certainly costlier than a new seek.
const MAX_CONTINUE_SECS: f64 = 6.0;
/// The same, for the exact hover preview. Much tighter than MAX_CONTINUE_SECS:
/// there the bound is the grid step, here a keyframe seek puts us at most one
/// GOP behind the target, so continuing forward only pays off over distances
/// shorter than a typical GOP.
const MAX_EXACT_CONTINUE_SECS: f64 = 1.0;
const PTS_EPS: f64 = 1e-4;
/// "KTB6". v3 was the bump for keyframe-only caches (v2 held duplicates instead
/// of frames at the requested positions on long-GOP files). v4 is when the
/// source path joined the header: the file
/// name is a hash of path + size + mtime, so without the path inside there was
/// no way to answer "which cached storyboards belong to this folder" — and that
/// is exactly what excluding a folder has to be able to do. **v5 is the colour
/// conversion** (`color.rs`): the cache key is a hash of the file, not of how it
/// was decoded, so without a bump every storyboard already on disk would keep
/// serving frames made with the wrong matrix — permanently, and for exactly the
/// files the change was made for, since a Dolby Vision release is one somebody
/// has already hovered over. Old caches are simply not read and get regenerated
/// in the background. **v6 is the exposure calibration in `DOLBY_WHITE`**, and
/// the rule generalises: this cache is keyed by the file, so *any* change to
/// how a frame is turned into a picture has to come with a bump, or the files
/// the change was for keep the answer it replaced. **v7 carries a second picture per
/// cell for an HDR file**, its PQ cell (`color::yuv444_16_to_pq`): the storyboard
/// shown in HDR on the preview layer (ROADMAP-v2 V2-12, step 5).
const CACHE_MAGIC: u32 = 0x4B54_4237;

// ---- A budget for every read outside playback -----------------------------
//
// libavformat bounds nothing one call reads. A Matroska file whose seek lands in a hole of an
// incomplete download (a sparse file: the holes read back as zeros, at memory speed and with no disk
// I/O) resyncs byte by byte towards the end of the file: measured, ~10.7 GiB read at a full core for
// ~22 s for one start-screen card, on every launch. Every session here is opened with an interrupt
// callback (`ReadGuard`) that ends such a read, and a poster's decode has a deadline as well.

/// What a session may read without the demuxer handing over one packet, for the storyboard, the hover
/// and the black bars: far more than a healthy seek reads (a Matroska file without cues reads its way
/// to the target: ~100 MB for ten seconds of an 80 Mbit/s remux), while a hole of zeros goes by at
/// ~500 MiB/s, so this ends one in half a second. Bytes, not time: a slow disk does not cut a hover.
const STALL_BYTES: i64 = 256 << 20;
/// The same for a poster, which reads one keyframe from its seek on. Measured (`poster_smoke`, 18
/// healthy files, 2160p HEVC HDR/DV WEB-DL, an 80 Mbit/s UHD remux, AVI, MP4): 0.9–12 MB read in all,
/// open included.
const POSTER_STALL_BYTES: i64 = 64 << 20;
/// How long a poster's decode may take, open to frame. The same files took 19–197 ms each, cold or
/// warm alike (NVMe; the 4K HEVC keyframe's decode is most of it), so a slower disk keeps several
/// times that. A decode past it is not remembered as a failure (`poster_outcome`).
const POSTER_DEADLINE: std::time::Duration = std::time::Duration::from_millis(1500);

/// Why a guarded read was stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Trip {
    No,
    /// Too many bytes read without a packet: what a hole of zeros looks like (`STALL_BYTES`).
    Stalled,
    /// Past the deadline (`POSTER_DEADLINE`): a slow or sleeping disk as much as a bad file.
    Late,
}

/// The decision of the interrupt callback, pure: `read` bytes since the last packet against `stall`,
/// and the clock against the deadline.
fn read_budget(read: i64, stall: i64, now: std::time::Instant, deadline: Option<std::time::Instant>) -> Trip {
    if read > stall {
        Trip::Stalled
    } else if deadline.is_some_and(|d| now >= d) {
        Trip::Late
    } else {
        Trip::No
    }
}

/// The budget of one session's reads: what its interrupt callback (`guard_interrupt`) consults at
/// every read FFmpeg makes from the file (each `ffurl_read`, about every 32 KB). Once tripped it stays
/// tripped, so every read after it fails at once and the call under way unwinds.
struct ReadGuard {
    /// The context being read, null until `open_input` has allocated it.
    ctx: std::sync::atomic::AtomicPtr<ffmpeg::ffi::AVFormatContext>,
    /// `bytes_read` of the context's I/O at the last packet.
    mark: std::sync::atomic::AtomicI64,
    stall: i64,
    deadline: Option<std::time::Instant>,
    tripped: std::sync::atomic::AtomicU8,
}

impl ReadGuard {
    fn new(stall: i64, deadline: Option<std::time::Duration>) -> Arc<Self> {
        Arc::new(ReadGuard {
            ctx: std::sync::atomic::AtomicPtr::new(std::ptr::null_mut()),
            mark: std::sync::atomic::AtomicI64::new(0),
            stall,
            deadline: deadline.map(|d| std::time::Instant::now() + d),
            tripped: std::sync::atomic::AtomicU8::new(0),
        })
    }

    /// How many bytes the context's I/O has read in all; 0 before it has one.
    fn bytes_read(&self) -> i64 {
        let ctx = self.ctx.load(Ordering::Relaxed);
        if ctx.is_null() {
            return 0;
        }
        // SAFETY: `ctx` is the context this guard was installed in, set by `open_input` right after
        // allocating it and read only while it is open: by its own interrupt callback (FFmpeg's thread
        // reading it) and by its session, which owns it, between calls into it.
        unsafe {
            let pb = (*ctx).pb;
            if pb.is_null() { 0 } else { (*pb).bytes_read }
        }
    }

    /// The demuxer handed over a packet: what was read up to here was data.
    fn progress(&self) {
        self.mark.store(self.bytes_read(), Ordering::Relaxed);
    }

    /// Bytes read since the last packet.
    fn unproductive(&self) -> i64 {
        self.bytes_read() - self.mark.load(Ordering::Relaxed)
    }

    fn tripped(&self) -> Trip {
        match self.tripped.load(Ordering::Relaxed) {
            0 => Trip::No,
            1 => Trip::Stalled,
            _ => Trip::Late,
        }
    }

    /// The callback's body: true stops the read under way, and every one after it.
    fn interrupt(&self) -> bool {
        if self.tripped() != Trip::No {
            return true;
        }
        match read_budget(self.unproductive(), self.stall, std::time::Instant::now(), self.deadline) {
            Trip::No => false,
            trip => {
                self.tripped.store(if trip == Trip::Stalled { 1 } else { 2 }, Ordering::Relaxed);
                true
            }
        }
    }
}

extern "C" fn guard_interrupt(opaque: *mut std::ffi::c_void) -> std::ffi::c_int {
    // SAFETY: `opaque` is the `ReadGuard` `open_input` installed, which the session keeps alive (an
    // `Arc` dropped after the context). It does not panic, and a panic must not cross into C anyway.
    let guard = unsafe { &*(opaque as *const ReadGuard) };
    std::ffi::c_int::from(guard.interrupt())
}

/// `ffmpeg::format::input` with `guard` as the context's interrupt callback from before the file is
/// opened, so probing and reading the header are under it too. The caller keeps `guard` alive for as
/// long as the context (`ThumbSession::guard`; a local outliving the context in `keyframe_gap`).
fn open_input(path: &str, guard: &Arc<ReadGuard>) -> Result<ffmpeg::format::context::Input, ffmpeg::Error> {
    let cpath = std::ffi::CString::new(path).map_err(|_| ffmpeg::Error::InvalidData)?;
    // SAFETY: the context is allocated here and either handed to `Input`, which closes it, or freed by
    // `avformat_open_input` on failure (or closed below when the stream info fails). The callback's
    // opaque pointer stays valid as long as `guard` does (the caller's promise above).
    unsafe {
        let mut ps = ffmpeg::ffi::avformat_alloc_context();
        if ps.is_null() {
            return Err(ffmpeg::Error::Unknown);
        }
        (*ps).interrupt_callback = ffmpeg::ffi::AVIOInterruptCB {
            callback: Some(guard_interrupt),
            opaque: Arc::as_ptr(guard) as *mut std::ffi::c_void,
        };
        guard.ctx.store(ps, Ordering::Relaxed);
        let r = ffmpeg::ffi::avformat_open_input(&mut ps, cpath.as_ptr(), std::ptr::null(), std::ptr::null_mut());
        if r < 0 {
            guard.ctx.store(std::ptr::null_mut(), Ordering::Relaxed);
            return Err(ffmpeg::Error::from(r));
        }
        let r = ffmpeg::ffi::avformat_find_stream_info(ps, std::ptr::null_mut());
        if r < 0 {
            guard.ctx.store(std::ptr::null_mut(), Ordering::Relaxed);
            ffmpeg::ffi::avformat_close_input(&mut ps);
            return Err(ffmpeg::Error::from(r));
        }
        guard.progress();
        Ok(ffmpeg::format::context::Input::wrap(ps))
    }
}

struct ThumbSession {
    ictx: ffmpeg::format::context::Input,
    decoder: ffmpeg::decoder::Video,
    /// The last successfully decoded frame and its position in seconds.
    frame: Video,
    /// Receiver for `avcodec_receive_frame`: it calls `av_frame_unref` before
    /// any check, so decoding straight into `frame` is not an option — a failed
    /// call (EOF while decoding forward) would wipe the frame already obtained.
    scratch: Video,
    has_frame: bool,
    cur_pts: Option<f64>,
    /// `send_eof` has been sent — no new packets may follow (reset by a seek).
    eof_sent: bool,
    /// The file's GOP is longer than the grid step, so thumbnails have to be
    /// refined by decoding. Knowing this lets the storyboard run linearly
    /// instead of re-seeking the same GOP for every cell.
    refine_mode: bool,
    scaler: Option<(ffmpeg::format::Pixel, u32, u32, scaling::Context)>,
    /// How this file's colour is encoded, when swscale cannot be trusted with
    /// it. `None` is the ordinary SDR case and the fast path; see `color.rs`.
    hdr: Option<color::Hdr>,
    stream_index: usize,
    time_base: f64,
    start_offset: f64,
    out_w: u32,
    out_h: u32,
    /// A session of the storyboard's or of a hover's: an HDR frame is also made into a PQ cell.
    cells: bool,
    /// The PQ cell of the last frame encoded, when `cells` and the file is HDR: taken by the caller.
    pq: Option<Vec<u8>>,
    pq_rgb: Option<Vec<u8>>,
    /// The budget of this session's reads (`ReadGuard`): the interrupt callback of `ictx` points
    /// into it, so it is declared after `ictx` and dropped after the context is closed.
    guard: Arc<ReadGuard>,
    /// The last error a packet read ended on, other than the end of the file: the poster tells a disk
    /// that failed to read from a file that is not what it says (`poster_read_error`).
    read_error: Option<ffmpeg::Error>,
}

// SAFETY: the FFmpeg contexts inside hold raw pointers, which is all that
// keeps them from being `Send`; FFmpeg ties none of them to a thread (no
// thread-local state), and every use goes through the `Mutex` in
// `ThumbInner`, so a session moves between threads but is never used from
// two at once.
unsafe impl Send for ThumbSession {}

impl Drop for ThumbSession {
    /// The guard may outlive the context (the poster's caller holds it to read why it tripped): it
    /// must not point into a closed one. Runs before the fields drop, so `ictx` is still open here,
    /// and a callback made while it closes reads no context at all.
    fn drop(&mut self) {
        self.guard.ctx.store(std::ptr::null_mut(), Ordering::Relaxed);
    }
}

impl ThumbSession {
    fn open(path: &str) -> Result<Self, String> {
        Self::open_width(path, THUMB_WIDTH)
    }

    /// A session whose frames are at most this wide: the previews' own width.
    fn open_width(path: &str, width: u32) -> Result<Self, String> {
        Self::open_fit(path, width, u32::MAX)
    }

    /// A session whose frames fit inside `max_w` × `max_h`, keeping the picture's shape, under the
    /// storyboard's and the hover's budget (`STALL_BYTES`, no deadline).
    fn open_fit(path: &str, max_w: u32, max_h: u32) -> Result<Self, String> {
        let guard = ReadGuard::new(STALL_BYTES, None);
        let ictx = open_input(path, &guard).map_err(|e| format!("open: {e}"))?;
        Self::from_input(ictx, max_w, max_h, &guard)
    }

    /// A session over a context `open_input` opened with `guard`. Borrowed, and cloned into the
    /// session only once it is made: on an early error `ictx` closes here while the caller's `guard`
    /// is still alive, so its interrupt callback never points at a freed guard.
    fn from_input(ictx: ffmpeg::format::context::Input, max_w: u32, max_h: u32, guard: &Arc<ReadGuard>) -> Result<Self, String> {
        let stream = ictx
            .streams()
            .best(media::Type::Video)
            .ok_or("no video stream")?;
        let stream_index = stream.index();
        let tb = stream.time_base();
        let time_base = tb.numerator() as f64 / tb.denominator() as f64;
        let start_offset = {
            let st = stream.start_time();
            if st == i64::MIN {
                0.0
            } else {
                st as f64 * time_base
            }
        };
        let mut dec_ctx = ffmpeg::codec::context::Context::from_parameters(stream.parameters())
            .map_err(|e| format!("codec ctx: {e}"))?;
        // Refining a thumbnail to the exact position can decode a whole GOP,
        // so threads pay off here — but strictly bounded ones: this is
        // background work and must not claim the whole machine.
        dec_ctx.set_threading(ffmpeg::codec::threading::Config {
            kind: ffmpeg::codec::threading::Type::Frame,
            count: DECODE_THREADS,
        });
        let decoder = dec_ctx
            .decoder()
            .video()
            .map_err(|e| format!("decoder: {e}"))?;
        let (vw, vh) = (decoder.width().max(1), decoder.height().max(1));
        // Anamorphic streams (SAR != 1:1) would otherwise be stretched
        // horizontally: measure from the display width, not the pixel width.
        let sar = decoder.aspect_ratio();
        let disp_w = if sar.numerator() > 0 && sar.denominator() > 0 {
            vw as f64 * sar.numerator() as f64 / sar.denominator() as f64
        } else {
            vw as f64
        };
        let (out_w, out_h) = fit_even(disp_w, vh as f64, max_w, max_h);
        let hdr = Self::detect_hdr(&stream, &decoder);
        Ok(ThumbSession {
            ictx,
            decoder,
            frame: Video::empty(),
            scratch: Video::empty(),
            has_frame: false,
            cur_pts: None,
            eof_sent: false,
            refine_mode: false,
            scaler: None,
            hdr,
            stream_index,
            time_base,
            start_offset,
            out_w,
            out_h,
            cells: false,
            pq: None,
            pq_rgb: None,
            guard: Arc::clone(guard),
            read_error: None,
        })
    }

    /// The storyboard's and the hover's session: HDR frames get their PQ cell too.
    fn with_cells(mut self) -> Self {
        self.cells = true;
        self
    }

    /// Does this frame need the colour path in `color.rs`, or can swscale have
    /// it?
    ///
    /// **Dolby Vision is asked about first, because a profile 5 stream carries
    /// no colour tags at all** — the file this was written for reports
    /// `yuv420p10le(tv)` and nothing else, since the colour lives in the RPU.
    /// Only profile 5 (and its ancestor 4) encode the picture as IPT rather
    /// than Y'CbCr; 7 and 8 have an HDR10-compatible base layer, so they are
    /// already handled by the transfer characteristic below and must not be
    /// dragged through the IPT path.
    fn detect_hdr(
        stream: &ffmpeg::format::stream::Stream,
        decoder: &ffmpeg::decoder::Video,
    ) -> Option<color::Hdr> {
        if matches!(dolby_profile(stream), Some(4) | Some(5)) {
            return Some(color::Hdr::Dolby5);
        }
        use ffmpeg::util::color::TransferCharacteristic as Trc;
        match decoder.color_transfer_characteristic() {
            Trc::SMPTE2084 => Some(color::Hdr::Pq),
            Trc::ARIB_STD_B67 => Some(color::Hdr::Hlg),
            _ => None,
        }
    }

    fn next_video_packet(&mut self) -> Option<ffmpeg::Packet> {
        for res in self.ictx.packets() {
            let (stream, packet) = match res {
                Ok(read) => read,
                Err(e) => {
                    self.read_error = Some(e);
                    return None;
                }
            };
            // A packet of any stream is the demuxer making progress (`ReadGuard`).
            self.guard.progress();
            if stream.index() == self.stream_index {
                return Some(packet);
            }
        }
        None
    }

    fn seek_to_keyframe(&mut self, pos: f64) -> Result<(), String> {
        let ts = ((pos + self.start_offset).max(0.0) * ffmpeg::ffi::AV_TIME_BASE as f64) as i64;
        // ..=ts (inclusive!): with an exclusive bound max_ts = ts-1 < ts, and
        // avformat_seek_file rejects the call with EPERM.
        // A seek that fails reads too: its error is kept as a packet read's is, so a disk that failed
        // under it is told from a file that cannot be sought (`poster_read_error`).
        self.ictx.seek(ts, ..=ts).map_err(|e| keep_read_error(&mut self.read_error, e, "seek"))?;
        self.decoder.flush();
        self.eof_sent = false;
        self.cur_pts = None;
        Ok(())
    }

    /// Decodes the next frame into `self.frame` (false means the stream ended).
    fn decode_next(&mut self) -> Result<bool, String> {
        loop {
            if self.decoder.receive_frame(&mut self.scratch).is_ok() {
                std::mem::swap(&mut self.frame, &mut self.scratch);
                self.has_frame = true;
                // Without PTS (broken or raw streams) time-based refinement is
                // impossible — cur_pts stays None and the thumbnail degrades to
                // a keyframe.
                self.cur_pts = self
                    .frame
                    .timestamp()
                    .or(self.frame.pts())
                    .map(|ts| ts as f64 * self.time_base - self.start_offset);
                return Ok(true);
            }
            if self.eof_sent {
                return Ok(false);
            }
            match self.next_video_packet() {
                Some(packet) => self
                    .decoder
                    .send_packet(&packet)
                    .map_err(|e| format!("send_packet: {e}"))?,
                None => {
                    // Threaded decoding lags by thread_count frames — after EOF
                    // they still have to be drained.
                    let _ = self.decoder.send_eof();
                    self.eof_sent = true;
                }
            }
        }
    }

    /// The frame at `target` (`interval` is the thumbnail grid step): (pts, JPEG).
    fn frame_at(&mut self, target: f64, interval: f64) -> Result<(f64, Vec<u8>), String> {
        // The storyboard runs forward: if the file is already known to have a
        // long GOP and the session sits a little behind the target, decoding
        // forward is cheaper than a seek that re-decodes the same GOP from its
        // start.
        let continue_forward = self.refine_mode
            && self.cur_pts.is_some_and(|cur| {
                target >= cur - PTS_EPS && target - cur <= interval.min(MAX_CONTINUE_SECS) + PTS_EPS
            });

        let mut refine = true;
        if !continue_forward {
            self.seek_to_keyframe(target)?;
            if !self.decode_next()? {
                return Err("no frame decoded".into());
            }
            // Refine only if the keyframe landed further away than the grid
            // step: otherwise it is already unique for this cell, and decoding
            // a GOP is expensive (on a long film the 10 s step is usually
            // longer than the GOP, so no refinement happens).
            refine = target - self.cur_pts.unwrap_or(0.0) >= interval - PTS_EPS;
            self.refine_mode = refine;
        }
        if refine {
            let mut budget = MAX_FORWARD_FRAMES;
            while budget > 0 && self.cur_pts.is_some_and(|p| p < target - PTS_EPS) {
                budget -= 1;
                // A frame is already in hand, so an error or EOF while
                // decoding forward means stop, not lose the thumbnail.
                if !self.decode_next().unwrap_or(false) {
                    break;
                }
            }
        }
        let jpeg = self.encode_current()?;
        Ok((self.cur_pts.unwrap_or(0.0), jpeg))
    }

    /// The frame at exactly `pos`, ignoring the grid: (pts, JPEG).
    ///
    /// Used when the cursor comes to rest over the seekbar — that position is
    /// the moment being aimed at, and the grid cell containing it is up to half
    /// a step away. Measured on a 24-minute file (6 s step): the cell's frame
    /// belongs to a different scene than the one playback lands on in 37 % of
    /// hover positions even after rounding, 60 % before it.
    ///
    /// Deliberately does NOT touch `refine_mode`: that flag says what the
    /// background storyboard has to do for this file, and a hover request must
    /// not push the whole background pass into linear decoding.
    fn frame_exact_at(&mut self, pos: f64) -> Result<(f64, Vec<u8>), String> {
        let pos = pos.max(0.0);
        let can_continue = self
            .cur_pts
            .is_some_and(|cur| pos >= cur - PTS_EPS && pos - cur <= MAX_EXACT_CONTINUE_SECS);
        if !can_continue {
            self.seek_to_keyframe(pos)?;
            if !self.decode_next()? {
                return Err("no frame decoded".into());
            }
        }
        let mut budget = MAX_FORWARD_FRAMES;
        while budget > 0 && self.cur_pts.is_some_and(|p| p < pos - PTS_EPS) {
            budget -= 1;
            // A frame is already in hand, so an error or EOF while decoding
            // forward means stop, not lose the thumbnail.
            if !self.decode_next().unwrap_or(false) {
                break;
            }
        }
        let jpeg = self.encode_current()?;
        Ok((self.cur_pts.unwrap_or(0.0), jpeg))
    }

    /// The current frame, scaled to the thumbnail size and packed tight (the
    /// scaler's rows are padded). Shared by the encoder and the scorer so a
    /// candidate is scaled once, not twice.
    fn scaled_rgb(&mut self) -> Result<Vec<u8>, String> {
        if !self.has_frame {
            return Err("no frame decoded".into());
        }
        let fmt = self.frame.format();
        let (fw, fh) = (self.frame.width(), self.frame.height());
        // HDR leaves swscale doing the resize and nothing else: the target is
        // 16-bit planar YUV, which is a format change and a scale with no
        // matrix in it, and `color.rs` takes it from there.
        let target = match self.hdr {
            Some(_) => ffmpeg::format::Pixel::YUV444P16LE,
            None => ffmpeg::format::Pixel::RGB24,
        };
        let rebuild = match &self.scaler {
            Some((sf, sw, sh, _)) => *sf != fmt || *sw != fw || *sh != fh,
            None => true,
        };
        if rebuild {
            let mut ctx = scaling::Context::get(
                fmt,
                fw,
                fh,
                target,
                self.out_w,
                self.out_h,
                // heavy downscale (4K -> 320px): FAST_BILINEAR is far cheaper
                scaling::Flags::FAST_BILINEAR,
            )
            .map_err(|e| format!("scaler: {e}"))?;
            if self.hdr.is_none() {
                set_sdr_colorspace(&mut ctx, &self.frame);
            }
            self.scaler = Some((fmt, fw, fh, ctx));
        }
        let mut out = Video::empty();
        self.scaler
            .as_mut()
            .unwrap()
            .3
            .run(&self.frame, &mut out)
            .map_err(|e| format!("scale: {e}"))?;

        let (w, h) = (self.out_w as usize, self.out_h as usize);
        if let Some(kind) = self.hdr {
            // `data()` hands back bytes; the planes are 16-bit samples, and the
            // stride is in bytes, so both have to be divided by two.
            let plane = |i: usize| -> (&[u16], usize) {
                let bytes = out.data(i);
                let s = out.stride(i) / 2;
                let n = s * h;
                // SAFETY: the plane's own bytes, borrowed from `out` for as long
                // as the slice lives; FFmpeg aligns every plane to far more
                // than two bytes, and the length is clamped to the whole
                // samples the plane holds.
                let words =
                    unsafe { std::slice::from_raw_parts(bytes.as_ptr() as *const u16, n.min(bytes.len() / 2)) };
                (words, s)
            };
            let (y, sy) = plane(0);
            let (u, su) = plane(1);
            let (v, sv) = plane(2);
            let primaries = match self.frame.color_primaries() {
                ffmpeg::util::color::Primaries::BT709 => color::Primaries::Bt709,
                _ => color::Primaries::Bt2020,
            };
            let full = self.frame.color_range() == ffmpeg::util::color::Range::JPEG;
            self.pq_rgb = self.cells.then(|| color::yuv444_16_to_pq([y, u, v], [sy, su, sv], w, h, kind, primaries, full));
            return Ok(color::yuv444_16_to_srgb(
                [y, u, v],
                [sy, su, sv],
                w,
                h,
                kind,
                primaries,
                full,
            ));
        }
        let stride = out.stride(0);
        let row = w * 3;
        let data = out.data(0);
        let mut tight = Vec::with_capacity(row * h);
        for y in 0..h {
            tight.extend_from_slice(&data[y * stride..y * stride + row]);
        }
        Ok(tight)
    }

    fn encode_current(&mut self) -> Result<Vec<u8>, String> {
        self.pq_rgb = None;
        let tight = self.scaled_rgb()?;
        let jpeg = jpeg_of(&tight, self.out_w, self.out_h)?;
        self.pq = match self.pq_rgb.take() {
            Some(rgb) => Some(jpeg_of(&rgb, self.out_w, self.out_h)?),
            None => None,
        };
        Ok(jpeg)
    }
}

/// Tight RGB24 → JPEG. A PQ cell is a JPEG too: its bytes are PQ code values, which nothing but the
/// preview layer reads (`thumb_get_pq`).
fn jpeg_of(rgb: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode(rgb, w, h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("jpeg: {e}"))?;
    Ok(jpeg)
}

/// The Dolby Vision profile this stream declares, if any.
///
/// FFmpeg 8 keeps stream-level side data on the codec parameters
/// (`coded_side_data`), not on `AVStream` where it used to live — the crate's
/// own `Stream::side_data` reads the old field and finds nothing. The payload
/// is an `AVDOVIDecoderConfigurationRecord`, i.e. a struct rather than the raw
/// box bytes, so the profile is a field read and not a bit unpack.
fn dolby_profile(stream: &ffmpeg::format::stream::Stream) -> Option<u8> {
    /// `dovi_meta.h` is outside the sys crate's bindings, and the record is
    /// nine bytes of `uint8_t` whose order is fixed by the Dolby specification
    /// the header cites — so it is declared here rather than reached for. Only
    /// the length is trusted from outside: the size check below is what makes
    /// reading this pointer safe if FFmpeg ever grows the struct.
    #[repr(C)]
    struct DoviRecord {
        version_major: u8,
        version_minor: u8,
        profile: u8,
        level: u8,
        rpu_present: u8,
        el_present: u8,
        bl_present: u8,
        bl_signal_compatibility_id: u8,
        md_compression: u8,
    }
    // SAFETY: the stream's codec parameters, alive while `stream` is borrowed;
    // `coded_side_data` is an array of `nb_coded_side_data` entries, each
    // payload `size` bytes long — checked against the record before it is
    // read, and the record is all `u8`, so any alignment does.
    unsafe {
        let par = stream.parameters();
        let par = par.as_ptr();
        if par.is_null() {
            return None;
        }
        let list = (*par).coded_side_data;
        let n = (*par).nb_coded_side_data;
        if list.is_null() || n <= 0 {
            return None;
        }
        for i in 0..n as isize {
            let sd = &*list.offset(i);
            if sd.type_ != ffmpeg::sys::AVPacketSideDataType::DOVI_CONF {
                continue;
            }
            if sd.data.is_null() || sd.size < std::mem::size_of::<DoviRecord>() {
                return None;
            }
            return Some((*(sd.data as *const DoviRecord)).profile);
        }
        None
    }
}

/// Tell swscale what the frame's colour actually is.
///
/// Without this it uses its own default coefficients — BT.601 — for everything,
/// which is a hue error on every BT.709 file and a large one on anything wider.
/// Measured on a BT.2020 frame: up to 32/255 out on the green channel. The
/// destination is RGB, so it is full range by definition; a failure to set the
/// details is not worth reporting, since what follows is exactly the behaviour
/// there was before.
fn set_sdr_colorspace(ctx: &mut scaling::Context, frame: &Video) {
    use ffmpeg::util::color::{Range, Space};
    let src = match frame.color_space() {
        Space::BT709 => ffmpeg::sys::SWS_CS_ITU709,
        Space::BT2020NCL | Space::BT2020CL => ffmpeg::sys::SWS_CS_BT2020,
        Space::SMPTE240M => ffmpeg::sys::SWS_CS_SMPTE240M,
        Space::FCC => ffmpeg::sys::SWS_CS_FCC,
        Space::BT470BG | Space::SMPTE170M => ffmpeg::sys::SWS_CS_ITU601,
        // Unspecified is the common case for SD and for anything hand-muxed,
        // and BT.709 is the right guess for everything this player will meet:
        // swscale's own default of 601 is a guess about videotapes.
        _ => ffmpeg::sys::SWS_CS_ITU709,
    };
    let full = i32::from(frame.color_range() == Range::JPEG);
    // SAFETY: a live scaler context borrowed mutably for the call, and the
    // coefficient tables `sws_getCoefficients` returns, static in libswscale.
    unsafe {
        let coeff = ffmpeg::sys::sws_getCoefficients(src);
        let dst = ffmpeg::sys::sws_getCoefficients(ffmpeg::sys::SWS_CS_ITU709);
        ffmpeg::sys::sws_setColorspaceDetails(
            ctx.as_mut_ptr(),
            coeff,
            full,
            dst,
            1,
            0,
            1 << 16,
            1 << 16,
        );
    }
}

struct ThumbInner {
    path: String,
    session: Option<ThumbSession>,
    interval: f64,
    /// Known only once `thumb_start` has run; 0 until then. Needed to keep
    /// rounding from addressing a cell past the end of the file.
    duration: f64,
    /// bucket -> (pts, jpeg)
    thumbs: HashMap<u32, (f64, Vec<u8>)>,
    /// bucket -> the cell's PQ picture, for an HDR file only (`color::yuv444_16_to_pq`).
    pq: HashMap<u32, Vec<u8>>,
    cache_file: Option<PathBuf>,
    /// `cache_epoch()` when `cache_file` was chosen: a clear of the cache since
    /// then revokes saving this storyboard (`commit_cache_write`).
    epoch: u64,
    dirty: bool,
}

impl Default for ThumbInner {
    fn default() -> Self {
        ThumbInner {
            path: String::new(),
            session: None,
            interval: 5.0,
            duration: 0.0,
            thumbs: HashMap::new(),
            pq: HashMap::new(),
            cache_file: None,
            epoch: 0,
            dirty: false,
        }
    }
}

#[derive(Default)]
pub struct ThumbState {
    inner: Arc<Mutex<ThumbInner>>,
    generation: Arc<AtomicU64>,
    /// Number of pending hover requests: background generation yields to them.
    pending: Arc<AtomicU64>,
}

/// How far apart `path`'s keyframes are, s (preview_verdict.rs `keyframe_gap`), from the container's
/// index and without decoding: the file is opened, sought once to its middle (Matroska reads its cues
/// at the first seek; MP4's sample table is there from the start) and closed. `None` for a file with no
/// index to speak of (a raw stream, a transport stream): the preview's Auto then takes it as ordinary.
pub fn keyframe_gap(path: &str) -> Option<f64> {
    // Declared before the context, so dropped after it (`open_input`).
    let guard = ReadGuard::new(STALL_BYTES, None);
    let mut ictx = open_input(path, &guard).ok()?;
    let (index, time_base) = {
        let stream = ictx.streams().best(media::Type::Video)?;
        let tb = stream.time_base();
        (stream.index(), tb.numerator() as f64 / tb.denominator().max(1) as f64)
    };
    let middle = ictx.duration().max(0) / 2;
    // ..=ts (inclusive), as every seek here: an exclusive bound is refused with EPERM.
    let _ = ictx.seek(middle, ..=middle);
    let mut times = Vec::new();
    // SAFETY: the stream belongs to `ictx`, alive for the whole block, and each entry is read before
    // the next call that takes the stream.
    unsafe {
        let st = *(*ictx.as_ptr()).streams.add(index);
        for i in 0..ffmpeg::ffi::avformat_index_get_entries_count(st) {
            let e = ffmpeg::ffi::avformat_index_get_entry(st, i);
            if !e.is_null() && (*e).flags() & ffmpeg::ffi::AVINDEX_KEYFRAME != 0 {
                times.push((*e).timestamp as f64 * time_base);
            }
        }
    }
    if std::env::var_os("FPUI_PREVIEW_LOG").is_some() {
        eprintln!("[fpui preview] keyframes in the index of stream {index}: {} (first {:?})", times.len(), times.iter().take(6).collect::<Vec<_>>());
    }
    crate::preview_verdict::keyframe_gap(&mut times)
}

static STATE: std::sync::OnceLock<ThumbState> = std::sync::OnceLock::new();

/// What Tauri's `manage(ThumbState::default())` was: one per process.
pub fn state() -> &'static ThumbState {
    STATE.get_or_init(ThumbState::default)
}

/// lib.rs `setup`: `ffmpeg_the_third::init()` and the log level, once. On macOS this caps mpv's
/// libav messages too — it is the same dylib, as in the player (docs/rules/thumbnails.md).
pub fn init() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = ffmpeg::init();
        ffmpeg::util::log::set_level(ffmpeg::util::log::Level::Error);
        sweep_leftovers();
    });
}

/// Version 1's `portable::cache_dir(app)`: version 2's own (`commands::cache_dir`).
fn cache_dir() -> PathBuf {
    crate::commands::cache_dir()
}

fn lock(arc: &Arc<Mutex<ThumbInner>>) -> MutexGuard<'_, ThumbInner> {
    arc.lock().unwrap_or_else(|p| p.into_inner())
}

// ---- Private paths --------------------------------------------------------
// Folders inside which the player leaves no traces on disk. Kept in a static
// rather than in Tauri state, because the check is needed deep in the cache
// layer, where no AppHandle reaches.

#[derive(Default)]
struct PrivacyState {
    /// History is off entirely — everything is private, folders are not consulted.
    all: bool,
    roots: Vec<String>,
}

static PRIVACY: std::sync::OnceLock<Mutex<PrivacyState>> = std::sync::OnceLock::new();

fn privacy() -> &'static Mutex<PrivacyState> {
    PRIVACY.get_or_init(|| Mutex::new(PrivacyState::default()))
}

/// Whether the file lives inside a private folder. Matching is on a path
/// component boundary — otherwise "/Movies" would swallow "/Movies2" — and
/// case-insensitive: macOS and Windows file systems are so by default.
pub fn is_private(path: &str) -> bool {
    let state = privacy().lock().unwrap_or_else(|e| e.into_inner());
    if state.all {
        return true;
    }
    state.roots.iter().any(|root| path_under(path, root))
}

/// Is `path` inside `root`? Matching is on a component boundary — otherwise
/// "/Movies" would swallow "/Movies2" — and case-insensitive, because macOS and
/// Windows file systems are so by default. Mirrored in JS (`isPrivatePath`);
/// change one, change the other.
pub(crate) fn path_under(path: &str, root: &str) -> bool {
    // Separators normalized on **both** sides, matching the JS twin
    // (`pathUnder` in history.svelte.ts). The two strings come from different
    // places — a folder picked in the OS dialog against whatever mpv reports as
    // `path` — and on Windows they disagree about the slash direction. Accepting
    // either only on the *path* side, which is what this did, leaves a root
    // spelled `E:\Films` failing to match `E:/Films/a.mkv`: a privacy root that
    // does not match is a leak, so this is the one comparison that must not be
    // laxer than the queue's `samePath`, which has normalized all along.
    let norm = |s: &str| s.to_lowercase().replace('\\', "/");
    let root = norm(root);
    let root = root.trim_end_matches('/');
    if root.is_empty() {
        return false;
    }
    let p = norm(path);
    p == root || p.starts_with(&format!("{root}/"))
}

/// Held by every purge of the disk caches (a folder excluded, the cache
/// cleared, one file forgotten) and around every commit of a write to them, so
/// that a write prepared before a purge cannot land after it
/// (`commit_cache_write`). What it guards is when each purge happened.
static CACHE_GATE: Mutex<Purges> = Mutex::new(Purges { count: 0, cleared: 0, forgotten: None });

/// The purges, counted: a writer notes the count when it starts
/// (`cache_epoch`), and its commit is refused if a purge that covers its
/// source came after that.
struct Purges {
    count: u64,
    /// The count at the last clear of the caches.
    cleared: u64,
    /// The count at which each path — a file, or a folder for everything in
    /// it — was last forgotten; emptied by a clear,
    /// which revokes everything older anyway.
    forgotten: Option<HashMap<String, u64>>,
}

fn cache_gate() -> MutexGuard<'static, Purges> {
    CACHE_GATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// `Purges::count`, mirrored for reading without the gate: a purge holds the gate while it deletes
/// files (a whole cache, for a clear), and the page reads the count on its own thread as it asks for
/// a poster (`host/thumbs.ts`), which must not wait for that. Written only under the gate, by
/// `bump`, before the purge deletes anything: a writer that read the old count is refused at its
/// commit (which takes the gate, so it comes after the deletions), and one that read the new count
/// started after the purge, exactly as if it had waited for the gate.
static PURGE_COUNT: AtomicU64 = AtomicU64::new(0);

/// One more purge, under the gate: the count it is known by.
fn bump(gate: &mut Purges) -> u64 {
    gate.count += 1;
    PURGE_COUNT.store(gate.count, Ordering::SeqCst);
    gate.count
}

/// What a writer notes when it starts making something for the disk caches.
pub(crate) fn cache_epoch() -> u64 {
    PURGE_COUNT.load(Ordering::SeqCst)
}

/// The purge count a page request carried (`cache_epoch`, read synchronously when the page asked), as
/// the host's methods take numbers: `None` for anything that is not a whole count.
pub fn request_epoch(at: f64) -> Option<u64> {
    (at.is_finite() && at >= 0.0 && at.fract() == 0.0).then_some(at as u64)
}

/// Runs `commit` (the rename that puts a finished file in place) only if
/// `source` is still not private, and neither the caches were cleared nor
/// `source` forgotten since `epoch`, under the gate the purges hold. The page
/// sets the private folders before it purges one, so a write either commits
/// before the purge (and the purge removes it) or sees the folder private and
/// drops itself.
pub(crate) fn commit_cache_write(source: &str, epoch: u64, commit: impl FnOnce() -> bool) -> bool {
    commit_write(source, None, epoch, commit)
}

/// `commit_cache_write` for a saved poster or its failure mark, which also belong to an entry: refused
/// as well when that entry's poster was forgotten since `epoch` (`forget_poster`), as a capture or a
/// decode under way when its entry left the list would otherwise file it after the removal.
fn commit_write(source: &str, id: Option<&str>, epoch: u64, commit: impl FnOnce() -> bool) -> bool {
    let gate = cache_gate();
    let forgotten = gate.forgotten.iter().flatten().any(|(what, at)| *at > epoch && path_under(source, what));
    let entry_forgotten = id.is_some_and(|id| gate.forgotten.as_ref().and_then(|f| f.get(&poster_revocation(id))).is_some_and(|at| *at > epoch));
    if is_private(source) || gate.cleared > epoch || forgotten || entry_forgotten {
        return false;
    }
    commit()
}

/// The key `forget_poster` revokes an entry's poster writes by, in the same table as the paths: no
/// path starts with a NUL, so `path_under` never matches it against a source.
fn poster_revocation(id: &str) -> String {
    format!("\0poster:{id}")
}

/// A temporary file of a cache write: it holds what the finished file would,
/// so every purge takes it too.
fn is_tmp(path: &Path) -> bool {
    path.extension().and_then(|s| s.to_str()) == Some("tmp")
}

/// A hash of the source's path alone, which both caches' temporary files start
/// with (and the fingerprints' own names are): what a file is forgotten by,
/// with nothing to read and whether or not the file is still there.
pub(crate) fn path_hash(path: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut h);
    h.finish()
}

/// `<path hash>.<pid>-<n>.tmp`: the source it holds, the process writing it.
pub(crate) fn tmp_name(source: &str) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!("{:016x}.{}-{}.tmp", path_hash(source), std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Removes `dir`'s temporary files: those of `source` when one is given, else
/// those of every process but this one — what an interrupted write left (run
/// once at start, `sweep_leftovers`).
pub(crate) fn remove_tmps(dir: &Path, source: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let ours = format!(".{}-", std::process::id());
    let prefix = source.map(|s| format!("{:016x}.", path_hash(s)));
    for entry in entries.flatten() {
        let file = entry.path();
        if !is_tmp(&file) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let doomed = match &prefix {
            Some(prefix) => name.starts_with(prefix.as_str()),
            None => !name.contains(&ours),
        };
        if doomed {
            let _ = std::fs::remove_file(&file);
        }
    }
}

/// The temporary files a write interrupted in an earlier run left in both
/// caches (the process stopped between the write and the rename), removed once
/// per run in the background.
fn sweep_leftovers() {
    std::thread::spawn(|| {
        if let Some(dir) = thumbs_dir() {
            remove_tmps(&dir, None);
        }
        if let Some(dir) = posters_dir() {
            remove_tmps(&dir, None);
        }
        crate::intro::disk::sweep_leftovers();
    });
}

/// Delete every cached storyboard for files inside a folder.
///
/// Called when a folder is added to the exclusions: hiding those videos from
/// the start screen while their frames stay on disk is the wrong half of a
/// privacy control. This is what the source path in the cache header is for —
/// the file name is a hash, so before v4 an entry could not be attributed to a
/// folder at all.
///
/// Entries in an older format carry no path and cannot be attributed either, so
/// they are removed as well: they are unreadable to the current build anyway
/// and would otherwise be the one place an excluded video could still be found.
pub fn forget_thumbs_under(folder: String) -> usize {
    let mut gate = cache_gate();
    // One rule with forgetting and deleting: a write of a file in the folder
    // already under way is revoked, and commits only if it started after this.
    revoke(&mut gate, &folder);
    // Saved posters are the same kind of thing kept in a different file, so a
    // folder excluded from the history must take them with it — one caller,
    // both stores, or the second one is the leak nobody checks. Under the gate
    // and after the revocation, as the storyboards below are: a poster's commit
    // (`file_poster`) either landed before this and is removed here, or comes
    // after it and is refused — whatever order the page set the private folders in.
    purge_posters(&folder);
    // The openings' fingerprints are a third (intro.rs `disk`).
    crate::intro::disk::forget_under(&folder);
    let Some(dir) = thumbs_dir() else {
        return 0;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let file = entry.path();
        // Not the temporary files: one may be another video's save under way,
        // and a save of a file in this folder is revoked (above) and drops its
        // own. What an interrupted write left goes at the next start
        // (`sweep_leftovers`) or by age (`prune_dir`).
        if file.extension().and_then(|s| s.to_str()) != Some("ktb") {
            continue;
        }
        let doomed = match load_cache(&file) {
            Some((source, ..)) => path_under(&source, &folder),
            None => true,
        };
        if doomed && std::fs::remove_file(&file).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// A torrent's folder whose data the player is deleting or moving away (a
/// re-upload taking its place, torrent/storage.rs):
/// the openings' fingerprints of the files in it go with it, and so does any
/// still being made. Their names are hashes of paths that will not exist any
/// more, so this is the one time they can be found by folder.
pub fn forget_deleted_folder(dir: &Path) {
    let dir = dir.to_string_lossy();
    let mut gate = cache_gate();
    revoke(&mut gate, &dir);
    crate::intro::disk::forget_under(&dir);
}

/// `all` means history is off entirely. A separate flag rather than a `/`
/// root: such a root gets trimmed to an empty string and would match nothing.
pub fn set_private_paths(paths: Vec<String>, all: bool) {
    let mut state = privacy().lock().unwrap_or_else(|e| e.into_inner());
    state.all = all;
    state.roots = paths;
}

fn thumbs_dir() -> Option<PathBuf> {
    let dir = cache_dir().join("thumbs");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// A write already under way for `what` (a file, or anything in a folder) —
/// a fingerprint being made, a storyboard handed to its saving thread — is
/// revoked, not raced: its commit sees this (`commit_cache_write`).
fn revoke(gate: &mut Purges, what: &str) {
    let at = bump(gate);
    gate.forgotten.get_or_insert_with(HashMap::new).insert(what.to_string(), at);
}

/// Forget one file: delete its storyboard, and its opening's fingerprint, from disk.
/// Makes no folder: a cache never made has nothing to forget.
pub fn forget_thumbs(path: String) {
    let dir = cache_dir().join("thumbs");
    // The storyboard is named by the file's size and mtime, so this is asked
    // while the file is still there (`trash_file` forgets before it trashes).
    let storyboard = std::fs::metadata(&path)
        .ok()
        .map(|meta| dir.join(format!("{:016x}.ktb", source_hash(&path, meta.len(), meta.modified().ok()))));
    let mut gate = cache_gate();
    revoke(&mut gate, &path);
    if let Some(file) = storyboard {
        let _ = std::fs::remove_file(file);
    }
    remove_tmps(&dir, Some(&path));
    crate::intro::disk::forget(&path);
}

/// Delete the whole thumbnail disk cache (the "clear history" action).
pub fn clear_thumb_cache() {
    // "Clear the thumbnail cache" means every frame this player kept, and a
    // saved poster is a frame this player kept — as is a frame mpv
    // wrote and nothing filed yet.
    sweep_poster_frames();
    let mut gate = cache_gate();
    gate.cleared = bump(&mut gate);
    gate.forgotten = None;
    crate::intro::disk::clear();
    if let Some(posters) = posters_dir() {
        if let Ok(entries) = std::fs::read_dir(posters) {
            for e in entries.flatten() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let Some(dir) = thumbs_dir() else { return };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let p = e.path();
        if p.extension().and_then(|s| s.to_str()) == Some("ktb") || is_tmp(&p) {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn cache_path_for(path: &str) -> Option<PathBuf> {
    // A private file gets no cache file at all: without one, load/save_cache
    // become no-ops and thumbnails live only in session memory.
    if is_private(path) {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    let hash = source_hash(path, meta.len(), meta.modified().ok());
    Some(thumbs_dir()?.join(format!("{hash:016x}.ktb")))
}

/// The name a file's storyboard is filed under: its path, size and mtime (to
/// the second), so a file rewritten in place is a new name.
fn source_hash(path: &str, len: u64, modified: Option<std::time::SystemTime>) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut h);
    len.hash(&mut h);
    if let Some(d) = modified.and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()) {
        d.as_secs().hash(&mut h);
    }
    h.finish()
}

/// Poster frame for the start screen: [f64 pts LE][JPEG].
///
/// A throwaway session rather than the shared ThumbState: the start screen
/// shows several posters at once, and running them through the shared session
/// would reset it for every file. A ready frame from the storyboard is tried
/// first (then there is no decoding at all), and only failing that is a single
/// keyframe decoded: a poster needs speed, not precision.
///
/// `id` is the start screen's entry the poster is for, empty for any other caller (the queue, the
/// stills): with one, a decoded poster is filed under it and a file that gives none is remembered
/// (`poster_decode`).
pub fn poster_frame(path: String, pos: f64, id: String, epoch: Option<u64>) -> Result<Vec<u8>, String> {
    init();
    {
        if !std::path::Path::new(&path).exists() {
            return Err("file is gone".to_string());
        }
        if let Some(cf) = cache_path_for(&path) {
            if let Some((_, interval, map, _)) = load_cache(&cf) {
                // No duration here, and none needed: a miss simply falls
                // through to decoding a keyframe below.
                let bucket = bucket_for(pos, interval, 0.0);
                if let Some((pts, jpeg)) = map.get(&bucket) {
                    return Ok(respond(*pts, jpeg));
                }
            }
        }
        poster_decode(&id, &path, pos, None, epoch)
    }
}

/// The frame of one of the home screen's large cards: `poster_frame` decoded wider, to fit the card's
/// box in device pixels (`width`, 0 for the widest; `poster_box`). The storyboard is not asked, its
/// frames are the size of a hover preview. Filed and remembered as `poster_frame`'s.
pub fn poster_frame_wide(path: String, pos: f64, width: u32, id: String, epoch: Option<u64>) -> Result<Vec<u8>, String> {
    init();
    if !std::path::Path::new(&path).exists() {
        return Err("file is gone".to_string());
    }
    poster_decode(&id, &path, pos, Some(width), epoch)
}

/// What became of a poster's decode, for `poster_decode` to act on (pure: `poster_outcome`).
#[derive(Debug, PartialEq, Eq)]
enum PosterOutcome {
    /// A frame: shown, and filed when there is an entry to file it under.
    Frame,
    /// None, and none will come from this file as it is: remembered (`FAILED_EXT`).
    Never,
    /// None this time (a budget run out, an error reading the disk): asked again at the next launch.
    NotNow,
}

/// `decoded`: whether a frame came out; `trip`: the guard's state after it; `opened`: whether the
/// file was opened, and if not, whether the error says the file is no video FFmpeg can read (rather
/// than that the disk could not be read).
///
/// **A frame decoded while the reads stalled is not kept**: the stall may be a hole of zeros, and a
/// frame next to one is a picture of the hole. Nor is the stall remembered, as it is not proof of a
/// hole: a complete Matroska file without cues reads its way to the seek's target, and a long way
/// into a high-bitrate remux can be more than `POSTER_STALL_BYTES` of real data. Such a file is
/// skipped for the rest of the run and costs at most the budget once per launch; an incomplete
/// download is told apart before the decode where the system can tell it (`incomplete_on_disk`)
/// and remembered there. A frame decoded before the deadline ran out is kept (the forward decode to
/// the exact time stops there with a frame in hand, `frame_at`).
fn poster_outcome(decoded: bool, trip: Trip, opened: Result<(), bool>) -> PosterOutcome {
    match (decoded, trip, opened) {
        (_, Trip::Stalled, _) => PosterOutcome::NotNow,
        (true, _, _) => PosterOutcome::Frame,
        (false, Trip::Late, _) => PosterOutcome::NotNow,
        (false, Trip::No, Err(false)) => PosterOutcome::NotNow,
        (false, Trip::No, _) => PosterOutcome::Never,
    }
}

/// Keeps a read's error for `poster_read_error` and words it for the caller.
fn keep_read_error(slot: &mut Option<ffmpeg::Error>, error: ffmpeg::Error, what: &str) -> String {
    *slot = Some(error);
    format!("{what}: {error}")
}

/// What a read that ended with `error` after the file opened says, as `poster_outcome`'s `opened`: a
/// disk that stopped answering (an I/O error, a drive unplugged) is not the file's fault, and a file
/// that ends early or reads as garbage is. The guard's own stop (`Exit`) is told by the trip instead.
fn poster_read_error(error: Option<&ffmpeg::Error>) -> Result<(), bool> {
    match error {
        Some(e) if *e != ffmpeg::Error::Exit && !open_error_is_the_file(e) => Err(false),
        _ => Ok(()),
    }
}

/// Whether an open error says what the file is (no container FFmpeg reads, no stream, no decoder):
/// that does not change until the file does. Anything else may be the disk's (a file held open by
/// another program, a drive asleep or unplugged).
fn open_error_is_the_file(e: &ffmpeg::Error) -> bool {
    matches!(
        e,
        ffmpeg::Error::InvalidData
            | ffmpeg::Error::StreamNotFound
            | ffmpeg::Error::DecoderNotFound
            | ffmpeg::Error::DemuxerNotFound
            | ffmpeg::Error::PatchWelcome
    )
}

/// A poster decoded outside playback, under a budget: `POSTER_STALL_BYTES` read without a packet and
/// `POSTER_DEADLINE` from the open on (`ReadGuard`). `card`: the large card's width (`poster_box`), or
/// `None` for a small card (a hover preview's width).
///
/// With an `id` (the start screen's), the frame is decoded at the width posters are filed at, filed
/// under `id` as the frames captured during playback are (`file_poster`), and answered fitted to the
/// card, so the next launch reads it (`poster_saved`) instead of opening the file; and a file that
/// gives no poster is remembered beside the posters, keyed by its size and mtime (`FailMark`), and not
/// opened again until it changes. A decode that ran out of its budget is not remembered (a sleeping
/// disk is no reason to give up on a file, nor a long seek through real data, `poster_outcome`), only
/// for the rest of this run (`POSTER_LATE`), so the small card's retry after a large card's failure
/// does not spend the budget twice.
///
/// **The deadline is cooperative**: FFmpeg asks the interrupt callback between reads, so it bounds
/// a slow disk, not a read the system never returns from (a network share that stopped answering).
/// Such a read holds this task's worker, as the `metadata` call above would before FFmpeg is even
/// reached; the page asks for one card at a time, so it holds the cards after it too, until the
/// system gives the read up. Without an `id` (the queue's
/// and the stills' posters) nothing is remembered, not even for the run.
fn poster_decode(id: &str, path: &str, pos: f64, card: Option<u32>, asked: Option<u64>) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("file is gone: {e}"))?;
    let mark = FailMark::of(path, &meta);
    let remember = !id.is_empty();
    if remember && late_this_run(&mark) {
        return Err("no poster: this file ran out of its read budget earlier in this run".into());
    }
    if remember && failed_before(id, &mark) {
        return Err("no poster: this file gave none before".into());
    }
    // The page's count from when it asked (`request_epoch`), else now: a purge, a clear or the entry's
    // removal after it refuses the filing, even one that came while this task waited for a worker.
    let epoch = asked.map_or_else(cache_epoch, |at| at.min(cache_epoch()));
    let started = std::time::Instant::now();
    // Only the start screen's posters skip a file with holes unread: a card's frame is any frame, and
    // a marker remembers the refusal until the download changes the file. The queue's and the stills'
    // posters ask for one position, which may already be on disk while other parts are not, so they
    // go to FFmpeg with the read budget as their bound, as before the skip existed.
    if remember && incomplete_on_disk(path, &meta) {
        eprintln!("[poster] {}: an incomplete download (holes in the file), not decoded", log_name(path));
        remember_failure(id, path, &mark, epoch);
        return Err("no poster: the file is still being downloaded".into());
    }
    let (max_w, max_h) = if remember {
        poster_box(0)
    } else {
        match card {
            Some(width) => poster_box(width),
            None => (THUMB_WIDTH, u32::MAX),
        }
    };
    let guard = ReadGuard::new(POSTER_STALL_BYTES, Some(POSTER_DEADLINE));
    // Bytes read since the last packet, for the log: taken while the session is open.
    let mut read = 0;
    let (frame, opened) = match open_input(path, &guard) {
        Err(e) => (Err(format!("open: {e}")), Err(open_error_is_the_file(&e))),
        Ok(ictx) => {
            let mut read_error = None;
            let frame = ThumbSession::from_input(ictx, max_w, max_h, &guard).and_then(|mut s| {
                let r = s.frame_at(pos.max(0.0), MAX_INTERVAL);
                read = s.guard.unproductive();
                read_error = s.read_error.take();
                r
            });
            (frame, poster_read_error(read_error.as_ref()))
        }
    };
    let trip = guard.tripped();
    let outcome = poster_outcome(frame.is_ok(), trip, opened);
    if std::env::var_os("FPUI_POSTER_LOG").is_some() || outcome != PosterOutcome::Frame {
        eprintln!(
            "[poster] {}: {:?} in {} ms ({:?}; {:.1} MB read since the last packet) {}",
            log_name(path),
            outcome,
            started.elapsed().as_millis(),
            trip,
            read as f64 / 1e6,
            frame.as_ref().err().map(String::as_str).unwrap_or("")
        );
    }
    match outcome {
        PosterOutcome::Frame => {
            let (pts, jpeg) = frame?;
            if remember {
                file_decoded_poster(id, path, epoch, &jpeg);
            }
            let fitted = if remember { fit_jpeg(&jpeg, card.unwrap_or(THUMB_WIDTH))?.into_owned() } else { jpeg };
            Ok(respond(pts, &fitted))
        }
        PosterOutcome::Never => {
            if remember {
                remember_failure(id, path, &mark, epoch);
            }
            Err(frame.err().unwrap_or_else(|| "no poster: the reads found no picture".into()))
        }
        PosterOutcome::NotNow => {
            if remember && trip != Trip::No {
                POSTER_LATE.lock().unwrap_or_else(|e| e.into_inner()).insert(mark);
            }
            Err(frame.err().unwrap_or_else(|| "no poster this time".into()))
        }
    }
}

/// The name a poster's log line goes by: the file's name, never its folder, and not even that for a
/// file the player keeps no traces of (`is_private`): the chapter stills still decode those, and the
/// log is a file on disk.
fn log_name(path: &str) -> &str {
    if is_private(path) {
        return "(a private file)";
    }
    Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path)
}

/// Files a frame the start screen decoded (`poster_decode`) as a saved poster, if it may be one: the
/// degenerate frame is refused as it is from playback's (`poster_usable`), and that file is simply
/// decoded again next time. It only fills a gap: a capture filed meanwhile stays (`file_cache`). Its failure mark, if one was left by an earlier state of the file, goes.
fn file_decoded_poster(id: &str, source: &str, epoch: u64, jpeg: &[u8]) {
    let usable = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)
        .map(|img| poster_usable(img.to_rgb8().as_raw()))
        .unwrap_or(false);
    if !usable {
        return;
    }
    let Some(file) = poster_file(id) else { return };
    match file_cache(&file, source, Some(id), epoch, &poster_bytes(source, jpeg), false) {
        Ok(true) => {
            if let Some(mark) = fail_file(id) {
                let _ = std::fs::remove_file(mark);
            }
        }
        Ok(false) => {}
        Err(e) => eprintln!("[poster] filing a decoded poster failed: {e}"),
    }
}

/// Files whose decode ran out of its budget this run, time or bytes (`poster_decode`): not opened again
/// until the next launch.
static POSTER_LATE: Mutex<std::collections::BTreeSet<FailMark>> = Mutex::new(std::collections::BTreeSet::new());

fn late_this_run(mark: &FailMark) -> bool {
    POSTER_LATE.lock().unwrap_or_else(|e| e.into_inner()).contains(mark)
}

/// A file as it was when it gave no poster: its path, size and mtime, the mtime to the nanosecond the
/// file system keeps (a file rewritten within the same second to the same size is a new file too). A
/// file rewritten, or a download that went on, is a different mark, and is tried again.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct FailMark {
    path: String,
    len: u64,
    /// Nanoseconds from the Unix epoch, negative before it; `None` where the file system keeps none,
    /// and then the size alone tells a change.
    mtime: Option<i128>,
}

impl FailMark {
    fn of(path: &str, meta: &std::fs::Metadata) -> Self {
        let mtime = meta.modified().ok().map(|m| match m.duration_since(std::time::UNIX_EPOCH) {
            Ok(after) => after.as_nanos() as i128,
            Err(before) => -(before.duration().as_nanos() as i128),
        });
        FailMark { path: path.to_string(), len: meta.len(), mtime }
    }

    /// The stored form: `FAILED_MAGIC`, the path as a poster's source (`poster_bytes`), then the size,
    /// whether there is an mtime, and the mtime, little-endian.
    fn bytes(&self) -> Vec<u8> {
        let mut out = stored_bytes(FAILED_MAGIC, &self.path, &[]);
        out.extend_from_slice(&self.len.to_le_bytes());
        out.push(u8::from(self.mtime.is_some()));
        out.extend_from_slice(&self.mtime.unwrap_or(0).to_le_bytes());
        out
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        let (rest, path) = stored_parse(bytes, FAILED_MAGIC)?;
        if rest.len() != 8 + 1 + 16 {
            return None;
        }
        let len = u64::from_le_bytes(rest[..8].try_into().ok()?);
        let mtime = match rest[8] {
            0 => None,
            1 => Some(i128::from_le_bytes(rest[9..].try_into().ok()?)),
            _ => return None,
        };
        Some(FailMark { path, len, mtime })
    }
}

/// "No poster from this file": a few dozen bytes beside the posters, under the entry's hash, so that
/// everything that removes an entry's poster removes it too (`forget_poster`, `prune_posters`,
/// `purge_posters`, `clear_thumb_cache`).
const FAILED_MAGIC: &[u8; 4] = b"FPX1";
const FAILED_EXT: &str = "fpx";

fn fail_file(id: &str) -> Option<PathBuf> {
    Some(poster_file(id)?.with_extension(FAILED_EXT))
}

fn failed_before(id: &str, mark: &FailMark) -> bool {
    fail_file(id)
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| FailMark::parse(&b))
        .is_some_and(|stored| stored == *mark)
}

/// Remembers that `path` gave no poster, the way a poster is filed: a temporary file renamed under the
/// gate, refused for a private source or one forgotten or cleared since `epoch` (`file_poster`).
fn remember_failure(id: &str, path: &str, mark: &FailMark, epoch: u64) {
    let Some(file) = fail_file(id) else { return };
    if let Err(e) = file_poster(&file, path, Some(id), epoch, &mark.bytes()) {
        eprintln!("[poster] remembering a file without a poster failed: {e}");
    }
}

/// Whether the file has holes, which read back as zeros: an incomplete download a torrent client
/// preallocated as a sparse file. Windows only (the sparse attribute and the allocated size); macOS has
/// no such attribute, and the read budget covers it there. A sparse file that is complete (clients
/// leave the attribute on) has as much allocated as its length and is decoded as any other.
#[cfg(windows)]
fn incomplete_on_disk(path: &str, meta: &std::fs::Metadata) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{GetCompressedFileSizeW, FILE_ATTRIBUTE_SPARSE_FILE, INVALID_FILE_SIZE};
    if meta.file_attributes() & FILE_ATTRIBUTE_SPARSE_FILE == 0 {
        return false;
    }
    let wide: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().chain(Some(0)).collect();
    let mut high = 0u32;
    // SAFETY: `wide` is a NUL-terminated UTF-16 path and `high` a valid out pointer.
    let low = unsafe { GetCompressedFileSizeW(wide.as_ptr(), &mut high) };
    if low == INVALID_FILE_SIZE && std::io::Error::last_os_error().raw_os_error() != Some(0) {
        return false;
    }
    has_holes(meta.len(), (u64::from(high) << 32) | u64::from(low))
}

#[cfg(not(windows))]
fn incomplete_on_disk(_path: &str, _meta: &std::fs::Metadata) -> bool {
    false
}

/// More than 1 % of the file's length is not on the disk.
#[cfg_attr(not(windows), allow(dead_code))]
fn has_holes(len: u64, allocated: u64) -> bool {
    allocated < len - len / 100
}

/// How many frames `crop_detect` looks at, spread over 10–90 % of the file.
/// Eight keyframe decodes is about a second on a 4K HEVC file in software, and
/// enough that one scene cannot decide the answer (see crop.rs).
const CROP_SAMPLES: usize = 8;

/// The black bars baked into this file's picture, as the rectangle to keep:
/// `None` when there are none worth removing.
///
/// Keyframes only, never a decode forward to an exact time. Where exactly a
/// sample lands does not matter, only that the samples are far apart, and a
/// keyframe is the cheap frame to reach.
pub fn crop_detect(path: String, positions: Option<Vec<f64>>) -> Result<Option<crop::Rect>, String> {
    init();
    detect_crop(&path, positions)
}

/// `positions` are where to look, in seconds, when the caller knows better than
/// an even spread: a torrent still arriving, where only the downloaded stretches
/// hold frames and a seek into a hole decodes nothing worth measuring.
fn detect_crop(path: &str, positions: Option<Vec<f64>>) -> Result<Option<crop::Rect>, String> {
    let mut session = ThumbSession::open(path)?;
    let duration = {
        let d = session.ictx.duration();
        if d > 0 { d as f64 / ffmpeg::ffi::AV_TIME_BASE as f64 } else { 0.0 }
    };
    let positions: Vec<f64> = if let Some(p) = positions.filter(|p| !p.is_empty()) {
        p.into_iter().take(CROP_SAMPLES * 2).collect()
    } else if duration > 1.0 {
        (0..CROP_SAMPLES)
            .map(|i| duration * (0.1 + 0.8 * i as f64 / (CROP_SAMPLES - 1) as f64))
            .collect()
    } else {
        vec![0.0]
    };
    let mut frames = Vec::new();
    let mut size = None;
    for pos in positions {
        if session.seek_to_keyframe(pos).is_err() || !session.decode_next().unwrap_or(false) {
            continue;
        }
        let Some(luma) = luma_of(&session.frame) else {
            return Err(format!("unsupported pixel format {:?}", session.frame.format()));
        };
        size = Some((luma.width, luma.height));
        if let Some(bars) = crop::frame_bars(&luma) {
            frames.push(bars);
        }
    }
    let Some((w, h)) = size else {
        return Err("no frame decoded".into());
    };
    let rect = crop::combine(&frames, w, h);
    eprintln!("[crop] {} frames measured, {w}x{h} -> {rect:?}", frames.len());
    Ok(rect)
}

/// The luma plane of a decoded frame, or `None` for a layout it cannot be read
/// from: RGB, big-endian, or a sample wider than two bytes.
fn luma_of(frame: &Video) -> Option<crop::Luma<'_>> {
    let desc = frame.format().descriptor()?;
    // SAFETY: a descriptor pointer from FFmpeg's static table, valid for the
    // life of the process.
    let d = unsafe { &*desc.as_ptr() };
    let refused = ffmpeg::ffi::AV_PIX_FMT_FLAG_RGB as u64
        | ffmpeg::ffi::AV_PIX_FMT_FLAG_BE as u64
        | ffmpeg::ffi::AV_PIX_FMT_FLAG_HWACCEL as u64;
    if d.flags & refused != 0 {
        return None;
    }
    let c = d.comp[0];
    if c.plane != 0 || !(1..=2).contains(&c.step) || c.offset != 0 {
        return None;
    }
    Some(crop::Luma {
        data: frame.data(0),
        stride: frame.stride(0),
        width: frame.width() as usize,
        height: frame.height() as usize,
        bytes: c.step as usize,
        shift: c.shift as u32,
        depth: c.depth as u32,
        full_range: frame.color_range() == ffmpeg::util::color::Range::JPEG,
    })
}

/// The largest even size of a `w` × `h` picture that fits inside `max_w` × `max_h`, never enlarged.
fn fit_even(w: f64, h: f64, max_w: u32, max_h: u32) -> (u32, u32) {
    let (w, h) = (w.max(1.0), h.max(1.0));
    let scale = (f64::from(max_w) / w).min(f64::from(max_h) / h).min(1.0);
    // Rounding either side can step past its bound (720×3840 into 640×360 rounds to 68 wide and so
    // 362 high), so each is held to its own.
    let out_w = (((w * scale).round().max(2.0) as u32).min(max_w).max(2)) & !1;
    let out_h = (((out_w as f64 * h / w).round().max(2.0) as u32).min(max_h).max(2)) & !1;
    (out_w, out_h)
}

/// The box a card of `width` device pixels shows its picture in: that width by 16:9 of it, an upright
/// picture standing whole inside it. 0 asks for the widest.
///
/// **A poster is decoded at the size it is drawn.** Skathi keeps the decoded pixels of every `<img>`
/// it shows (gpui's `RenderImage`, in its asset cache) besides the texture, and an image drawn below
/// 0.8 of its size gets a second, smaller copy from its resampler on top of both. A 960 px frame on a
/// 640 px card was two textures and two pixel buffers.
fn poster_box(width: u32) -> (u32, u32) {
    let w = if width == 0 { POSTER_WIDE } else { width.clamp(POSTER_MIN, POSTER_WIDE) };
    (w, (w * 9).div_ceil(16))
}

fn respond(pts: f64, jpeg: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + jpeg.len());
    out.extend_from_slice(&pts.to_le_bytes());
    out.extend_from_slice(jpeg);
    out
}

/// Returns the source path alongside the frames — the path is what makes a
/// cache entry attributable to a folder.
/// A cache file's frames: position key → (time, JPEG).
type CachedFrames = HashMap<u32, (f64, Vec<u8>)>;
/// A cache file's PQ cells (an HDR file's): position key → JPEG of PQ code values.
type CachedPq = HashMap<u32, Vec<u8>>;

fn load_cache(file: &PathBuf) -> Option<(String, f64, CachedFrames, CachedPq)> {
    let mut f = std::fs::File::open(file).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let mut off = 0usize;
    let take = |off: &mut usize, n: usize| -> Option<&[u8]> {
        let s = buf.get(*off..*off + n)?;
        *off += n;
        Some(s)
    };
    let magic = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?);
    if magic != CACHE_MAGIC {
        return None;
    }
    let source_len = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?) as usize;
    let source = String::from_utf8(take(&mut off, source_len)?.to_vec()).ok()?;
    let count = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?);
    let interval = f64::from_le_bytes(take(&mut off, 8)?.try_into().ok()?);
    let mut map = HashMap::new();
    let mut pq = HashMap::new();
    for _ in 0..count {
        let bucket = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?);
        let pts = f64::from_le_bytes(take(&mut off, 8)?.try_into().ok()?);
        let len = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?) as usize;
        let data = take(&mut off, len)?.to_vec();
        map.insert(bucket, (pts, data));
        let len = u32::from_le_bytes(take(&mut off, 4)?.try_into().ok()?) as usize;
        if len > 0 {
            pq.insert(bucket, take(&mut off, len)?.to_vec());
        }
    }
    Some((source, interval, map, pq))
}

/// Disk cache ceiling for thumbnails. One film is a few megabytes, so this is
/// one or two hundred watched files; the oldest are evicted first.
const CACHE_BUDGET_BYTES: u64 = 256 * 1024 * 1024;

/// The cache is keyed by path + size + mtime, so a file that was overwritten
/// or renamed leaves an orphan behind — the directory never shrinks on its own.
/// Pruning is by budget: sort by mtime and delete the oldest until it fits.
fn prune_cache(dir: &std::path::Path, keep: &std::path::Path) {
    prune_dir(dir, "ktb", CACHE_BUDGET_BYTES, keep);
}

/// How old a temporary file of a cache write must be to be a leftover.
const STALE_TMP: std::time::Duration = std::time::Duration::from_secs(600);

/// `prune_cache` for any folder of files with extension `ext`: the oldest by
/// mtime are removed until the rest fit in `budget`, never `keep`.
pub(crate) fn prune_dir(dir: &std::path::Path, ext: &str, budget: u64, keep: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .filter_map(|e| {
            let e = e.ok()?;
            let path = e.path();
            let meta = e.metadata().ok()?;
            // A temporary file left by a write that never finished (the
            // process stopped between the write and the rename) goes once it
            // is older than any write takes.
            if is_tmp(&path) {
                let stale = meta.modified().ok().and_then(|m| m.elapsed().ok()).is_some_and(|age| age > STALE_TMP);
                if stale {
                    let _ = std::fs::remove_file(&path);
                }
                return None;
            }
            if path.extension().and_then(|s| s.to_str()) != Some(ext) {
                return None;
            }
            Some((
                meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                meta.len(),
                path,
            ))
        })
        .collect();

    let mut total: u64 = files.iter().map(|(_, len, _)| *len).sum();
    if total <= budget {
        return;
    }
    // Oldest first.
    files.sort_by_key(|(mtime, _, _)| *mtime);
    for (_, len, path) in files {
        if total <= budget {
            break;
        }
        // Never touch the current file's cache, even if it is the oldest:
        // the storyboard is writing to it right now.
        if path == keep {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

/// `true` when the storyboard is on disk; `false` leaves it dirty, so the next
/// save tries again (a refused commit is refused again, which costs nothing).
fn save_cache(file: &PathBuf, source: &str, epoch: u64, interval: f64, thumbs: &HashMap<u32, (f64, Vec<u8>)>, pq: &HashMap<u32, Vec<u8>>) -> bool {
    let mut out = Vec::new();
    out.extend_from_slice(&CACHE_MAGIC.to_le_bytes());
    // The video this belongs to. Only ever read to decide whether the entry is
    // inside a folder the viewer has excluded — the cache is still addressed by
    // the hashed name.
    let named = source.as_bytes();
    out.extend_from_slice(&(named.len() as u32).to_le_bytes());
    out.extend_from_slice(named);
    out.extend_from_slice(&(thumbs.len() as u32).to_le_bytes());
    out.extend_from_slice(&interval.to_le_bytes());
    for (bucket, (pts, jpeg)) in thumbs {
        out.extend_from_slice(&bucket.to_le_bytes());
        out.extend_from_slice(&pts.to_le_bytes());
        out.extend_from_slice(&(jpeg.len() as u32).to_le_bytes());
        out.extend_from_slice(jpeg);
        let cell = pq.get(bucket).map_or(&[][..], |v| &v[..]);
        out.extend_from_slice(&(cell.len() as u32).to_le_bytes());
        out.extend_from_slice(cell);
    }
    // A temporary name and a rename, so that a reader (the same file opened
    // again while this is written) sees the old storyboard or the new one,
    // never half of one.
    let Some(tmp) = file.parent().map(|dir| dir.join(tmp_name(source))) else { return false };
    let written = std::fs::File::create(&tmp).and_then(|mut f| f.write_all(&out));
    // The rename is the commit, and it is refused for a file that became
    // private, or a cache cleared, while the storyboard was being made.
    if written.is_err() || !commit_cache_write(source, epoch, || std::fs::rename(&tmp, file).is_ok()) {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if let Some(dir) = file.parent() {
        prune_cache(dir, file);
    }
    true
}

/// Resets the state for a new file (if it changed).
///
/// What the old file's storyboard had not saved yet is saved on the way out,
/// on a thread of its own so that opening the next file does not wait for the
/// write. Not when the old file is being let go of (`path` empty:
/// `release_file`, `release_under`) — that is a file about to leave the disk.
fn ensure_path(inner: &mut ThumbInner, path: &str) {
    if inner.path != path {
        if !path.is_empty() && inner.dirty {
            if let Some(file) = inner.cache_file.take() {
                let source = std::mem::take(&mut inner.path);
                let interval = inner.interval;
                let epoch = inner.epoch;
                let thumbs = std::mem::take(&mut inner.thumbs);
                let pq = std::mem::take(&mut inner.pq);
                std::thread::spawn(move || {
                    // Nothing to keep dirty here: the next open of the file
                    // makes again what this could not save.
                    let _ = save_cache(&file, &source, epoch, interval, &thumbs, &pq);
                });
            }
        }
        inner.path = path.to_string();
        inner.session = None;
        inner.duration = 0.0;
        inner.thumbs.clear();
        inner.pq.clear();
        inner.cache_file = None;
        inner.dirty = false;
    }
}

/// Let go of a file that is about to leave the disk (`trash::trash_file`).
///
/// The decode session holds the file open for as long as it is the current
/// one, and the background pass would keep writing its storyboard back into
/// the cache — a cache file for a video that no longer exists. Bumping the
/// generation stops the pass at its next cell; forgetting the path drops the
/// session with its handle.
pub fn release_file(state: &ThumbState, path: &str) {
    state.generation.fetch_add(1, Ordering::SeqCst);
    let mut inner = lock(&state.inner);
    if inner.path == path {
        ensure_path(&mut inner, "");
    }
}

/// Let go of the file if it is anywhere under `dir`: a torrent's folder about
/// to be deleted, pruned or renamed (torrent/storage.rs).
///
/// A torrent's file becomes the storyboard's source the moment it is complete
/// (thumbs.svelte.ts reads it from disk rather than through the loopback
/// stream), and the session keeps it open after the film is closed. **On
/// Windows that handle is the one a deletion trips on**: FFmpeg opens without
/// `FILE_SHARE_DELETE`, unlike everything `std::fs` and librqbit open, so
/// forgetting a torrent watched in the same run answered "used by another
/// process" (os error 32) until some other file had been played. On macOS the
/// unlink succeeds and the session goes on reading a file with no name. Taking
/// the lock waits out a cell that is decoding; dropping the session closes the
/// handle before this returns. A pass over some other file is left alone.
pub fn release_under(state: &ThumbState, dir: &Path) {
    let mut inner = lock(&state.inner);
    if !inner.path.is_empty() && Path::new(&inner.path).starts_with(dir) {
        state.generation.fetch_add(1, Ordering::SeqCst);
        ensure_path(&mut inner, "");
    }
}

/// Number of grid cells the storyboard generates for a file.
fn bucket_count(duration: f64, interval: f64) -> usize {
    ((duration / interval).ceil() as usize).clamp(1, MAX_BUCKETS)
}

/// The grid cell for a position: the NEAREST one, not the one containing it.
///
/// Truncation made the preview systematically earlier than the position being
/// aimed at — by up to a full step, which is 10 s on anything longer than
/// 40 minutes — while the seek that follows a click is exact. The two errors
/// therefore added instead of canceling, and the previewed frame was reliably
/// behind the frame playback started from. Measured on a 24-minute file (6 s
/// step, 30 hover positions): the preview showed a different scene in 60 % of
/// them with truncation, 37 % with rounding.
///
/// Cell N still holds the frame at `N*interval`, so this changes only the
/// lookup — caches written before it stay valid.
fn bucket_for(pos: f64, interval: f64, duration: f64) -> u32 {
    let bucket = (pos.max(0.0) / interval + 0.5) as u32;
    if duration > 0.0 {
        // Rounding up near the end of the file would otherwise address a cell
        // the storyboard never makes, at a position the decoder cannot reach.
        bucket.min(bucket_count(duration, interval).saturating_sub(1) as u32)
    } else {
        bucket
    }
}

fn thumb_at(inner: &mut ThumbInner, pos: f64) -> Result<(u32, Vec<u8>), String> {
    let interval = inner.interval;
    let bucket = bucket_for(pos, interval, inner.duration);
    if let Some((_pts, jpeg)) = inner.thumbs.get(&bucket) {
        return Ok((bucket, jpeg.clone()));
    }
    open_session(inner)?;
    let target = bucket as f64 * interval;
    let session = inner.session.as_mut().unwrap();
    let (pts, jpeg) = session.frame_at(target, interval)?;
    if let Some(pq) = session.pq.take() {
        inner.pq.insert(bucket, pq);
    }
    inner.thumbs.insert(bucket, (pts, jpeg.clone()));
    inner.dirty = true;
    Ok((bucket, jpeg))
}

/// Thumbnail grid step: ~TARGET_BUCKETS per file, but no finer than
/// MIN_INTERVAL, no coarser than MAX_INTERVAL and no more than MAX_BUCKETS.
/// The storyboard of the file open now: cells decoded, and cells in all for a file this long. The
/// selftests wait on it, so that what they time next does not share the decoder with the pass.
pub fn storyboard_progress(duration: f64) -> (usize, usize) {
    (lock(&state().inner).thumbs.len(), bucket_count(duration, interval_for(duration)))
}

fn interval_for(duration: f64) -> f64 {
    (duration / TARGET_BUCKETS)
        .clamp(MIN_INTERVAL, MAX_INTERVAL)
        .max(duration / MAX_BUCKETS as f64)
}

/// Lowers the service class of the current thread.
///
/// macOS: the worker threads ffmpeg creates for frame-threaded decoding inherit
/// their creator's QoS, so one call at thread start is enough.
///
/// UTILITY, not BACKGROUND: on Apple Silicon, BACKGROUND pins the thread to
/// efficiency cores entirely, and a three-minute 4K60 storyboard stretched to
/// minutes — thumbnails were not ready by the time they were reached for.
/// UTILITY means "long work with a user-visible result": performance cores stay
/// available, but the player preempts the storyboard rather than the reverse.
///
/// Windows: the thread's background mode (`THREAD_MODE_BACKGROUND_BEGIN`),
/// which lowers its CPU priority and, what matters more here, its disk and
/// memory priority, so a storyboard or an opening's fingerprint reading a file
/// does not queue ahead of mpv reading the one that plays. Threads do not
/// inherit it, so ffmpeg's decoding threads stay at normal priority; the
/// reading is done on this one. Without either, the YIELD_RATIO duty cycle is
/// what keeps the storyboard out of the way.
///
/// Only on a thread that is ours for the whole job (the storyboard's); a job on
/// a thread that is kept and reused takes [`background_qos_scoped`].
pub(crate) fn background_qos() {
    lower_thread();
}

/// Lowers the calling thread; `true` when Windows' background mode was entered
/// by this call and must be left again.
fn lower_thread() -> bool {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: sets the calling thread's own class; plain values, no memory.
        unsafe {
            libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0);
        }
        false
    }
    #[cfg(windows)]
    {
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
        // SAFETY: the calling thread's pseudo-handle and a plain value. Fails
        // (ERROR_THREAD_MODE_ALREADY_BACKGROUND) when the thread is in the mode
        // already, and then it is not ours to leave.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) }.is_ok()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        false
    }
}

/// `background_qos` for the length of one job on a thread that is not ours.
///
/// Skathi's task workers are kept and reused, so a class lowered for a search
/// would stay lowered for whatever interactive task (a preview frame) runs on
/// that worker next. The guard puts back the class the thread had, and on
/// Windows leaves the background mode it entered.
pub(crate) struct QosGuard {
    #[cfg(target_os = "macos")]
    previous: Option<(libc::qos_class_t, libc::c_int)>,
    #[cfg(windows)]
    background: bool,
}

pub(crate) fn background_qos_scoped() -> QosGuard {
    #[cfg(target_os = "macos")]
    {
        let mut class = libc::qos_class_t::QOS_CLASS_UNSPECIFIED;
        let mut priority: libc::c_int = 0;
        // SAFETY: reads the calling thread's own class into two locals.
        let read = unsafe { libc::pthread_get_qos_class_np(libc::pthread_self(), &mut class, &mut priority) };
        lower_thread();
        QosGuard { previous: (read == 0).then_some((class, priority)) }
    }
    #[cfg(windows)]
    {
        QosGuard { background: lower_thread() }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        lower_thread();
        QosGuard {}
    }
}

impl Drop for QosGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        if let Some((class, priority)) = self.previous {
            // SAFETY: sets the calling thread's own class back; plain values.
            unsafe {
                libc::pthread_set_qos_class_self_np(class, priority);
            }
        }
        #[cfg(windows)]
        if self.background {
            use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_END};
            // SAFETY: the calling thread's pseudo-handle and a plain value. The
            // guard is a local of the job it lowers, so this is the thread that
            // entered the mode.
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_END) };
        }
    }
}

/// The storyboard's first save while it is being made, and the longest wait
/// between two later ones (each doubles the last).
const SAVE_FIRST: std::time::Duration = std::time::Duration::from_secs(15);
const SAVE_MOST: std::time::Duration = std::time::Duration::from_secs(60);

/// Starts background storyboard generation for a file.
pub fn thumb_start(path: String, duration: f64) {
    init();
    let state = state();
    let gen = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let inner_arc = state.inner.clone();
    let gen_arc = state.generation.clone();
    let pending_arc = state.pending.clone();

    {
        let mut inner = lock(&inner_arc);
        ensure_path(&mut inner, &path);
        let new_interval = interval_for(duration);
        // Early hover thumbnails may have been stored at the default interval —
        // with a new interval their bucket numbers mean different positions.
        if (inner.interval - new_interval).abs() > 1e-9 && !inner.thumbs.is_empty() {
            inner.thumbs.clear();
            inner.pq.clear();
        }
        inner.interval = new_interval;
        inner.duration = duration;
        inner.cache_file = cache_path_for(&path);
        inner.epoch = cache_epoch();
        if let Some(cf) = inner.cache_file.clone() {
            if let Some((_, interval, map, pq)) = load_cache(&cf) {
                inner.interval = interval;
                inner.thumbs = map;
                if !pq.is_empty() {
                    hdr_source(&path, true);
                }
                inner.pq = pq;
                inner.dirty = false;
            }
        }
    }

    std::thread::spawn(move || {
        background_qos();
        let (interval, buckets) = {
            let inner = lock(&inner_arc);
            (inner.interval, bucket_count(duration, inner.interval))
        };
        // A storyboard on a long file runs for minutes: without intermediate
        // saves, closing the player halfway threw all the work away. But each
        // save rewrites the whole file (every cell so far), so saving every
        // 10 s wrote 16.8 MB for a 4.94 MB storyboard. The interval grows
        // instead — 15 s, 30 s, then every minute — so a crash or a kill loses
        // at most the last minute of cells, which the next open makes again.
        // Moving to another file saves what is left (`ensure_path`), as does the
        // end of the pass; a new pass over the same file keeps what this one
        // made in memory and saves it itself.
        let mut last_save = std::time::Instant::now();
        let mut save_every = SAVE_FIRST;
        for b in 0..buckets as u32 {
            if gen_arc.load(Ordering::SeqCst) != gen {
                return;
            }
            // hover requests outrank background generation — yield to them
            let mut waited = 0u32;
            while pending_arc.load(Ordering::SeqCst) > 0 && waited < 1000 {
                std::thread::sleep(std::time::Duration::from_millis(5));
                waited += 5;
            }
            let started = std::time::Instant::now();
            {
                let mut inner = lock(&inner_arc);
                if inner.path != path {
                    return;
                }
                if !inner.thumbs.contains_key(&b) {
                    let _ = thumb_at(&mut inner, b as f64 * interval);
                }
                if inner.dirty && last_save.elapsed() >= save_every {
                    if let Some(cf) = inner.cache_file.clone() {
                        if save_cache(&cf, &inner.path, inner.epoch, inner.interval, &inner.thumbs, &inner.pq) {
                            inner.dirty = false;
                        }
                    }
                    last_save = std::time::Instant::now();
                    save_every = (save_every * 2).min(SAVE_MOST);
                }
            }
            // Duty cycle: rest for a fraction of what was spent. On cheap
            // cells (cache hit, keyframe) that is the same ~5 ms as before; on
            // expensive ones (refining a whole 4K GOP) it is tens of
            // milliseconds during which the machine belongs to the player. The
            // mutex is released meanwhile, so hover requests skip the queue.
            //
            // On battery the same arithmetic runs with the other pair of
            // numbers, asked per cell so that unplugging is noticed within a
            // few of them. Only the *background* pass changes: a hover request
            // is somebody waiting, and it decodes at full speed on either
            // supply.
            let spent = started.elapsed();
            let rest = if power::on_battery() {
                (spent * BATTERY_YIELD_MULT)
                    .min(std::time::Duration::from_millis(BATTERY_MAX_YIELD_MS))
            } else {
                (spent / YIELD_RATIO).min(std::time::Duration::from_millis(MAX_YIELD_MS))
            };
            std::thread::sleep(rest.max(std::time::Duration::from_millis(5)));
        }
        let mut inner = lock(&inner_arc);
        if inner.path == path && inner.dirty {
            if let Some(cf) = inner.cache_file.clone() {
                if save_cache(&cf, &inner.path, inner.epoch, inner.interval, &inner.thumbs, &inner.pq) {
                    inner.dirty = false;
                }
            }
        }
    });
}

// Where version 1's thumb_service.rs has its tests; the items after it keep that file's order.
#[allow(clippy::items_after_test_module)]
#[cfg(test)]
mod tests {
    /// `FP_TEST_POSTERS=<file>|<file>…` (and `FP_TEST_POSTER_AT`, a fraction of the duration, 0.3 by
    /// default): a poster's decode as the start screen makes it, at the filed width, with no deadline,
    /// timed and with the bytes read, to measure what the budget (`POSTER_DEADLINE`,
    /// `POSTER_STALL_BYTES`) must leave room for. Run it on files the disk has not read lately for a
    /// cold figure, then again for a warm one: `cargo test --release poster_smoke -- --nocapture`.
    /// `FP_TEST_POSTER_BUDGET=1` decodes under the poster's real budget instead, and says what stopped it.
    #[test]
    fn poster_smoke() {
        use super::{open_input, poster_box, ReadGuard, ThumbSession, MAX_INTERVAL, POSTER_DEADLINE, POSTER_STALL_BYTES};
        let Ok(list) = std::env::var("FP_TEST_POSTERS") else {
            return;
        };
        let _ = ffmpeg::init();
        let at: f64 = std::env::var("FP_TEST_POSTER_AT").ok().and_then(|v| v.parse().ok()).unwrap_or(0.3);
        let budget = std::env::var_os("FP_TEST_POSTER_BUDGET").is_some();
        for path in list.split('|').filter(|p| !p.is_empty()) {
            let started = std::time::Instant::now();
            let guard = if budget { ReadGuard::new(POSTER_STALL_BYTES, Some(POSTER_DEADLINE)) } else { ReadGuard::new(i64::MAX, None) };
            let name = std::path::Path::new(path).file_name().unwrap().to_string_lossy().into_owned();
            let ictx = match open_input(path, &guard) {
                Ok(ictx) => ictx,
                Err(e) => {
                    println!("{name}: open failed in {} ms: {e} ({:?})", started.elapsed().as_millis(), guard.tripped());
                    continue;
                }
            };
            let opened = started.elapsed();
            let duration = ictx.duration() as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE);
            let (w, h) = poster_box(0);
            let mut s = ThumbSession::from_input(ictx, w, h, &guard).expect("session");
            let r = s.frame_at(duration * at, MAX_INTERVAL);
            let total = guard.bytes_read();
            drop(s);
            println!(
                "{name}: open {} ms, poster {} ms, {:.1} MB read in all, {:?}, {}",
                opened.as_millis(),
                started.elapsed().as_millis(),
                total as f64 / 1e6,
                guard.tripped(),
                r.map(|(pts, jpeg)| format!("frame at {pts:.1} s, {} B", jpeg.len())).unwrap_or_else(|e| e)
            );
        }
    }

    /// The read budget: bytes without a packet first, then the clock; nothing before either limit.
    #[test]
    fn the_read_budget_stops_a_stall_and_a_late_read() {
        use super::{read_budget, Trip};
        use std::time::{Duration, Instant};
        let now = Instant::now();
        let later = now + Duration::from_millis(1500);
        assert_eq!(read_budget(0, 64 << 20, now, None), Trip::No);
        assert_eq!(read_budget(64 << 20, 64 << 20, now, Some(later)), Trip::No);
        assert_eq!(read_budget((64 << 20) + 1, 64 << 20, now, Some(later)), Trip::Stalled);
        assert_eq!(read_budget(1, 64 << 20, later, Some(later)), Trip::Late);
        // Both: the stall is what the file is, the clock may be the disk, so the stall is named.
        assert_eq!(read_budget(i64::MAX, 64 << 20, later, Some(later)), Trip::Stalled);
        // No deadline (the storyboard, the hover): never late, however slow.
        assert_eq!(read_budget(0, 256 << 20, now + Duration::from_secs(3600), None), Trip::No);
    }

    /// What is kept, remembered or tried again after a poster's decode.
    #[test]
    fn a_poster_outcome_remembers_only_what_the_file_is() {
        use super::{poster_outcome, PosterOutcome::*, Trip};
        // A frame, in time or with the deadline passed during the decode forward: kept.
        assert_eq!(poster_outcome(true, Trip::No, Ok(())), Frame);
        assert_eq!(poster_outcome(true, Trip::Late, Ok(())), Frame);
        // Reads that stalled: maybe a hole of zeros, so no frame is kept, whether it opened or not;
        // and not proof of one (a long seek through a file without cues), so not remembered.
        assert_eq!(poster_outcome(true, Trip::Stalled, Ok(())), NotNow);
        assert_eq!(poster_outcome(false, Trip::Stalled, Ok(())), NotNow);
        assert_eq!(poster_outcome(false, Trip::Stalled, Err(false)), NotNow);
        // Out of time without a frame: maybe the disk, tried again next launch.
        assert_eq!(poster_outcome(false, Trip::Late, Ok(())), NotNow);
        assert_eq!(poster_outcome(false, Trip::Late, Err(true)), NotNow);
        // No frame from a file that opened, or one FFmpeg says it cannot read: remembered.
        assert_eq!(poster_outcome(false, Trip::No, Ok(())), Never);
        assert_eq!(poster_outcome(false, Trip::No, Err(true)), Never);
        // A disk error on open: not the file's fault.
        assert_eq!(poster_outcome(false, Trip::No, Err(false)), NotNow);
    }

    /// A read that failed after the file opened: the disk's error is tried again, the file's is not.
    #[test]
    fn a_read_error_after_the_open_is_told_by_whose_it_is() {
        use super::poster_read_error;
        assert_eq!(poster_read_error(None), Ok(()));
        assert_eq!(poster_read_error(Some(&ffmpeg::Error::InvalidData)), Ok(()));
        // The guard's stop is the trip's to tell.
        assert_eq!(poster_read_error(Some(&ffmpeg::Error::Exit)), Ok(()));
        assert_eq!(poster_read_error(Some(&ffmpeg::Error::Other { errno: 5 })), Err(false));
        // A failed seek keeps its error the same way, so a disk error under it is not the file's.
        let mut slot = None;
        let words = super::keep_read_error(&mut slot, ffmpeg::Error::Other { errno: 5 }, "seek");
        assert!(words.starts_with("seek: "));
        assert_eq!(poster_read_error(slot.as_ref()), Err(false));
        let mut slot = None;
        super::keep_read_error(&mut slot, ffmpeg::Error::InvalidData, "seek");
        assert_eq!(poster_read_error(slot.as_ref()), Ok(()));
    }

    /// A poster the start screen decoded fills a gap only: one captured during playback and filed
    /// while it decoded stays.
    #[test]
    fn a_decoded_poster_never_replaces_a_filed_one() {
        use super::{cache_epoch, file_cache, poster_bytes};
        let dir = std::env::temp_dir().join(format!("fp-poster-fill-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let source = format!("/fp-test-{}-fill/film.mkv", std::process::id());
        let epoch = cache_epoch();
        let (captured, decoded) = (poster_bytes(&source, b"captured"), poster_bytes(&source, b"decoded"));
        assert!(file_cache(&file, &source, None, epoch, &captured, true).unwrap());
        assert!(!file_cache(&file, &source, None, epoch, &decoded, false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), captured);
        // Nothing left over from the refused write.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_file(&file).unwrap();
        assert!(file_cache(&file, &source, None, epoch, &decoded, false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), decoded);
        // A file there that is no poster (a torn or foreign header) is a gap the decode fills.
        std::fs::write(&file, b"FPP?garbage").unwrap();
        assert!(file_cache(&file, &source, None, epoch, &decoded, false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), decoded);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The page reads the purge count while a purge holds the gate (a clear deleting files) without
    /// waiting for it, and reads the purge's own count: a write that noted it is not refused by it.
    #[test]
    fn the_purge_count_is_read_while_a_purge_holds_the_gate() {
        use super::{bump, cache_epoch, cache_gate};
        let mut gate = cache_gate();
        let at = bump(&mut gate);
        // With the gate's mutex behind it, this read would wait for the guard held just above.
        assert!(cache_epoch() >= at);
        drop(gate);
    }

    /// A request holds its filing to the count the page read when it asked: the entry removed after
    /// that and before the decode's task ran refuses it, however late the task started.
    #[test]
    fn a_poster_asked_before_its_entry_left_is_not_filed() {
        use super::{cache_epoch, file_cache, forget_poster, request_epoch};
        let dir = std::env::temp_dir().join(format!("fp-poster-asked-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let source = format!("/fp-test-{}-asked/film.mkv", std::process::id());
        let id = format!("fp-test-asked-{}", std::process::id());
        let asked = request_epoch(cache_epoch() as f64).unwrap();
        forget_poster(id.clone());
        // The task takes its own count only now, after the removal: the asked one still governs.
        let at_task = cache_epoch();
        assert!(at_task > asked);
        assert!(!file_cache(&file, &source, Some(&id), asked.min(at_task), b"decoded", false).unwrap());
        assert!(!file.exists());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(request_epoch(-1.0), None);
        assert_eq!(request_epoch(f64::NAN), None);
        assert_eq!(request_epoch(2.5), None);
        assert_eq!(request_epoch(7.0), Some(7));
    }

    /// A failure mark reads back as written, and a file that changed is a different mark.
    #[test]
    fn a_failure_mark_holds_until_the_file_changes() {
        use super::{stored_parse, FailMark, FAILED_MAGIC, POSTER_MAGIC};
        let mark = FailMark { path: "/films/incomplete.mkv".into(), len: 7_939_000_000, mtime: Some(1_786_000_000_123_456_789) };
        let bytes = mark.bytes();
        assert_eq!(FailMark::parse(&bytes), Some(mark.clone()));
        // The purges read its source as they read a poster's.
        assert_eq!(stored_parse(&bytes, FAILED_MAGIC).map(|(_, s)| s).as_deref(), Some("/films/incomplete.mkv"));
        assert!(stored_parse(&bytes, POSTER_MAGIC).is_none());
        assert_ne!(FailMark { len: mark.len + (1 << 20), ..mark.clone() }, mark);
        // Rewritten within the same second: still a change.
        assert_ne!(FailMark { mtime: Some(1_786_000_000_623_456_789), ..mark.clone() }, mark);
        // Before the epoch, and with no mtime at all: kept as they are.
        for mtime in [Some(-1_000_000_007), None] {
            let other = FailMark { mtime, ..mark.clone() };
            assert_eq!(FailMark::parse(&other.bytes()), Some(other.clone()));
            assert_ne!(other, mark);
        }
        // A truncated or foreign file is no mark.
        assert_eq!(FailMark::parse(&bytes[..bytes.len() - 1]), None);
        assert_eq!(FailMark::parse(b"FPP3\0\0jpeg"), None);
    }

    /// Holes: more than 1 % of the length not allocated. A complete sparse file is not incomplete.
    #[test]
    fn a_file_with_holes_is_told_from_a_complete_sparse_one() {
        use super::has_holes;
        let len = 7_939_000_000;
        assert!(has_holes(len, 43_000_000));
        assert!(!has_holes(len, len));
        assert!(!has_holes(len, len + 4096));
        assert!(!has_holes(len, len - len / 200));
        assert!(!has_holes(0, 0));
    }

    /// A poster write begun before its entry's poster was forgotten is refused; one begun after is let
    /// in, as is any write for another entry.
    #[test]
    fn a_poster_write_is_refused_after_its_entry_is_forgotten() {
        use super::{cache_epoch, cache_gate, file_poster, poster_revocation, revoke};
        let dir = std::env::temp_dir().join(format!("fp-poster-entry-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let source = format!("/fp-test-{}-entry/film.mkv", std::process::id());
        let id = format!("torrent:{}/0", std::process::id());
        let epoch = cache_epoch();
        revoke(&mut cache_gate(), &poster_revocation(&id));
        assert!(!file_poster(&file, &source, Some(&id), epoch, b"refused").unwrap());
        assert!(!file.exists());
        assert!(file_poster(&file, &source, Some("another entry"), epoch, b"other").unwrap());
        assert!(file_poster(&file, &source, Some(&id), cache_epoch(), b"kept").unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), b"kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A card's box is its width by 16:9, within the poster's limits; an upright picture stands whole
    /// in it, and nothing is enlarged.
    #[test]
    fn a_poster_fits_its_cards_box() {
        use super::{fit_even, poster_box};
        assert_eq!(poster_box(640), (640, 360));
        assert_eq!(poster_box(0), (960, 540));
        assert_eq!(poster_box(4000), (960, 540));
        assert_eq!(poster_box(10), (64, 36));
        // A 4K frame into the large card's box, a phone's upright one into it, a small file left as it is.
        assert_eq!(fit_even(3840.0, 2160.0, 640, 360), (640, 360));
        assert_eq!(fit_even(1080.0, 1920.0, 640, 360), (202, 358));
        assert_eq!(fit_even(720.0, 3840.0, 640, 360), (68, 360));
        assert_eq!(fit_even(480.0, 270.0, 640, 360), (480, 270));
        // The storyboard's width alone, as before: only the width is bounded.
        assert_eq!(fit_even(1920.0, 800.0, 320, u32::MAX), (320, 132));
    }

    /// A poster from the screen is put in place by a rename once it is let in, never written in place
    /// first: refused (its folder forgotten since the write began), nothing is left under either name.
    #[test]
    fn a_frame_poster_is_in_place_only_once_let_in() {
        use super::{cache_epoch, cache_gate, file_poster, revoke};
        let dir = std::env::temp_dir().join(format!("fp-poster-commit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("poster.fpp");
        let listing = || -> Vec<String> {
            let mut names: Vec<String> =
                std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        let root = format!("/fp-test-{}-poster-commit", std::process::id());
        let source = format!("{root}/film.mkv");
        // Refused: its folder forgotten after the write began.
        let epoch = cache_epoch();
        revoke(&mut cache_gate(), &root);
        assert!(!file_poster(&file, &source, None, epoch, b"refused").unwrap());
        assert!(listing().is_empty(), "{:?}", listing());
        // Let in: only the poster's own name, with the bytes written.
        assert!(file_poster(&file, &source, None, cache_epoch(), b"kept").unwrap());
        assert_eq!(listing(), vec!["poster.fpp".to_string()]);
        assert_eq!(std::fs::read(&file).unwrap(), b"kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A saved poster is scaled down to the card that asks, and handed over untouched when it fits.
    #[test]
    fn a_saved_poster_is_fitted_to_the_card() {
        use super::fit_jpeg;
        let (w, h) = (960u32, 540u32);
        let rgb: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, (i / w % 256) as u8, 90]).collect();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 78)
            .encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
            .unwrap();
        let size = |bytes: &[u8]| image::load_from_memory(bytes).map(|i| (i.width(), i.height())).unwrap();
        assert_eq!(size(&fit_jpeg(&jpeg, 640).unwrap()), (640, 360));
        assert_eq!(size(&fit_jpeg(&jpeg, 384).unwrap()), (384, 216));
        assert!(matches!(fit_jpeg(&jpeg, 960).unwrap(), std::borrow::Cow::Borrowed(_)));
        assert!(matches!(fit_jpeg(&jpeg, 0).unwrap(), std::borrow::Cow::Borrowed(_)));
    }

    /// A torrent's folder going away takes the storyboard's file with it when
    /// the file is inside that folder, and only then (`release_under`).
    #[test]
    fn release_under_lets_go_of_a_file_in_the_folder() {
        use super::{lock, release_under, ThumbState};
        use std::path::Path;
        let root = std::env::temp_dir().join("torrents");
        let film = root.join("Film [08ada5a7a6183aae1e09d831df6748d566095a10]");
        let state = ThumbState::default();
        lock(&state.inner).path = film.join("Season 1").join("e01.mkv").to_string_lossy().into_owned();
        release_under(&state, &root.join("Other [0123456789abcdef0123456789abcdef01234567]"));
        assert!(!lock(&state.inner).path.is_empty(), "a file in another folder was let go");
        // A sibling whose name merely starts the same is another folder.
        release_under(&state, Path::new(&format!("{}x", film.display())));
        assert!(!lock(&state.inner).path.is_empty(), "a prefix of the name was taken for the folder");
        release_under(&state, &film);
        assert!(lock(&state.inner).path.is_empty());
    }

    /// `FP_TEST_VIDEO=<abs path> cargo test --lib crop_smoke -- --nocapture`.
    /// Prints what the detector found; asserts only that it ran.
    #[test]
    fn crop_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            eprintln!("FP_TEST_VIDEO not set, skipping");
            return;
        };
        let t = std::time::Instant::now();
        let positions = std::env::var("FP_TEST_POS").ok().map(|p| {
            p.split(',').filter_map(|x| x.trim().parse::<f64>().ok()).collect::<Vec<_>>()
        });
        let rect = super::detect_crop(&path, positions).expect("detect");
        eprintln!("crop: {rect:?} in {:?}", t.elapsed());
    }

    use super::*;

    /// The privacy predicate, against the vectors the JS twin also reads.
    ///
    /// `shared/path-under.txt` is the contract, not this file: `path_under` here
    /// and `pathUnder` in src/lib/format.ts are one rule written in two
    /// languages, and a disagreement between them is a leak with nothing on
    /// screen to show for it — this is the copy that decides whether a thumbnail
    /// lands on disk for a file inside an excluded folder. Reading the cases
    /// from a shared file rather than restating them is what makes "change one,
    /// change the other" enforceable: a case added there fails on whichever side
    /// does not already agree.
    ///
    /// `include_str!` rather than a runtime read, so the vectors travel with the
    /// binary and rustc rebuilds the test when they change.
    #[test]
    #[cfg(any())] // shared/path-under.txt is in the player's tree, not here
    fn path_under_agrees_with_the_shared_vectors() {
        let vectors = include_str!("../../shared/path-under.txt");
        let mut checked = 0;
        for (n, line) in vectors.lines().enumerate() {
            let line = line.trim_end_matches(['\r', '\n']);
            if line.trim().is_empty() || line.starts_with('#') {
                continue;
            }
            let mut parts = line.split('\t');
            let (Some(path), Some(root), Some(want), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                panic!("line {}: expected <path> TAB <root> TAB yes|no, got {line:?}", n + 1);
            };
            let want = match want.trim() {
                "yes" => true,
                "no" => false,
                other => panic!("line {}: expected yes|no, got {other:?}", n + 1),
            };
            assert_eq!(
                path_under(path, root),
                want,
                "line {}: path_under({path:?}, {root:?})",
                n + 1,
            );
            checked += 1;
        }
        // A vectors file that parsed to nothing — moved, renamed, or reformatted
        // so every line looks like a comment — would otherwise pass in silence,
        // which is the one way a shared contract can quietly stop being one. A
        // floor rather than an exact count, so adding a case does not mean
        // editing two test files to let it in.
        assert!(checked >= 15, "only {checked} vectors parsed — did the file move?");
    }

    /// FP_TEST_VIDEO=<path> cargo test container_title_smoke -- --nocapture
    ///
    /// Prints rather than asserts a value: most files carry no title tag at
    /// all (measured on an ordinary MKV rip: the container held only `encoder`
    /// and `creation_time`), so the thing under test is that the read is fast
    /// and does not leak the context — not that any given file has a name.
    #[test]
    fn container_title_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        for _ in 0..3 {
            let t = std::time::Instant::now();
            let title = container_title(&path);
            println!("container_title {:?} -> {title:?}", t.elapsed());
        }
    }

    /// Smoke test: FP_TEST_VIDEO=<path> cargo test thumb_smoke -- --nocapture
    ///
    /// `FP_TEST_POS=2100,2400` picks the positions and `FP_TEST_DUMP=<dir>`
    /// writes the JPEGs out — which is the only way to check a *colour* change,
    /// since a thumbnail that is the right size and the wrong hue passes every
    /// assertion that can be written about it.
    #[test]
    fn thumb_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        let mut s = ThumbSession::open(&path).expect("open session");
        println!("hdr = {:?}", s.hdr);
        let positions: Vec<f64> = match std::env::var("FP_TEST_POS") {
            Ok(v) => v.split(',').filter_map(|p| p.trim().parse().ok()).collect(),
            Err(_) => vec![0.0, 5.0, 30.0, 59.0],
        };
        let dump = std::env::var("FP_TEST_DUMP").ok();
        for pos in positions {
            let (pts, jpeg) = s.frame_at(pos, 10.0).expect("frame_at");
            println!("pos={pos} -> pts={pts:.3} jpeg={} bytes", jpeg.len());
            assert!(jpeg.len() > 500);
            if let Some(dir) = &dump {
                let file = std::path::Path::new(dir).join(format!("thumb-{pos}.jpg"));
                std::fs::write(&file, &jpeg).expect("write dump");
                println!("  wrote {}", file.display());
            }
        }
    }

    /// A black frame is refused, a dark but real scene is not.
    #[test]
    fn black_frames_are_refused() {
        // 320x180 of pure black, and of mid-gray noise, through the same maths
        // the scorer runs on the scaled buffer.
        let black = vec![0u8; 320 * 180 * 3];
        let mut noisy = Vec::with_capacity(320 * 180 * 3);
        for i in 0..320 * 180 {
            let v = if i % 2 == 0 { 90 } else { 170 };
            noisy.extend_from_slice(&[v, v, v]);
        }
        assert!(!poster_usable(&black));
        assert!(poster_usable(&noisy));
        // A dark but real scene — the case an absolute threshold got wrong.
        let dark: Vec<u8> = (0..320 * 180)
            .flat_map(|i| {
                let v = if i % 3 == 0 { 8u8 } else { 26 };
                [v, v, v]
            })
            .collect();
        assert!(poster_usable(&dark));
    }

    /// Rounding, and the clamp that keeps it from running off the end.
    #[test]
    fn bucket_rounding() {
        // Nearest cell, not the containing one: 7 s on a 10 s grid belongs to
        // cell 1 (10 s), which is 3 s away, not cell 0, which is 7 s away.
        assert_eq!(bucket_for(7.0, 10.0, 0.0), 1);
        assert_eq!(bucket_for(4.9, 10.0, 0.0), 0);
        assert_eq!(bucket_for(0.0, 10.0, 0.0), 0);
        // Worst case is now half a step instead of a whole one.
        for pos in [0.3, 12.7, 99.9, 355.5] {
            let cell = bucket_for(pos, 10.0, 0.0) as f64 * 10.0;
            assert!(
                (cell - pos).abs() <= 5.0 + 1e-9,
                "pos {pos} -> cell {cell}: further than half a step"
            );
        }
        // The far right of the seekbar must not address a cell the storyboard
        // never generates, at a position past the end of the file.
        let last = bucket_count(100.0, 10.0) as u32 - 1;
        assert_eq!(bucket_for(100.0, 10.0, 100.0), last);
        assert!((last as f64 * 10.0) <= 100.0);
        assert_eq!(
            bucket_for(105.0, 10.0, 105.0),
            bucket_count(105.0, 10.0) as u32 - 1
        );
    }

    /// The exact preview has to land on the position asked for, not on the
    /// keyframe before it — that difference is the whole point of it.
    /// FP_TEST_VIDEO=<path> cargo test thumb_exact_lands -- --nocapture
    #[test]
    fn thumb_exact_lands() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        let mut s = ThumbSession::open(&path).expect("open session");
        for pos in [3.7, 17.3, 41.9, 52.4] {
            let (pts, jpeg) = s.frame_exact_at(pos).expect("frame_exact_at");
            println!("pos={pos} -> pts={pts:.3} jpeg={} bytes", jpeg.len());
            assert!(jpeg.len() > 500);
            // One frame of slack: the decoder stops at the first frame at or
            // past the target, exactly as mpv's hr-seek does.
            assert!(
                pts >= pos - 0.1 && pts - pos < 0.5,
                "pos {pos}: landed on {pts:.3}, not the frame asked for"
            );
        }
        // The storyboard's verdict for the file must survive a hover request.
        assert!(!s.refine_mode, "frame_exact_at must not set refine_mode");
    }

    /// The grid's key property: neighbouring cells are different frames, even
    /// when the GOP is longer than the step (otherwise the preview appears
    /// stuck for seconds of seekbar).
    /// FP_TEST_VIDEO=<path> cargo test thumb_grid_distinct -- --nocapture
    #[test]
    fn thumb_grid_distinct() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        let mut s = ThumbSession::open(&path).expect("open session");
        let interval = interval_for(60.0);
        let mut prev: Option<(f64, Vec<u8>)> = None;
        for b in 0..40u32 {
            let target = b as f64 * interval;
            let (pts, jpeg) = s.frame_at(target, interval).expect("frame_at");
            assert!(
                (pts - target).abs() <= interval,
                "bucket {b}: target={target:.3} -> pts={pts:.3}, missed by more than one step"
            );
            if let Some((ppts, pjpeg)) = &prev {
                assert!(
                    pts > *ppts,
                    "bucket {b}: pts is not increasing ({ppts:.3} -> {pts:.3})"
                );
                assert!(
                    *pjpeg != jpeg,
                    "bucket {b}: same image as the previous cell"
                );
            }
            prev = Some((pts, jpeg));
        }
        println!("step {interval:.3} s, 40 cells — every frame distinct");
    }

    /// A source longer than the header's `u16` is cut on a character
    /// boundary, so the file still parses.
    #[test]
    fn poster_header_cuts_long_sources_on_a_char_boundary() {
        // Two-byte characters only: byte 65535 is the middle of one.
        let source = "é".repeat(40_000);
        let bytes = poster_bytes(&source, b"jpeg");
        let (jpeg, kept) = poster_parse(&bytes).expect("parses");
        assert_eq!(jpeg, b"jpeg");
        assert_eq!(kept.len(), 65_534);
        assert!(source.starts_with(&kept));
        let short = poster_bytes("https://example.com/v", b"x");
        assert_eq!(poster_parse(&short).unwrap().1, "https://example.com/v");
    }

    /// Which saved posters the switch for link frames takes: a link's, never a
    /// torrent's (filed with the file's path on this disk) or a local file's.
    #[test]
    fn link_posters_are_told_from_file_posters_by_their_source() {
        for url in ["https://example.com/v", "HTTP://x", " rtsp://cam", "magnet:?xt=urn"] {
            assert!(is_network_source(url), "{url}");
        }
        for path in ["/Users/me/Movies/a.mkv", r"C:\Films\a.mkv", "file:///a.mkv", "httpx://a", "edl://a"] {
            assert!(!is_network_source(path), "{path}");
        }
    }
}

/// Thumbnail for a position: [f64 key LE][JPEG].
///
/// `exact = false` (the cursor is moving) answers from the grid, which is what
/// the storyboard fills and the disk cache holds; the key is the cell index —
/// deterministic, unlike PTS, which some containers do not carry at all and
/// which would collapse different positions into one key.
///
/// `exact = true` (the cursor has come to rest) decodes the frame at that exact
/// position instead, and the key is its PTS. Such a frame is deliberately NOT
/// stored in `thumbs`: the map is the grid, one cell per index, and it is what
/// gets written to disk. The two key spaces overlap numerically, so the caller
/// keeps them in separate maps.
pub fn thumb_get(path: String, pos: f64, exact: bool) -> Result<Vec<u8>, String> {
    init();
    let state = state();
    let arc = state.inner.clone();
    let pending = state.pending.clone();
    pending.fetch_add(1, Ordering::SeqCst);
    let res = (move || {
        let mut inner = lock(&arc);
        ensure_path(&mut inner, &path);
        let (key, jpeg) = if exact {
            open_session(&mut inner)?;
            inner.session.as_mut().unwrap().frame_exact_at(pos)?
        } else {
            let (bucket, jpeg) = thumb_at(&mut inner, pos)?;
            (bucket as f64, jpeg)
        };
        let mut out = Vec::with_capacity(8 + jpeg.len());
        out.extend_from_slice(&key.to_le_bytes());
        out.extend_from_slice(&jpeg);
        Ok(out)
    })();
    pending.fetch_sub(1, Ordering::SeqCst);
    res
}

/// The storyboard's and the hover's session for the file of `inner`, opened on first use; whether the
/// file is HDR is known from here on (`hdr_source`).
fn open_session(inner: &mut ThumbInner) -> Result<(), String> {
    // A session whose reads ran out of budget has an input that refuses every read from then on: the
    // next request opens the file again (a hover elsewhere in a download may well land on data).
    if inner.session.as_ref().is_some_and(|s| s.guard.tripped() != Trip::No) {
        inner.session = None;
    }
    if inner.session.is_none() {
        let session = ThumbSession::open(&inner.path)?.with_cells();
        hdr_source(&inner.path, session.hdr.is_some());
        inner.session = Some(session);
    }
    Ok(())
}

/// The file whose storyboard is HDR, as far as is known: from its session, or from PQ cells in its
/// cache. A small lock of its own, never held while decoding, so the page's thread may ask it at
/// every hover (`has_pq_cells`).
static HDR_SOURCE: Mutex<Option<(String, bool)>> = Mutex::new(None);

fn hdr_source(path: &str, hdr: bool) {
    *HDR_SOURCE.lock().unwrap_or_else(|p| p.into_inner()) = Some((path.to_string(), hdr));
}

/// Whether `path`'s storyboard has PQ cells (it is an HDR file): the page then shows its cells on the
/// preview layer, where the host shows HDR. `false` while that is not known yet.
pub fn has_pq_cells(path: &str) -> bool {
    HDR_SOURCE.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|(p, hdr)| p == path && *hdr)
}

/// A hover's frame as its PQ cell, for the preview layer (ROADMAP-v2 V2-12, step 5): `thumb_get`
/// with the HDR picture of the same frame. The key is the cell's index for a grid frame and the
/// frame's time for an exact one, as there; an error for a file that is not HDR.
pub fn thumb_get_pq(path: &str, pos: f64, exact: bool) -> Result<(f64, Vec<u8>), String> {
    init();
    let state = state();
    let pending = state.pending.clone();
    pending.fetch_add(1, Ordering::SeqCst);
    let res = (|| {
        let mut inner = lock(&state.inner);
        ensure_path(&mut inner, path);
        if exact {
            open_session(&mut inner)?;
            let session = inner.session.as_mut().unwrap();
            let (pts, _) = session.frame_exact_at(pos)?;
            return session.pq.take().map(|pq| (pts, pq)).ok_or_else(|| "not an HDR file".to_string());
        }
        let (bucket, _) = thumb_at(&mut inner, pos)?;
        inner.pq.get(&bucket).map(|pq| (bucket as f64, pq.clone())).ok_or_else(|| "not an HDR file".to_string())
    })();
    pending.fetch_sub(1, Ordering::SeqCst);
    res
}

/// `FPUI_PREVIEW_DUMP=<dir>`: a PQ picture the layer was given, as its JPEG there (the preview core's
/// frames go there as PNGs, preview.rs `dump`), to set the two side by side.
pub fn dump_pq_cell(jpeg: &[u8], name: &str) {
    if let Some(dir) = std::env::var_os("FPUI_PREVIEW_DUMP") {
        let _ = std::fs::write(Path::new(&dir).join(name), jpeg);
    }
}

/// A PQ cell (`thumb_get_pq`) as the preview layer takes it: 10-bit words with two bits of alpha,
/// `bgr` for Metal's `BGR10A2Unorm` (blue in the low ten bits), else D3D's `R10G10B10A2_UNORM` (red
/// there), cut to `crop` (x, y, w, h as fractions of the frame: the part of the picture the popup's
/// box shows). Its width and height with it.
pub fn pq_cell_words(jpeg: &[u8], crop: [f64; 4], bgr: bool) -> Result<(Vec<u32>, u32, u32), String> {
    let img = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg).map_err(|e| format!("the PQ cell: {e}"))?.into_rgb8();
    let (fw, fh) = (img.width() as f64, img.height() as f64);
    let [cx, cy, cw, ch] = crop.map(|v| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 });
    let (cw, ch) = if cw <= 0.0 || ch <= 0.0 { (1.0, 1.0) } else { (cw, ch) };
    let x0 = (cx * fw).round().clamp(0.0, fw - 1.0) as u32;
    let y0 = (cy * fh).round().clamp(0.0, fh - 1.0) as u32;
    let w = ((cw * fw).round() as u32).clamp(1, img.width() - x0);
    let h = ((ch * fh).round() as u32).clamp(1, img.height() - y0);
    // Eight bits to ten: the top bits repeated, so 255 is 1023.
    let ten = |v: u8| ((v as u32) << 2) | ((v as u32) >> 6);
    let mut out = Vec::with_capacity((w * h) as usize);
    for y in y0..y0 + h {
        for x in x0..x0 + w {
            let [r, g, b] = img.get_pixel(x, y).0;
            let (lo, hi) = if bgr { (ten(b), ten(r)) } else { (ten(r), ten(b)) };
            out.push((3 << 30) | (hi << 20) | (ten(g) << 10) | lo);
        }
    }
    Ok((out, w, h))
}

/// Container titles for a list of local files, in the order given.
///
/// Reads the header and nothing else: `avformat_open_input` *without*
/// `avformat_find_stream_info`, because a title lives in the container header
/// while the probe exists to identify streams — which this does not need.
/// Measured on an MKV (warm): 0.10 ms per file this way against 0.27 ms with
/// the probe, and the first read of a cold file is dominated by the disk in
/// either case. That is what makes it affordable to name a whole folder at
/// once; it is also why the caller still does it off the opening path.
///
/// A file with no title tag answers `None` rather than a guess — the caller
/// already has a better fallback (the file name, tidied) than anything that
/// could be invented here.
pub fn container_titles(paths: Vec<String>) -> Vec<Option<String>> {
    init();
    paths.iter().map(|p| container_title(p)).collect()
}

fn container_title(path: &str) -> Option<String> {
    let c_path = std::ffi::CString::new(path).ok()?;
    let key = std::ffi::CString::new("title").ok()?;
    // SAFETY: `avformat_open_input` fills a null local with a context it
    // allocates, given a NUL-terminated path and no format or options; the
    // context is closed on every path out once it is open. The dictionary
    // entry and its value belong to the context and are copied out before it
    // closes.
    unsafe {
        let mut ctx: *mut ffmpeg::sys::AVFormatContext = std::ptr::null_mut();
        if ffmpeg::sys::avformat_open_input(
            &mut ctx,
            c_path.as_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) < 0
        {
            return None;
        }
        let entry =
            ffmpeg::sys::av_dict_get((*ctx).metadata, key.as_ptr(), std::ptr::null(), 0);
        let title = if entry.is_null() {
            None
        } else {
            let value = std::ffi::CStr::from_ptr((*entry).value)
                .to_string_lossy()
                .trim()
                .to_string();
            (!value.is_empty()).then_some(value)
        };
        // Always closed, on every path out of the block above.
        ffmpeg::sys::avformat_close_input(&mut ctx);
        title
    }
}

// ---- Saved posters ---------------------------------------------------------
//
// A poster is normally decoded on demand from the file at the watch position,
// which needs the file to still be there and readable — and for a torrent still
// downloading it is neither: the holes read back as zeros, so the "poster" would
// be a black rectangle presented as a frame of the film. Capturing one *while it
// plays* removes both problems at once, because the data is on disk exactly then
// and the picture outlives the file.
//
// Stored beside the thumbnail cache with the source path written into the file,
// for the same reason `CACHE_MAGIC` v4 carries it: without the path an entry
// cannot be attributed to a folder, and `purge_thumbs` could not honour a
// privacy root being excluded.

/// v2 for the same reason `CACHE_MAGIC` went to v5: a poster captured before
/// the colour conversion existed is a wrongly-coloured picture of the right
/// film, and nothing else would ever replace it — this one is captured once,
/// while the file plays, and then kept.
const POSTER_MAGIC: &[u8; 4] = b"FPP3";

/// Mean luma and its mean absolute deviation, on a packed RGB buffer.
fn rgb_stats(rgb: &[u8]) -> (f64, f64) {
    if rgb.is_empty() {
        return (0.0, 0.0);
    }
    let luma: Vec<f64> = rgb
        .as_chunks::<3>()
        .0
        .iter()
        .map(|p| 0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64)
        .collect();
    let mean = luma.iter().sum::<f64>() / luma.len() as f64;
    let spread = luma.iter().map(|v| (v - mean).abs()).sum::<f64>() / luma.len() as f64;
    (mean, spread)
}

/// Whether a frame may be a poster. **Only the degenerate frame is refused,
/// never a dark or a dull one.** Measured on a real 4K HDR release decoded
/// without tone mapping: a perfectly legible scene had a luma spread of 2.7 and
/// a bright one 8.6, so any absolute threshold tuned on ordinary SDR content
/// refuses most of an HDR film and the card keeps its mark for ever. What is worth
/// refusing is only the *degenerate* frame — the black one at the head of a
/// release, a white flash, a flat card — and that is a fact about the pixels
/// rather than a judgement about the scene.
fn poster_usable(rgb: &[u8]) -> bool {
    let (mean, spread) = rgb_stats(rgb);
    mean >= 2.0 && spread >= 2.0
}

fn posters_dir() -> Option<PathBuf> {
    let dir = cache_dir().join("posters");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn poster_file(id: &str) -> Option<PathBuf> {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    id.hash(&mut h);
    Some(posters_dir()?.join(format!("{:016x}.fpp", h.finish())))
}

/// The saved poster for `id`, if there is one, fitted to the box of a card `width` device pixels
/// wide (`poster_box`; 0 as it was filed). Answers with the same 8-byte header the decoded posters
/// use, so the caller cannot tell them apart.
///
/// The file keeps the widest size, so one file serves every card; a smaller card is given a smaller
/// picture rather than the page being handed 960 px to draw at 400 (`poster_box` says why).
pub fn poster_saved(id: String, width: u32) -> Result<Vec<u8>, String> {
    let file = poster_file(&id).ok_or("no cache directory")?;
    let bytes = std::fs::read(file).map_err(|_| "no saved poster".to_string())?;
    let (jpeg, _) = poster_parse(&bytes).ok_or("unreadable poster")?;
    Ok(respond(0.0, &fit_jpeg(jpeg, width)?))
}

/// A JPEG fitted to a card's box (`poster_box`); the same bytes when it already fits.
fn fit_jpeg(jpeg: &[u8], width: u32) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    use std::borrow::Cow;
    if width == 0 {
        return Ok(Cow::Borrowed(jpeg));
    }
    let (max_w, max_h) = poster_box(width);
    let decoder = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(jpeg)).map_err(|e| e.to_string())?;
    let (w, h) = image::ImageDecoder::dimensions(&decoder);
    if w <= max_w && h <= max_h {
        return Ok(Cow::Borrowed(jpeg));
    }
    let decoded = image::DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?.to_rgb8();
    let (out_w, out_h) = fit_even(f64::from(w), f64::from(h), max_w, max_h);
    // Catmull-Rom: a reduction of at most a few times keeps its edges, where the triangle filter the
    // filing uses softens a second time what was softened once.
    let small = image::imageops::resize(&decoded, out_w, out_h, image::imageops::FilterType::CatmullRom);
    let mut out = Vec::new();
    // Above the filing's quality: this is a second encoding of the same picture.
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, POSTER_REFIT_QUALITY)
        .encode(small.as_raw(), out_w, out_h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("jpeg: {e}"))?;
    Ok(Cow::Owned(out))
}

/// The quality of a saved poster scaled down for a card (`fit_jpeg`).
const POSTER_REFIT_QUALITY: u8 = 88;

/// `(jpeg, source path)` out of a stored poster.
fn poster_parse(bytes: &[u8]) -> Option<(&[u8], String)> {
    stored_parse(bytes, POSTER_MAGIC)
}

/// `(what follows, source path)` out of a file of the posters' folder that starts with `magic`.
fn stored_parse<'a>(bytes: &'a [u8], magic: &[u8; 4]) -> Option<(&'a [u8], String)> {
    if bytes.len() < 6 || &bytes[..4] != magic {
        return None;
    }
    let n = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let path = String::from_utf8(bytes.get(6..6 + n)?.to_vec()).ok()?;
    Some((bytes.get(6 + n..)?, path))
}

/// Drop saved posters whose source is inside `root` — the poster half of
/// `purge_thumbs`, and the reason the source path is stored in the file.
pub fn purge_posters(root: &str) {
    // Unreadable or from an older format: cannot be attributed, so it goes —
    // the same call the thumbnail cache makes.
    remove_posters_where(|source| source.is_none_or(|src| path_under(src, root)));
}

// ---- A poster from the frame on screen -------------------------------------
//
// The start screen's poster of every source, a file's, a link's and a
// torrent's (ROADMAP-v2 V2-12, step 3): the frame playback shows, rendered and
// tone-mapped by playback's renderer, where a decode here would be our own
// colour and, for a link, the stream pulled a second time. mpv writes it
// (`screenshot-to-file … video` with the `async` prefix, frame-poster.ts), and
// `poster_from_frame` scales it to the wide cards' width, refuses a degenerate
// one and files it under the source id.

/// The frame mpv is writing for the capture under way, if one is. Ours rather
/// than passed in: it is read and deleted, and neither is something to do to a
/// path the page chose.
///
/// **A new name for every capture.** With the `async` prefix the command
/// answers before the file exists, and mpv may still write it after anything
/// here has given up waiting (`wait_for_frame`) and deleted it. Under a fixed
/// name that late write would be taken for the next capture's frame, or left
/// behind; under its own name it is only ever swept (`sweep_poster_frames`: at
/// the next capture, at start, on clearing).
static INCOMING_FRAME: Mutex<Option<PathBuf>> = Mutex::new(None);
static FRAME_SEQ: AtomicU64 = AtomicU64::new(0);
const FRAME_PREFIX: &str = "poster-frame";

fn incoming_frame() -> Option<PathBuf> {
    INCOMING_FRAME.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Delete every frame mpv was asked to write and nothing filed: one a capture
/// gave up on, one written after it did, one from a run that ended mid-way.
pub fn sweep_poster_frames() {
    let Ok(entries) = std::fs::read_dir(cache_dir()) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(FRAME_PREFIX) && name.ends_with(".jpg") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The path to hand mpv for a new capture, after sweeping what earlier ones left.
pub fn poster_frame_path() -> String {
    let _ = std::fs::create_dir_all(cache_dir());
    sweep_poster_frames();
    let n = FRAME_SEQ.fetch_add(1, Ordering::Relaxed);
    let path = cache_dir().join(format!("{FRAME_PREFIX}-{}-{n}.jpg", std::process::id()));
    *INCOMING_FRAME.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.clone());
    path.to_string_lossy().into_owned()
}

/// Whether mpv has finished writing the frame: every way out of a capture asks
/// this before it decides anything, so nothing is deleted under mpv's hands and
/// nothing is filed from a grab that happened after the file changed (the page
/// checks the file again once this answers).
pub fn poster_frame_ready() -> bool {
    incoming_frame().is_some_and(|frame| wait_for_frame(&frame).is_ok())
}

/// The frame mpv is writing, once it is a whole JPEG. With the `async` prefix
/// the command answers before the file is written; a JPEG is whole when it
/// ends with the end-of-image marker.
fn wait_for_frame(frame: &Path) -> Result<Vec<u8>, String> {
    let started = std::time::Instant::now();
    loop {
        if let Ok(bytes) = std::fs::read(frame) {
            if bytes.len() > 4 && bytes.ends_with(&[0xFF, 0xD9]) {
                return Ok(bytes);
            }
        }
        if started.elapsed() > std::time::Duration::from_secs(5) {
            return Err("mpv wrote no frame".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// A poster from the frame mpv wrote, for a source that is not a file on this
/// disk. The frame is deleted whatever happens.
pub fn poster_from_frame(id: String, source: String) -> Result<bool, String> {
    let frame = incoming_frame().ok_or("no frame asked for")?;
    // Waited for before anything else, the privacy refusal included: a delete
    // before mpv has written the file is undone by mpv.
    let saved = wait_for_frame(&frame).and_then(|bytes| save_frame_poster(&id, &source, &bytes));
    let _ = std::fs::remove_file(&frame);
    saved
}

fn save_frame_poster(id: &str, source: &str, frame: &[u8]) -> Result<bool, String> {
    // Noted before anything is made: a purge or a clear after this refuses the commit.
    let epoch = cache_epoch();
    // History off is private wholesale, which `is_private` answers for a URL too.
    if is_private(source) {
        return Ok(false);
    }
    let file = poster_file(id).ok_or("no cache directory")?;
    let decoded = image::load_from_memory_with_format(frame, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?
        .to_rgb8();
    let (w, h) = decoded.dimensions();
    if w < 2 || h < 2 {
        return Ok(false);
    }
    // The wide cards' size (`poster_frame_wide`), even sides like the decoded
    // ones: a saved poster is read before anything is decoded, for the large
    // cards too, so a smaller one would leave them blurred.
    let out_w = (POSTER_WIDE.min(w)).max(2) & !1;
    let out_h = ((f64::from(h) * f64::from(out_w) / f64::from(w)).round() as u32).max(2) & !1;
    let small = image::imageops::resize(&decoded, out_w, out_h, image::imageops::FilterType::Triangle);
    let rgb = small.as_raw();
    if !poster_usable(rgb) {
        eprintln!("[poster] {id}: frame from mpv is degenerate");
        return Ok(false);
    }
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode(rgb, out_w, out_h, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("jpeg: {e}"))?;
    if !file_poster(&file, source, Some(id), epoch, &poster_bytes(source, &jpeg))? {
        return Ok(false);
    }
    eprintln!("[poster] {id}: saved from the frame on screen");
    Ok(true)
}

/// Puts a poster in place at `file` the way the storyboards are (`commit_cache_write`): written
/// under a temporary name beside it, then renamed under the gate the purges hold, and only if its
/// source is still not private and nothing covering it was cleared or forgotten since `epoch`.
/// **A saved read never sees a poster that was not let in**: written in place and deleted when the
/// second check refused it, the file was there in between for any read of it (`poster_saved`).
/// False when refused; the temporary file goes either way (one an interrupted run left is swept
/// at start, `sweep_leftovers`). `id`: the entry it is filed for, whose forgetting refuses it too
/// (`commit_write`). The failure marks of `poster_decode` are put in place the same way.
fn file_poster(file: &Path, source: &str, id: Option<&str>, epoch: u64, bytes: &[u8]) -> Result<bool, String> {
    file_cache(file, source, id, epoch, bytes, true)
}

/// `file_poster`, and with `replace` false only into a gap: a poster the start screen decoded never
/// takes the place of one captured during playback that was filed while it decoded (the check and the
/// rename are under the gate, as every poster write is). A file there that is no poster
/// (`poster_parse`, the test `poster_saved` reads it by) is a gap too: left, it would send the card
/// to a decode at every launch.
fn file_cache(file: &Path, source: &str, id: Option<&str>, epoch: u64, bytes: &[u8], replace: bool) -> Result<bool, String> {
    let dir = file.parent().ok_or("no poster folder")?;
    let tmp = dir.join(tmp_name(source));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    let gap = || std::fs::read(file).ok().and_then(|b| poster_parse(&b).map(|_| ())).is_none();
    if !commit_write(source, id, epoch, || (replace || gap()) && std::fs::rename(&tmp, file).is_ok()) {
        let _ = std::fs::remove_file(&tmp);
        return Ok(false);
    }
    Ok(true)
}

/// The frame of a capture that files nothing (the file changed, the switch
/// went off, mpv failed): called after `poster_frame_ready` has answered, so
/// mpv is done with it — or gave up past the wait, and then the sweep at the
/// next capture or at start takes what it writes late.
pub fn discard_poster_frame() {
    if let Some(frame) = incoming_frame() {
        let _ = std::fs::remove_file(frame);
    }
}

/// Drops the saved poster of one entry — the poster half of forgetting it. The
/// storyboard is addressed by path (`forget_thumbs`), a saved poster by source
/// id, so forgetting one did not reach the other.
///
/// Its failure mark goes with it, and a poster or a mark still being made for it is revoked, not
/// raced (`commit_write`): the page forgets an entry's poster when the entry leaves the list, and a
/// decode for its card may be under way.
pub fn forget_poster(id: String) {
    let mut gate = cache_gate();
    revoke(&mut gate, &poster_revocation(&id));
    if let Some(file) = poster_file(&id) {
        let _ = std::fs::remove_file(file.with_extension(FAILED_EXT));
        let _ = std::fs::remove_file(file);
    }
}

/// Drops every saved poster taken from a link's picture — the switch for them
/// going off. Hiding them on read would leave each file on disk with a frame of
/// the film and its address in it. A torrent's saved poster names the file on
/// this disk, not a URL, and stays; an unreadable one cannot be attributed and
/// goes, as in `purge_posters`.
pub fn purge_link_posters() -> usize {
    remove_posters_where(|source| source.is_none_or(is_network_source))
}

/// Drops every saved poster whose entry the page no longer holds (`keep`: the
/// positions, the pins, the file playing, a removal that can still be undone).
/// The history deletes entries past the finished fraction, for a song and past
/// its cap without knowing a poster may be filed beside them; without this
/// `posters/` has no bound.
pub fn prune_posters(keep: Vec<String>) -> usize {
    let Some(dir) = posters_dir() else { return 0 };
    let kept: std::collections::HashSet<PathBuf> = keep.iter().filter_map(|id| poster_file(id)).collect();
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        let p = entry.path();
        // A failure mark is named as its entry's poster is (`fail_file`), and goes when it would.
        let ext = p.extension().and_then(|s| s.to_str());
        let named = if ext == Some(FAILED_EXT) { p.with_extension("fpp") } else { p.clone() };
        if matches!(ext, Some("fpp") | Some(FAILED_EXT)) && !kept.contains(&named) && std::fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Delete the saved posters whose stored source (`None`: unreadable) matches.
fn remove_posters_where(doomed: impl Fn(Option<&str>) -> bool) -> usize {
    let Some(dir) = posters_dir() else { return 0 };
    let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        let p = entry.path();
        let bytes = std::fs::read(&p).ok();
        // A poster or a failure mark: both carry their source (`stored_bytes`).
        let source = bytes.as_deref().and_then(|b| stored_parse(b, POSTER_MAGIC).or_else(|| stored_parse(b, FAILED_MAGIC))).map(|(_, src)| src);
        if doomed(source.as_deref()) && std::fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// A source mpv reaches over the network — the Rust half of `isNetworkSource`
/// (the page's player/files.ts), same schemes.
fn is_network_source(source: &str) -> bool {
    const SCHEMES: [&str; 10] = ["http", "https", "rtmp", "rtmps", "rtsp", "srt", "udp", "mms", "mmsh", "magnet"];
    source
        .trim_start()
        .split_once(':')
        .is_some_and(|(scheme, _)| SCHEMES.iter().any(|k| scheme.eq_ignore_ascii_case(k)))
}

/// A stored poster: magic, the source's length and bytes, the JPEG. The length
/// is a `u16`, so a longer source (a URL with a long query) is cut — on a
/// character boundary, or `poster_parse` refuses the file as invalid UTF-8.
fn poster_bytes(source: &str, jpeg: &[u8]) -> Vec<u8> {
    stored_bytes(POSTER_MAGIC, source, jpeg)
}

/// A file of the posters' folder: `magic`, the source as `poster_bytes` stores it, then `rest`.
fn stored_bytes(magic: &[u8; 4], source: &str, rest: &[u8]) -> Vec<u8> {
    let mut n = source.len().min(u16::MAX as usize);
    while !source.is_char_boundary(n) {
        n -= 1;
    }
    let mut out = Vec::with_capacity(4 + 2 + n + rest.len());
    out.extend_from_slice(magic);
    out.extend_from_slice(&(n as u16).to_le_bytes());
    out.extend_from_slice(&source.as_bytes()[..n]);
    out.extend_from_slice(rest);
    out
}

/// `fpui --thumb-selftest OUT_DIR FILE…`: the commands the interface calls, on real files and with
/// no window, timed. Each file's cache entry is removed first, so the storyboard is built from
/// scratch; then it is read back from disk the way a reopen would. JPEGs land in OUT_DIR.
pub fn selftest(args: &[String]) -> i32 {
    use std::time::{Duration, Instant};
    let Some((out, files)) = args.split_first() else {
        eprintln!("usage: fpui --thumb-selftest OUT_DIR FILE…");
        return 2;
    };
    let out = PathBuf::from(out);
    let _ = std::fs::create_dir_all(&out);
    init();
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    let mut failed = false;
    for (n, file) in files.iter().enumerate() {
        let path = std::fs::canonicalize(file).map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string()).unwrap_or(file.clone());
        let tag = format!("f{n}");
        let Ok(ictx) = ffmpeg::format::input(&path) else {
            eprintln!("{path}: cannot open");
            failed = true;
            continue;
        };
        let duration = ictx.duration() as f64 / ffmpeg::ffi::AV_TIME_BASE as f64;
        drop(ictx);
        let s = ThumbSession::open(&path);
        let (w, h, hdr) = s.as_ref().map(|s| (s.out_w, s.out_h, s.hdr)).unwrap_or((0, 0, None));
        drop(s);
        let interval = interval_for(duration);
        let cells = bucket_count(duration, interval);
        println!("== {path}\n   duration {duration:.2} s, grid {interval:.3} s x {cells} cells, thumb {w}x{h}, hdr {hdr:?}");
        println!("   cache file {:?}", cache_path_for(&path));
        forget_thumbs(path.clone());
        release_file(state(), "");

        // The storyboard from scratch, with hover requests arriving while it runs.
        let t0 = Instant::now();
        thumb_start(path.clone(), duration);
        let mut during = Vec::new();
        for (i, f) in [0.37, 0.71].iter().enumerate() {
            std::thread::sleep(Duration::from_millis(150 * (i as u64 + 1)));
            let t = Instant::now();
            match thumb_get(path.clone(), duration * f, false) {
                Ok(b) => during.push(format!("{:.1} ms ({} B)", ms(t.elapsed()), b.len() - 8)),
                Err(e) => during.push(format!("error {e}")),
            }
        }
        loop {
            let done = lock(&state().inner).thumbs.len();
            if done >= cells {
                break;
            }
            if t0.elapsed() > Duration::from_secs(600) {
                eprintln!("   storyboard: timed out at {done}/{cells}");
                failed = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let built = t0.elapsed();
        // The pass saves at its end; give it the moment it takes.
        let cf = cache_path_for(&path);
        let saved_at = Instant::now();
        while cf.as_ref().is_some_and(|f| !f.exists()) && saved_at.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(10));
        }
        let size = cf.as_ref().and_then(|f| std::fs::metadata(f).ok()).map(|m| m.len()).unwrap_or(0);
        let jpegs: Vec<usize> = lock(&state().inner).thumbs.values().map(|(_, j)| j.len()).collect();
        let avg = jpegs.iter().sum::<usize>() as f64 / jpegs.len().max(1) as f64;
        println!(
            "   storyboard: {cells} cells in {:.0} ms ({:.1} ms/cell, duty cycle included); JPEG avg {avg:.0} B, min {} B, max {} B; cache file {size} B",
            ms(built),
            ms(built) / cells as f64,
            jpegs.iter().min().unwrap_or(&0),
            jpegs.iter().max().unwrap_or(&0),
        );
        println!("   thumb_get grid while the storyboard ran: {}", during.join(", "));

        // Hover on a warm grid, then the resting cursor's exact frame.
        for f in [0.1, 0.5, 0.9, 0.1371, 0.5129, 0.8713] {
            let pos = duration * f;
            let t = Instant::now();
            let b = thumb_get(path.clone(), pos, false);
            let tg = t.elapsed();
            let t = Instant::now();
            let e = thumb_get(path.clone(), pos, true);
            let te = t.elapsed();
            match (b, e) {
                (Ok(b), Ok(e)) => {
                    let key = f64::from_le_bytes(b[..8].try_into().unwrap());
                    let pts = f64::from_le_bytes(e[..8].try_into().unwrap());
                    let _ = std::fs::write(out.join(format!("{tag}-grid-{pos:.2}.jpg")), &b[8..]);
                    let _ = std::fs::write(out.join(format!("{tag}-exact-{pos:.2}.jpg")), &e[8..]);
                    println!(
                        "   pos {pos:7.2}: grid cell {key} ({:.2} ms, {} B) | exact pts {pts:.3} ({:.1} ms, {} B)",
                        ms(tg),
                        b.len() - 8,
                        ms(te),
                        e.len() - 8
                    );
                }
                (b, e) => {
                    println!("   pos {pos:.2}: grid {:?} exact {:?}", b.err(), e.err());
                    failed = true;
                }
            }
        }

        // An HDR file's PQ cells (the storyboard on the preview layer): how many, their size, and what a
        // hover adds to the JPEG it already had (the cell read again and made into the layer's words).
        let pq: Vec<usize> = lock(&state().inner).pq.values().map(Vec::len).collect();
        if !pq.is_empty() {
            println!(
                "   PQ cells: {} of {cells}, avg {:.0} B, in memory {} B in all",
                pq.len(),
                pq.iter().sum::<usize>() as f64 / pq.len() as f64,
                pq.iter().sum::<usize>()
            );
            for f in [0.1, 0.5, 0.9] {
                let pos = duration * f;
                for exact in [false, true] {
                    let t = Instant::now();
                    match thumb_get_pq(&path, pos, exact) {
                        Ok((key, jpeg)) => {
                            let got = t.elapsed();
                            let t = Instant::now();
                            let words = pq_cell_words(&jpeg, [0.0, 0.0, 1.0, 1.0], true);
                            let _ = std::fs::write(out.join(format!("{tag}-pq-{}-{pos:.2}.jpg", if exact { "exact" } else { "grid" })), &jpeg);
                            println!(
                                "   pos {pos:7.2}: PQ {} {key:.3} in {:.2} ms, words {:?} in {:.2} ms",
                                if exact { "exact" } else { "cell" },
                                ms(got),
                                words.map(|(_, w, h)| (w, h)).ok(),
                                ms(t.elapsed())
                            );
                        }
                        Err(e) => println!("   pos {pos:.2}: PQ {e}"),
                    }
                }
            }
        }

        // A reopen: the session dropped, the grid read back from the disk cache.
        release_file(state(), &path);
        let t = Instant::now();
        thumb_start(path.clone(), duration);
        let loaded = lock(&state().inner).thumbs.len();
        let tl = t.elapsed();
        let t = Instant::now();
        let first = thumb_get(path.clone(), duration * 0.5, false).map(|b| b.len()).unwrap_or(0);
        println!("   reopen: {loaded} cells from disk in {:.1} ms; first grid hover {:.2} ms ({first} B)", ms(tl), ms(t.elapsed()));
        release_file(state(), &path);

        // The rest of the surface, once each.
        let t = Instant::now();
        let poster = poster_frame(path.clone(), duration * 0.3, String::new(), None).map(|b| b.len());
        let tp = t.elapsed();
        let t = Instant::now();
        let rect = crop_detect(path.clone(), None);
        let tc = t.elapsed();
        let titles = container_titles(vec![path.clone()]);
        println!("   poster_frame {poster:?} in {:.1} ms; crop_detect {rect:?} in {:.0} ms; container_titles {titles:?}", ms(tp), ms(tc));
    }
    i32::from(failed)
}
