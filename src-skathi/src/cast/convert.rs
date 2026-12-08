//! Version 2's own; version 1 has no conversion rung.
//!
//! **Converting for the television**: the one rung of the ladder that re-encodes the picture. It
//! exists for a picture neither transport will decode — MPEG-4 Part 2 (XviD, DivX) in an AVI is
//! the case it was written for: Cast refuses the codec outright, and a television's own DLNA
//! renderer may list `video/avi` and still fail to open it. The picture becomes H.264 (8-bit
//! 4:2:0, High profile, level 4.1 or 4.2), encoded by the machine's **hardware** encoder, because
//! the licence rules out the software one (`libx264` is GPL; the shipped FFmpeg is LGPL).
//!
//! Two shapes, one per transport (docs/casting.md, "Converting for the television"):
//!
//! - **Cast: HLS of 4-second MPEG-TS segments, H.264 and stereo AAC** — the one HLS cell measured
//!   to play on a real receiver. The playlist is written whole before anything is encoded
//!   (`#EXT-X-PLAYLIST-TYPE:VOD`, every segment of the picture listed — its length is the video
//!   stream's, not the container's), so the receiver sees an ordinary film with its full length and
//!   a seek bar it may use anywhere. A segment that is not encoded yet is **held** by the LAN server
//!   until it is (`wait_segment`), and one that is far from where the encoder is — a seek ahead, or
//!   back past where it started — **restarts the encoder at that segment**, up to the first segment
//!   an earlier run already made. Keyframes are forced every 4 s from the segment's own start, which
//!   is on the film's 4 s grid, so a segment's boundaries do not depend on where the run that made it
//!   started, and the timestamps carry the segment's place in the film (`-output_ts_offset`): two
//!   runs make segments that join.
//! - **DLNA: one progressive MPEG-TS from the playhead**, growing while it is encoded and served
//!   without a length (`serve_growing` in server.rs). The audio is copied when a television takes
//!   it in a TS (AAC, AC-3, E-AC-3, MP3, MP2) and the stream starts at the film's beginning; from
//!   anywhere else it is encoded again (AC-3 for AC-3 and E-AC-3, AAC otherwise), because a copied
//!   stream cut at the seek keeps the packets before the picture's keyframe and starts seconds ahead
//!   of the picture. Such a stream cannot be seeked by bytes, so it is announced as not seekable, and
//!   a seek from the player starts a new one at the target.
//!
//! **Who owns the encoder.** One conversion per player, and every attempt to start one takes a new
//! number (`ConvertSlot::epoch`) before it reads a byte of the file: a stop — the session ending,
//! another attempt — bumps it, and an attempt that finds its number gone after any wait ends
//! without installing anything. Each conversion keeps its own ffmpeg (not the prepare's shared
//! slot), replaced under the conversion's lock, so a restart or a stale run never kills another
//! conversion's encoder, and a run that is spawned after its conversion stopped kills itself.
//!
//! The encoder is chosen at run time: on a Mac VideoToolbox; on Windows NVENC, Quick Sync, AMF and
//! Media Foundation, in that order, each tried with two frames (bounded in time) before it is
//! believed. A success is remembered for the run of the player, a failure is not: the next attempt
//! asks again. An encoder that passed its trial and then fails to start the real encode is
//! forgotten, and the next candidate is tried for the same attempt.
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{ffmpeg_command, CastService};

/// A segment's length, and the keyframe interval: the receiver measured with 4-second segments.
pub(crate) const SEGMENT: f64 = 4.0;
/// How far past the encoder a request may be before the encoder is moved to it rather than
/// waited for: 24 s of film, which a run at the slowest measured speed (9× at 1080p) makes in
/// under three seconds.
const AHEAD: usize = 6;
/// How long a request for a segment is held before it is answered "not there". Inside a
/// receiver's own HTTP timeout, past any first segment of a run that is going to work.
const HOLD: Duration = Duration::from_secs(25);
/// The DLNA stream is handed to the renderer once this much of it exists.
const TS_LEAD_BYTES: u64 = 512 * 1024;
/// An encoder whose output has not moved for this long is stuck (a hung driver, a source that
/// stopped reading): the run ends with an error rather than leaving a television waiting.
const STALL: Duration = Duration::from_secs(30);
/// How long the two-frame trial of an encoder may take before it counts as a failure.
const TRIAL_LIMIT: Duration = Duration::from_secs(15);
/// What is left free on the disk the cache is on, beyond the conversion's own estimate, before it
/// starts — and the floor under which a running conversion ends itself.
const DISK_SPARE: u64 = 512 * 1024 * 1024;
/// The playlist's name in a conversion's directory, and the stream's.
pub(crate) const PLAYLIST: &str = "index.m3u8";
pub(crate) const STREAM: &str = "stream.ts";

// ---- The encoders.

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Encoder {
    VideoToolbox,
    Nvenc,
    Qsv,
    Amf,
    MediaFoundation,
}

impl Encoder {
    pub fn ffmpeg_name(self) -> &'static str {
        match self {
            Encoder::VideoToolbox => "h264_videotoolbox",
            Encoder::Nvenc => "h264_nvenc",
            Encoder::Qsv => "h264_qsv",
            Encoder::Amf => "h264_amf",
            Encoder::MediaFoundation => "h264_mf",
        }
    }

    /// The level as this encoder's option reads it. VideoToolbox, NVENC and AMF have a level option
    /// of their own whose named values are `4.1` and `4.2`; Quick Sync has none, so `-level`
    /// reaches the codec context's integer, which reads `4.1` as 4 — and Intel's own numbers are 41
    /// and 42 (`MFX_LEVEL_AVC_41`, `qsvenc.c` copies the integer into `CodecLevel`; FFmpeg n8.1.2).
    fn level_arg(self, level: &str) -> String {
        match self {
            Encoder::Qsv => level.replace('.', ""),
            _ => level.to_string(),
        }
    }

    /// The encoder's own options for a picture of this bitrate and level. Every one is told to
    /// make the forced keyframes IDR frames where it has a switch for it, because a segment must
    /// start with one: NVENC `-forced-idr`, Quick Sync and AMF `-forced_idr` (without it AMF makes a
    /// forced keyframe a plain I frame). VideoToolbox makes a forced keyframe an IDR by itself;
    /// Media Foundation is asked for a keyframe per forced frame and has no switch for the kind.
    fn args(self, bitrate: u32, level: &str) -> Vec<String> {
        let rate = format!("{bitrate}k");
        let max = format!("{}k", bitrate * 3 / 2);
        let buf = format!("{}k", bitrate * 2);
        let level = self.level_arg(level);
        let mut a: Vec<String> = vec!["-c:v".into(), self.ffmpeg_name().into()];
        let push = |a: &mut Vec<String>, list: &[&str]| a.extend(list.iter().map(|s| s.to_string()));
        match self {
            Encoder::VideoToolbox => {
                push(&mut a, &["-profile:v", "high", "-level:v", &level, "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf]);
                // Hardware only: a software fallback inside VideoToolbox would be slower than the
                // film, which is the one thing this rung must not be.
                push(&mut a, &["-allow_sw", "0"]);
            }
            Encoder::Nvenc => push(
                &mut a,
                &["-preset", "p4", "-profile:v", "high", "-level:v", &level, "-rc", "vbr", "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf, "-forced-idr", "1"],
            ),
            Encoder::Qsv => push(
                &mut a,
                &["-preset", "medium", "-profile:v", "high", "-level:v", &level, "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf, "-forced_idr", "1"],
            ),
            Encoder::Amf => push(
                &mut a,
                &["-quality", "balanced", "-profile:v", "high", "-level:v", &level, "-rc", "vbr_peak", "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf, "-forced_idr", "1"],
            ),
            // Media Foundation picks the system's hardware transform when there is one; it has no
            // level switch and takes a keyframe request per frame, which `-force_key_frames` makes.
            Encoder::MediaFoundation => push(&mut a, &["-rate_control", "cbr", "-b:v", &rate, "-hw_encoding", "1"]),
        }
        a
    }
}

/// The encoders worth trying on this system, best first.
pub(crate) fn candidates() -> &'static [Encoder] {
    if cfg!(target_os = "macos") {
        &[Encoder::VideoToolbox]
    } else if cfg!(windows) {
        &[Encoder::Nvenc, Encoder::Qsv, Encoder::Amf, Encoder::MediaFoundation]
    } else {
        &[]
    }
}

/// The names in `ffmpeg -encoders`' list: the second column of every line that has one.
pub(crate) fn listed_encoders(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let flags = words.next()?;
            let name = words.next()?;
            (flags.len() == 6 && flags.starts_with('V')).then(|| name.to_string())
        })
        .collect()
}

/// The first candidate that the tool lists and that encodes a frame. Pure but for `works`, which
/// is the trial.
pub(crate) fn choose(candidates: &[Encoder], listed: &[String], mut works: impl FnMut(Encoder) -> bool) -> Option<Encoder> {
    candidates
        .iter()
        .copied()
        .filter(|e| listed.iter().any(|l| l == e.ffmpeg_name()))
        .find(|e| works(*e))
}

/// Wait for a child for at most `limit`; one that is still running then is killed and reaped.
fn wait_bounded(child: &mut std::process::Child, limit: Duration) -> Option<std::process::ExitStatus> {
    let until = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Two frames through the encoder, to nowhere. A listed encoder whose hardware is not there (NVENC
/// without an NVIDIA card) fails here, in a fraction of a second, instead of in front of a viewer;
/// one that hangs (a driver that never answers) is killed after `TRIAL_LIMIT`.
fn trial(ffmpeg: &Path, encoder: Encoder) -> bool {
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=25:d=0.4"])
        .args(["-frames:v", "2", "-pix_fmt", "nv12"])
        .args(encoder.args(1000, "4.1"))
        .args(["-f", "null", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let Ok(mut child) = cmd.spawn() else { return false };
    #[cfg(windows)]
    super::prepare::end_with_the_player(&child);
    wait_bounded(&mut child, TRIAL_LIMIT).is_some_and(|s| s.success())
}

/// The encoder that worked last in this run of the player. Only a success is kept: a trial that
/// failed (a driver busy for a moment, a GPU that was asleep) is asked again next time.
static WORKING: Mutex<Option<Encoder>> = Mutex::new(None);

/// The encoder to convert with, leaving out `skip` (the ones that failed this attempt): the one
/// that worked before, or the first candidate that is listed and passes its trial.
pub(crate) fn find_encoder(ffmpeg: &Path, skip: &[Encoder]) -> Option<Encoder> {
    let known = *WORKING.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(e) = known.filter(|e| !skip.contains(e)) {
        return Some(e);
    }
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(["-hide_banner", "-encoders"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    let listed = cmd
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let left: Vec<Encoder> = candidates().iter().copied().filter(|e| !skip.contains(e)).collect();
    let found = choose(&left, &listed_encoders(&listed), |e| trial(ffmpeg, e));
    if found.is_some() {
        *WORKING.lock().unwrap_or_else(|p| p.into_inner()) = found;
    }
    found
}

/// An encoder that passed its trial and failed the real encode is not believed again this run.
fn forget_encoder(encoder: Encoder) {
    let mut known = WORKING.lock().unwrap_or_else(|p| p.into_inner());
    if *known == Some(encoder) {
        *known = None;
    }
}

// ---- The source, and what is done to it.

/// What the conversion needs to know of the file, read by FFmpeg itself.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Source {
    /// The picture's stream, by its index in the file: FFmpeg's best video stream that is not a
    /// cover picture. The encode maps this one, so what is measured is what is converted.
    pub video_stream: usize,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bit_depth: u32,
    pub hdr: bool,
    /// The picture's length from the file's start, in seconds: where the video stream ends, which a
    /// longer audio track does not change. 0 when it cannot be known.
    pub duration: f64,
    /// The chosen audio track: its codec's name and its channels.
    pub audio: Option<(String, u32)>,
}

const NOPTS: i64 = i64::MIN;

/// Where a stream ends, in seconds of the file's own clock, read from its packets near the end:
/// what a container that does not record a stream's length (Matroska) still says.
fn scan_end(ictx: &mut ffmpeg_the_third::format::context::Input, stream: usize, container_end: f64) -> Option<f64> {
    use ffmpeg_the_third as ffmpeg;
    let tb = ictx.stream(stream)?.time_base();
    let unit = tb.numerator() as f64 / tb.denominator().max(1) as f64;
    // From a minute before the end: the last keyframe of any sane file is nearer than that.
    let from = ((container_end - 60.0).max(0.0) * ffmpeg::ffi::AV_TIME_BASE as f64) as i64;
    // ..=from (inclusive!): an exclusive bound is refused with EPERM (CLAUDE.md).
    let _ = ictx.seek(from, ..=from);
    let mut end: Option<f64> = None;
    for res in ictx.packets() {
        let Ok((s, packet)) = res else { break };
        if s.index() != stream {
            continue;
        }
        if let Some(pts) = packet.pts().filter(|p| *p != NOPTS) {
            let at = (pts + packet.duration().max(0)) as f64 * unit;
            end = Some(end.map_or(at, |e: f64| e.max(at)));
        }
    }
    end
}

/// Read the file's picture stream and its `audio_index`-th audio stream. The failures are ids the
/// page words (`unreadable`, `no_video`), never FFmpeg's text, which names the file.
pub(crate) fn probe(path: &Path, audio_index: usize) -> Result<Source, String> {
    use ffmpeg_the_third as ffmpeg;
    use ffmpeg::format::stream::Disposition;
    let mut ictx = ffmpeg::format::input(path).map_err(|_| "unreadable".to_string())?;
    // FFmpeg's own choice (it passes over a one-frame cover even where the container does not
    // mark it as one), never a cover picture; the encode maps this stream by its index.
    let cover = |s: &ffmpeg::format::stream::Stream| s.disposition().contains(Disposition::ATTACHED_PIC);
    let video = ictx
        .streams()
        .best(ffmpeg::media::Type::Video)
        .filter(|s| !cover(s))
        .or_else(|| ictx.streams().find(|s| s.parameters().medium() == ffmpeg::media::Type::Video && !cover(s)))
        .ok_or("no_video")?;
    let video_stream = video.index();
    let rate = video.avg_frame_rate();
    let fps = if rate.denominator() > 0 { rate.numerator() as f64 / rate.denominator() as f64 } else { 0.0 };
    let tb = video.time_base();
    let unit = tb.numerator() as f64 / tb.denominator().max(1) as f64;
    let (v_start, v_len) = (video.start_time(), video.duration());
    let mut source = Source { video_stream, fps, ..Default::default() };
    // SAFETY: the stream's codec parameters, alive while `video` borrows the context; the pixel
    // format's descriptor is a static table entry, or null for an unknown format.
    unsafe {
        let par = video.parameters().as_ptr();
        if !par.is_null() {
            source.width = (*par).width.max(0) as u32;
            source.height = (*par).height.max(0) as u32;
            use ffmpeg::ffi::AVColorTransferCharacteristic as Trc;
            source.hdr = matches!((*par).color_trc, Trc::SMPTE2084 | Trc::ARIB_STD_B67);
            let desc = ffmpeg::ffi::av_pix_fmt_desc_get(ffmpeg::ffi::AVPixelFormat((*par).format));
            source.bit_depth = if desc.is_null() { 8 } else { (*desc).comp[0].depth as u32 };
        }
    }
    let audio = ictx.streams().filter(|s| s.parameters().medium() == ffmpeg::media::Type::Audio).nth(audio_index);
    if let Some(a) = audio {
        // SAFETY: as above, for the audio stream's parameters.
        let channels = unsafe {
            let par = a.parameters().as_ptr();
            if par.is_null() { 0 } else { (*par).ch_layout.nb_channels.max(0) as u32 }
        };
        source.audio = Some((a.parameters().id().name().to_string(), channels));
    }
    // The file's clock begins at its start time, which `-ss` counts from.
    // SAFETY: a field of the open context.
    let file_start = unsafe { (*ictx.as_ptr()).start_time };
    let file_start = if file_start == NOPTS { 0.0 } else { file_start as f64 / ffmpeg::ffi::AV_TIME_BASE as f64 };
    let container = if ictx.duration() > 0 { ictx.duration() as f64 / ffmpeg::ffi::AV_TIME_BASE as f64 } else { 0.0 };
    let end = if v_len > 0 && v_len != NOPTS {
        Some((if v_start == NOPTS { 0 } else { v_start } + v_len) as f64 * unit)
    } else if container > 0.0 {
        scan_end(&mut ictx, video_stream, file_start + container)
    } else {
        None
    };
    source.duration = end.map_or(0.0, |e| (e - file_start).max(0.0));
    Ok(source)
}

/// Why a source is not converted: the words are the page's, by these ids.
pub(crate) fn refusal(source: &Source) -> Option<&'static str> {
    let (long, short) = (source.width.max(source.height), source.width.min(source.height));
    if long > 1920 || short > 1080 {
        return Some("too_large");
    }
    if source.hdr || source.bit_depth > 8 {
        return Some("hdr");
    }
    // A picture whose length is not known cannot be listed as a film, and would be cut short or
    // promised past its end: refused rather than guessed.
    if source.duration < 0.5 {
        return Some("no_duration");
    }
    None
}

/// Which transport the conversion is for, and so its shape.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    /// Cast: HLS, stereo AAC.
    Hls,
    /// DLNA: one progressive MPEG-TS.
    Ts,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Audio {
    None,
    Copy,
    /// Encoded with one of FFmpeg's own encoders (LGPL: `aac`, `ac3`): channels, kbit/s, and
    /// whether a 5.1 source is folded to stereo by the downmix the HLS rendition uses.
    Encode { codec: &'static str, channels: u32, kbps: u32, fold_51: bool },
}

impl Audio {
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Audio::None => "none",
            Audio::Copy => "copy",
            Audio::Encode { codec, .. } => codec,
        }
    }
}

/// Codecs a television takes inside an MPEG-TS, so the DLNA stream carries them as they are.
const TS_AUDIO_COPY: &[&str] = &["aac", "ac3", "eac3", "mp3", "mp2"];

fn aac(channels: u32) -> Audio {
    Audio::Encode { codec: "aac", channels, kbps: if channels > 2 { 384 } else { 192 }, fold_51: false }
}

/// The audio of the conversion when it starts at the film's beginning.
pub(crate) fn audio_plan(target: Target, audio: Option<&(String, u32)>) -> Audio {
    let Some((codec, channels)) = audio else { return Audio::None };
    let channels = if *channels == 0 { 2 } else { *channels };
    match target {
        // Measured on the receiver: HLS plays H.264 with stereo AAC; AC-3 and E-AC-3 are refused
        // and 5.1 AAC in TS starts and then kills the receiver's app (docs/casting.md). Always
        // encoded, even from stereo AAC: segments of two runs join, and a copied stream cannot be
        // cut where the picture is (`audio_from`), so every run encodes it the same way.
        Target::Hls => Audio::Encode { codec: "aac", channels: 2, kbps: 192, fold_51: channels == 6 },
        Target::Ts if TS_AUDIO_COPY.contains(&codec.as_str()) => Audio::Copy,
        Target::Ts => aac(channels.min(6)),
    }
}

/// The audio of a run that starts at `start`. A copied stream is cut at the packet, not at the
/// picture: `-ss` before the input keeps the audio from before the video's keyframe (measured: a
/// DLNA stream from 5 s had its sound 5 s ahead of the picture). So from anywhere but the
/// beginning, what would be copied is encoded again — as AC-3 where it was AC-3 or E-AC-3 (the
/// surround a television's own player was made for), as AAC otherwise.
pub(crate) fn audio_from(plan: &Audio, source: Option<&(String, u32)>, start: f64) -> Audio {
    if *plan != Audio::Copy || start <= 0.0 {
        return plan.clone();
    }
    let (codec, channels) = source.map_or(("aac", 2), |(c, n)| (c.as_str(), if *n == 0 { 2 } else { *n }));
    match codec {
        "ac3" | "eac3" => {
            let ch = channels.min(6);
            Audio::Encode { codec: "ac3", channels: ch, kbps: if ch > 2 { 448 } else { 192 }, fold_51: false }
        }
        _ => aac(channels.min(6)),
    }
}

/// The bitrate for this picture, kbit/s: what a television's H.264 decoder and a home network
/// take without a second thought, scaled by the picture's area.
pub(crate) fn video_bitrate(width: u32, height: u32) -> u32 {
    let pixels = width as u64 * height as u64;
    if pixels <= 720 * 576 {
        2500
    } else if pixels <= 1280 * 720 {
        5000
    } else {
        8000
    }
}

/// The H.264 level: 4.1 is 1080p at 30 frames, which Cast and every television of the last
/// decade decode; a faster 1080p needs 4.2 (Chromecast's own limit).
pub(crate) fn video_level(width: u32, height: u32, fps: f64) -> &'static str {
    let macroblocks = (width.div_ceil(16) * height.div_ceil(16)) as f64;
    if macroblocks * fps.max(1.0) > 245_760.0 {
        "4.2"
    } else {
        "4.1"
    }
}

/// Everything that decides the encode, fixed for the conversion's life.
#[derive(Clone, Debug)]
pub(crate) struct Plan {
    pub target: Target,
    pub encoder: Encoder,
    pub video_stream: usize,
    pub audio_index: usize,
    /// The audio from the film's beginning; a run from elsewhere may encode it (`audio_from`).
    pub audio: Audio,
    pub source_audio: Option<(String, u32)>,
    pub bitrate: u32,
    pub level: &'static str,
    /// The keyframe interval in frames, beside the forced ones: a stream with no frame near a
    /// multiple of 4 s still gets keyframes.
    pub gop: u32,
}

impl Plan {
    pub(crate) fn new(target: Target, encoder: Encoder, source: &Source, audio_index: usize) -> Plan {
        let fps = if source.fps > 0.0 && source.fps < 241.0 { source.fps } else { 25.0 };
        Plan {
            target,
            encoder,
            video_stream: source.video_stream,
            audio_index,
            audio: audio_plan(target, source.audio.as_ref()),
            source_audio: source.audio.clone(),
            bitrate: video_bitrate(source.width, source.height),
            level: video_level(source.width, source.height, fps),
            gop: (fps * SEGMENT).round().max(1.0) as u32,
        }
    }

    pub(crate) fn audio_at(&self, start: f64) -> Audio {
        audio_from(&self.audio, self.source_audio.as_ref(), start)
    }

    /// Bytes a conversion of `seconds` of film writes, with a tenth to spare for the container.
    pub(crate) fn estimate(&self, seconds: f64) -> u64 {
        let audio = match self.audio_at(1.0) {
            Audio::Encode { kbps, .. } => kbps,
            Audio::Copy => 640,
            Audio::None => 0,
        };
        let kbits = (self.bitrate * 3 / 2 + audio) as f64 * seconds.max(0.0);
        (kbits * 1000.0 / 8.0 * 1.1) as u64
    }
}

/// A directory as a part of an output template: the HLS muxer reads `%` in the segment name as a
/// format, so a path that has one (`C:\Users\100%\…`) must say it twice.
fn template_dir(dir: &str) -> String {
    dir.replace('%', "%%")
}

/// The ffmpeg arguments for one run from `segment`, for at most `length` seconds of film (`None`:
/// to the end). Pure, so a test pins it.
pub(crate) fn args(src: &str, plan: &Plan, start: f64, segment: usize, length: Option<f64>, dir: &str) -> Vec<String> {
    let mut a: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-progress", "pipe:1"]
        .map(String::from)
        .to_vec();
    if start > 0.0 {
        a.extend(["-ss".into(), format!("{start:.3}")]);
    }
    let audio = plan.audio_at(start);
    a.extend(["-i".into(), src.into(), "-map".into(), format!("0:{}", plan.video_stream)]);
    if audio != Audio::None {
        a.extend(["-map".into(), format!("0:a:{}?", plan.audio_index)]);
    }
    a.push("-sn".into());
    if let Some(length) = length {
        a.extend(["-t".into(), format!("{length:.3}")]);
    }
    // An interlaced picture is deinterlaced (`deint=interlaced` leaves a progressive one alone);
    // H.264 4:2:0 wants even sides; and 8-bit 4:2:0 is what the hardware encoders take.
    a.extend(["-vf".into(), "bwdif=mode=send_frame:deint=interlaced,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=nv12".into()]);
    a.extend(plan.encoder.args(plan.bitrate, plan.level));
    a.extend(["-g".into(), plan.gop.to_string(), "-force_key_frames".into(), format!("expr:gte(t,n_forced*{SEGMENT})")]);
    match &audio {
        Audio::None => {}
        Audio::Copy => a.extend(["-c:a".into(), "copy".into()]),
        Audio::Encode { codec, channels, kbps, fold_51 } => {
            a.extend(["-c:a".into(), codec.to_string(), "-b:a".into(), format!("{kbps}k")]);
            if *fold_51 {
                // The rendition's downmix (cast/mod.rs `hls_prepare`): dialogue kept forward.
                a.extend([
                    "-af".into(),
                    "pan=stereo|c0=0.4142*c0+0.2929*c2+0.2929*c4+0.2929*c3|c1=0.4142*c1+0.2929*c2+0.2929*c5+0.2929*c3".into(),
                ]);
            } else {
                a.extend(["-ac".into(), channels.to_string()]);
            }
        }
    }
    let dir = dir.trim_end_matches(['/', '\\']);
    let sep = if dir.contains('\\') && !dir.contains('/') { '\\' } else { '/' };
    match plan.target {
        Target::Hls => {
            a.extend(["-f".into(), "hls".into(), "-hls_time".into(), format!("{SEGMENT}"), "-hls_list_size".into(), "0".into()]);
            a.extend(["-hls_flags".into(), "temp_file+independent_segments".into()]);
            a.extend(["-start_number".into(), segment.to_string()]);
            // The segment's place in the film, so a run started at a seek makes segments that
            // join the ones made before it.
            if start > 0.0 {
                a.extend(["-output_ts_offset".into(), format!("{start:.3}")]);
            }
            a.extend(["-hls_segment_filename".into(), format!("{}{sep}seg%05d.ts", template_dir(dir))]);
            // ffmpeg's own playlist, which nobody reads: the served one is `PLAYLIST`, written whole.
            a.push(format!("{dir}{sep}ffmpeg.m3u8"));
        }
        Target::Ts => {
            a.extend(["-f".into(), "mpegts".into(), format!("{dir}{sep}{STREAM}")]);
        }
    }
    a
}

/// How many segments a film of `duration` seconds is cut into. A remainder shorter than a
/// frame is not a segment: the encoder would never make it.
pub(crate) fn segment_count(duration: f64) -> usize {
    ((duration - 0.05).max(0.0) / SEGMENT).ceil().max(1.0) as usize
}

/// The playlist the receiver reads: the whole film, before a frame of it is encoded.
pub(crate) fn playlist(duration: f64) -> String {
    let n = segment_count(duration);
    let mut text = String::from(
        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n",
    );
    for i in 0..n {
        let length = if i + 1 == n { (duration - SEGMENT * i as f64).max(0.1) } else { SEGMENT };
        text.push_str(&format!("#EXTINF:{length:.6},\n{}\n", segment_name(i)));
    }
    text.push_str("#EXT-X-ENDLIST\n");
    text
}

pub(crate) fn segment_name(index: usize) -> String {
    format!("seg{index:05}.ts")
}

/// The index of a segment's file name, or `None` for anything else.
pub(crate) fn segment_index(name: &str) -> Option<usize> {
    let digits = name.strip_prefix("seg")?.strip_suffix(".ts")?;
    (digits.len() == 5 && digits.bytes().all(|b| b.is_ascii_digit())).then(|| digits.parse().ok())?
}

/// FFmpeg's error line as a log may carry it: every path in it replaced, the ones this conversion
/// knows by name and anything else that looks like one by its shape. What leaves the host as an
/// answer is never this, only an id (`encoder_failed`, …).
pub(crate) fn redact(line: &str, known: &[&str]) -> String {
    let mut text = line.to_string();
    for k in known.iter().filter(|k| k.len() > 1) {
        text = text.replace(k, "<path>");
    }
    text.split(' ')
        .map(|w| if w.contains('/') || w.contains('\\') || w.contains(":\\") { "<path>" } else { w })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Bytes free for this process on the disk `dir` is on, or `None` where it cannot be asked.
fn free_bytes(dir: &Path) -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt as _;
        let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        // SAFETY: a zeroed out-structure of the right type and a NUL-terminated path.
        let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
            return None;
        }
        Some(s.f_bavail as u64 * s.f_frsize as u64)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt as _;
        let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut free = 0u64;
        // SAFETY: a NUL-terminated wide path and one out-parameter; the others may be null.
        let ok = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
        };
        (ok != 0).then_some(free)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = dir;
        None
    }
}

// ---- A conversion while it runs.

/// How the current run of a conversion stands.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Phase {
    Running,
    /// Ended having made what it was asked for.
    Done,
    /// Ended without it, or the conversion was stopped: nothing more is coming.
    Failed,
}

#[derive(Default)]
struct Run {
    /// Bumped by every start: a run that ends reports only if it is still the current one.
    generation: u64,
    /// The segment the current run began at, and the first one it will not make: the next one an
    /// earlier run made, or the end of the film.
    first: usize,
    limit: usize,
    /// The current run's ffmpeg, while it runs. Replaced only under this lock.
    child: Option<std::process::Child>,
    /// Encoders replaced and not yet reaped. Whichever launch takes the hand-over next reaps every
    /// one of them before it spawns, so a run decided later than another that took an encoder, but
    /// launched before it, still never writes beside that encoder.
    retired: Vec<std::process::Child>,
    /// When the current run's output last moved, and whether it ever did.
    moved_at: Option<Instant>,
    encoded: bool,
    /// Why the watchdog ended the current run, when it did (`stalled`, `no_space`).
    killed_for: Option<&'static str>,
    /// The encoder's speed (× real time) as its `-progress` says it.
    speed: f64,
    /// How the current run ended, once it has.
    outcome: Option<Result<(), String>>,
    /// The conversion is over (the session ended, or a run failed): nothing starts again.
    stopped: bool,
}

/// What the page is told about a conversion, and what the issue report keeps.
#[derive(Serialize, Clone, Debug)]
pub struct ConvertInfo {
    /// The served file: the playlist, or the growing stream.
    pub path: String,
    pub encoder: &'static str,
    pub target: Target,
    /// Where the stream begins in the film (DLNA's position is counted from here).
    pub start: f64,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub bitrate: u32,
    /// `copy`, `aac`, `ac3` or `none`: the first run's.
    pub audio: &'static str,
}

pub struct Conversion {
    service: Weak<CastService>,
    ffmpeg: PathBuf,
    src: PathBuf,
    pub(crate) dir: PathBuf,
    plan: Plan,
    segments: usize,
    /// The most the directory may hold: twice the estimate of the whole film.
    budget: u64,
    run: Mutex<Run>,
    /// Held from ending the run a new one replaces to the new one's encoder being registered (or
    /// ended): one encoder writes into the directory at a time, however fast seeks follow.
    handoff: Mutex<()>,
    pub(crate) info: ConvertInfo,
}

/// A run decided under the lock and started outside it.
struct Launch {
    generation: u64,
    start: f64,
    segment: usize,
    length: Option<f64>,
}

impl Conversion {
    fn lock(&self) -> std::sync::MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn has_segment(&self, index: usize) -> bool {
        self.dir.join(segment_name(index)).is_file()
    }

    /// Decide a run from `segment` (the DLNA stream: from its start), under the lock that every
    /// other decision takes: the generation moves, and the run it replaces is handed back to be
    /// ended before the new one begins.
    fn begin(&self, run: &mut Run, segment: usize) -> Option<Launch> {
        if run.stopped {
            return None;
        }
        run.generation += 1;
        let (start, limit) = match self.plan.target {
            // Up to the next segment an earlier run made: a seek back re-encodes the gap, not the
            // rest of the film again.
            Target::Hls => (segment as f64 * SEGMENT, ((segment + 1)..self.segments).find(|&i| self.has_segment(i)).unwrap_or(self.segments)),
            Target::Ts => (self.info.start, self.segments),
        };
        run.first = segment;
        run.limit = limit;
        run.outcome = None;
        run.moved_at = Some(Instant::now());
        run.encoded = false;
        run.killed_for = None;
        let length = (self.plan.target == Target::Hls && limit < self.segments).then(|| (limit - segment) as f64 * SEGMENT);
        if let Some(child) = run.child.take() {
            run.retired.push(child);
        }
        Some(Launch { generation: run.generation, start, segment, length })
    }

    /// Start a decided run: every run replaced so far is ended and reaped first, so one encoder
    /// writes into the directory at a time. The hand-over is serialized, and the encoders to reap
    /// are read under it rather than taken when the run was decided: two seeks in a row may reach
    /// the hand-over in either order, and the first to get it reaps what both replaced.
    fn launch(self: &Arc<Self>, launch: Launch) {
        let me = self.clone();
        std::thread::spawn(move || {
            if let Some(handoff) = me.hand_over(launch.generation) {
                me.clone().run(launch.generation, launch.start, launch.segment, launch.length, handoff);
            }
        });
    }

    /// The hand-over, on a launch's thread: `handoff` taken, every replaced encoder ended and
    /// reaped, and then whether run `generation` may still spawn — not when the conversion stopped,
    /// or a newer run was decided, while it waited. `stop` takes `handoff` too, so an encoder it took
    /// is reaped before any launch gets here, and a launch that got here first has its own encoder
    /// registered (or ended) before `stop` looks.
    fn hand_over(&self, generation: u64) -> Option<std::sync::MutexGuard<'_, ()>> {
        let handoff = self.handoff.lock().unwrap_or_else(|p| p.into_inner());
        let retired = std::mem::take(&mut self.lock().retired);
        for mut old in retired {
            let _ = old.kill();
            let _ = old.wait();
        }
        let run = self.lock();
        if run.stopped || run.generation != generation {
            return None;
        }
        drop(run);
        Some(handoff)
    }

    fn start_run(self: &Arc<Self>, segment: usize) {
        let launch = self.begin(&mut self.lock(), segment);
        if let Some(launch) = launch {
            self.launch(launch);
        }
    }

    /// Record how run `generation` ended, if it is still the current one. A failure ends the
    /// conversion: a request must not bring it back.
    fn finish(&self, generation: u64, outcome: Result<(), String>) {
        let mut run = self.lock();
        if run.generation != generation {
            return;
        }
        run.child = None;
        if outcome.is_err() {
            run.stopped = true;
        }
        run.outcome = Some(outcome);
    }

    /// One run of ffmpeg, from spawn to reaping, on its own thread.
    fn run(self: Arc<Self>, generation: u64, start: f64, segment: usize, length: Option<f64>, handoff: std::sync::MutexGuard<'_, ()>) {
        use std::io::BufRead as _;
        let Some(service) = self.service.upgrade() else { return };
        if service.closing.load(std::sync::atomic::Ordering::Relaxed) {
            return self.finish(generation, Err("canceled".into()));
        }
        let mut cmd = ffmpeg_command(&self.ffmpeg);
        cmd.args(args(&self.src.to_string_lossy(), &self.plan, start, segment, length, &self.dir.to_string_lossy()))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(_) => return self.finish(generation, Err("no_ffmpeg".into())),
        };
        #[cfg(windows)]
        super::prepare::end_with_the_player(&child);
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        {
            // Spawned after the conversion stopped, or after a newer run was decided, or while the
            // player quits: it ends at once, and nobody else's encoder is touched.
            let mut run = self.lock();
            if run.stopped || run.generation != generation || service.closing.load(std::sync::atomic::Ordering::Relaxed) {
                drop(run);
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
            run.child = Some(child);
        }
        // Registered: a newer run takes this encoder from here and reaps it itself.
        drop(handoff);

        let last_error = Arc::new(Mutex::new(String::new()));
        let sink = last_error.clone();
        let mut err_thread = Some(std::thread::spawn(move || {
            if let Some(stderr) = stderr {
                for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        *sink.lock().unwrap_or_else(|p| p.into_inner()) = line;
                    }
                }
            }
        }));
        let mut join_err = || {
            if let Some(t) = err_thread.take() {
                let _ = t.join();
            }
        };
        let watchdog = {
            let me = self.clone();
            std::thread::spawn(move || me.watch(generation))
        };

        if let Some(stdout) = stdout {
            let mut last_us = -1i64;
            for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
                let mut run = self.lock();
                if run.generation != generation {
                    break;
                }
                if let Some(v) = line.strip_prefix("speed=") {
                    if let Ok(speed) = v.trim().trim_end_matches('x').parse::<f64>() {
                        run.speed = speed;
                    }
                } else if let Some(v) = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms=")) {
                    // `out_time_ms` is microseconds too (a known quirk).
                    if let Ok(us) = v.trim().parse::<i64>() {
                        if us > last_us {
                            last_us = us;
                            run.moved_at = Some(Instant::now());
                            run.encoded |= us > 0;
                        }
                    }
                }
            }
        }

        // Reaped while no other run is being started, so an encoder that is finishing on its own is
        // not still writing when the next one begins.
        let handoff = self.handoff.lock().unwrap_or_else(|p| p.into_inner());
        let (child, killed_for) = {
            let mut run = self.lock();
            if run.generation != generation {
                // Replaced: the newer run reaps it.
                drop(run);
                drop(handoff);
                join_err();
                let _ = watchdog.join();
                return;
            }
            (run.child.take(), run.killed_for)
        };
        let outcome = match child {
            Some(mut child) => match child.wait() {
                Ok(status) if status.success() => Ok(()),
                _ => {
                    join_err();
                    let line = last_error.lock().unwrap_or_else(|p| p.into_inner()).clone();
                    let known = [self.src.to_string_lossy().into_owned(), self.dir.to_string_lossy().into_owned()];
                    let known: Vec<&str> = known.iter().map(String::as_str).collect();
                    eprintln!("[cast] conversion failed: {}", redact(&line, &known));
                    Err("encoder_failed".into())
                }
            },
            // Taken from under it: the watchdog (and it says why) or a stop.
            None => Err(killed_for.unwrap_or("canceled").into()),
        };
        drop(handoff);
        if let Err(e) = &outcome {
            eprintln!("[cast] conversion ended: {e}");
        }
        self.finish(generation, outcome);
        join_err();
        let _ = watchdog.join();
    }

    /// While run `generation` lasts: end it when its output stops moving for `STALL`, when the
    /// disk under it runs low, or when the directory outgrows its budget.
    fn watch(&self, generation: u64) {
        let mut tick = 0u32;
        loop {
            std::thread::sleep(Duration::from_millis(500));
            tick += 1;
            let disk = if tick.is_multiple_of(10) {
                let low = free_bytes(&self.dir).is_some_and(|f| f < DISK_SPARE / 2);
                low || super::util::dir_size(&self.dir) > self.budget
            } else {
                false
            };
            let mut run = self.lock();
            if run.generation != generation || run.outcome.is_some() || run.stopped {
                return;
            }
            let stalled = run.moved_at.is_some_and(|t| t.elapsed() > STALL);
            if !(stalled || disk) {
                continue;
            }
            let why = if disk { "no_space" } else { "stalled" };
            // The end is published before the lock is let go: a request in between must not start
            // the conversion again over a disk that is full.
            run.killed_for = Some(why);
            run.stopped = true;
            run.outcome = Some(Err(why.into()));
            // Ended inside the hand-over, as every replaced encoder is: moved to `retired` under
            // this lock, so a `stop` that comes first finds it there and reaps it before it returns,
            // and reaped here under `handoff` otherwise. Taken out and killed beside the hand-over,
            // it could still be writing after `stop` had returned.
            let Some(child) = run.child.take() else { return };
            run.retired.push(child);
            drop(run);
            let handoff = self.handoff.lock().unwrap_or_else(|p| p.into_inner());
            let retired = std::mem::take(&mut self.lock().retired);
            for mut old in retired {
                let _ = old.kill();
                let _ = old.wait();
            }
            drop(handoff);
            return;
        }
    }

    /// How the current run stands.
    pub(crate) fn phase(&self) -> Phase {
        let run = self.lock();
        match &run.outcome {
            _ if run.stopped => Phase::Failed,
            None => Phase::Running,
            Some(Ok(())) => Phase::Done,
            Some(Err(_)) => Phase::Failed,
        }
    }

    pub(crate) fn speed(&self) -> f64 {
        self.lock().speed
    }

    /// Ends the conversion: no run starts again, its own running encoder is killed (never another
    /// conversion's, nor a prepare's), its files go.
    pub(crate) fn stop(&self) {
        // Published first: a launch that checks after this spawns nothing, and one that spawned
        // already ends its own encoder when it sees it.
        self.lock().stopped = true;
        // Then the encoders are taken and ended inside the hand-over, never beside it: a launch
        // between draining the replaced encoders and spawning its own would otherwise find nothing
        // to reap while one taken here still writes.
        let handoff = self.handoff.lock().unwrap_or_else(|p| p.into_inner());
        let children = {
            let mut run = self.lock();
            let mut children = std::mem::take(&mut run.retired);
            children.extend(run.child.take());
            children
        };
        for mut child in children {
            let _ = child.kill();
            let _ = child.wait();
        }
        drop(handoff);
        let _ = std::fs::remove_dir_all(&self.dir);
    }

    /// Whether a request for `index` moves the encoder: it is behind where the run began, past
    /// what the run will make, far ahead of it, or the run has ended without it.
    fn should_move(&self, run: &Run, index: usize) -> bool {
        let cursor = (run.first..run.limit).find(|&i| !self.has_segment(i)).unwrap_or(run.limit);
        index < run.first || index >= run.limit || index > cursor + AHEAD || run.outcome.is_some()
    }

    /// Hold a request for segment `index` until it exists, moving the encoder to it when it is not
    /// coming soon. `false`: it will not exist (the conversion is over, or out of the film).
    ///
    /// **One decision per conversion.** The decision and the move are made under the run's lock, and
    /// a request may move the encoder only if nobody has moved it since the request arrived: a
    /// request left over from before a seek (a receiver's prefetch, a retry) does not drag the
    /// encoder back from where the newer one put it.
    pub(crate) async fn wait_segment(self: &Arc<Self>, index: usize) -> bool {
        self.hold_segment(index, true).await
    }

    /// The same wait for a request that only asks about segment `index` (a `HEAD`): it never moves
    /// the encoder, so a receiver probing far ahead does not take it from where playback needs it.
    /// A segment the running encoder is not going to reach is `false` at once.
    pub(crate) async fn probe_segment(self: &Arc<Self>, index: usize) -> bool {
        self.hold_segment(index, false).await
    }

    async fn hold_segment(self: &Arc<Self>, index: usize, may_move: bool) -> bool {
        if index >= self.segments {
            return false;
        }
        let until = Instant::now() + HOLD;
        let mut seen: Option<u64> = None;
        let mut moved = false;
        loop {
            if self.has_segment(index) {
                return true;
            }
            let launch = {
                let mut run = self.lock();
                if run.stopped {
                    return false;
                }
                if !may_move {
                    if self.should_move(&run, index) {
                        return false;
                    }
                    None
                } else if !moved && run.generation == *seen.get_or_insert(run.generation) && self.should_move(&run, index) {
                    moved = true;
                    self.begin(&mut run, index)
                } else {
                    None
                }
            };
            if let Some(launch) = launch {
                self.launch(launch);
            }
            if Instant::now() > until {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    }

    /// Bytes of the growing stream there are now.
    pub(crate) fn stream_len(&self) -> u64 {
        std::fs::metadata(self.dir.join(STREAM)).map(|m| m.len()).unwrap_or(0)
    }
}

/// The conversion and the number of the attempt that owns it (`CastService::convert`).
#[derive(Default)]
pub(crate) struct ConvertSlot {
    /// Bumped by every start and every stop: an attempt whose number is gone ends.
    epoch: u64,
    current: Option<Arc<Conversion>>,
}

fn slot(service: &CastService) -> std::sync::MutexGuard<'_, ConvertSlot> {
    service.convert.lock().unwrap_or_else(|p| p.into_inner())
}

/// What the page asks for.
#[derive(serde::Deserialize)]
pub struct ConvertArgs {
    pub path: String,
    pub target: Target,
    /// The local playhead: where the television starts.
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub audio_index: i64,
}

/// Remove what conversions left in `base` (the cast cache's `.hls`), except `keep`.
fn sweep(base: &Path, keep: &[PathBuf]) {
    if let Ok(entries) = std::fs::read_dir(base) {
        for entry in entries.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with("conv-") && !keep.contains(&path) {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
}

/// What a previous run of the player left (it was ended without its quit path): a conversion is as
/// large as the film, and nothing serves it any more. Run off the caller's thread, so a conversion
/// of this run may already exist: it is spared like any other sweep spares it.
pub(crate) fn sweep_stale(service: &Arc<CastService>) {
    sweep_now(service);
}

/// Remove every conversion's directory that nothing serves or runs, under the lock a conversion
/// takes from creating its directory to installing itself.
fn sweep_now(service: &Arc<CastService>) {
    let _dirs = service.dirs.lock().unwrap_or_else(|p| p.into_inner());
    sweep(&service.cache_dir().join(super::HLS_DIR), &in_use(service));
}

/// The directories a sweep of the cast cache must spare: the one the LAN server answers from (a
/// conversion's stream is a file inside it) and the running conversion's.
pub(crate) fn in_use(service: &Arc<CastService>) -> Vec<PathBuf> {
    let mut keep = Vec::new();
    if let Some(served) = super::served_path(service) {
        if let Some(parent) = served.parent() {
            keep.push(parent.to_path_buf());
        }
        keep.push(served);
    }
    if let Some(c) = current(service) {
        keep.push(c.dir.clone());
    }
    keep
}

/// Start a conversion and answer once the television can be given it: the first segment at the
/// start position exists (Cast), or the stream has its lead (DLNA). A second conversion ends the
/// first, as a second prepare does. The refusals and failures are ids the page words: `too_large`,
/// `hdr`, `no_duration`, `no_video`, `unreadable`, `no_encoder`, `no_space`, `encoder_failed`,
/// `stalled`, `canceled`.
pub async fn start(service: &Arc<CastService>, a: ConvertArgs) -> Result<ConvertInfo, String> {
    // This attempt owns the conversion from now: what ran ends, and a stop from here on (the
    // session ending while the file is still being read) ends this attempt too.
    let (epoch, old) = {
        let mut slot = slot(service);
        slot.epoch += 1;
        (slot.epoch, slot.current.take())
    };
    if let Some(old) = old {
        old.stop();
    }
    let owned = || slot(service).epoch == epoch;

    let src = PathBuf::from(&a.path);
    if !src.is_file() {
        return Err("unreadable".into());
    }
    let ffmpeg = super::ffmpeg_bin().ok_or("no_ffmpeg")?;
    let audio_index = a.audio_index.max(0) as usize;
    let probed = {
        let src = src.clone();
        crate::net_runtime::spawn_blocking(move || probe(&src, audio_index)).await.map_err(|_| "unreadable".to_string())??
    };
    #[cfg(test)]
    {
        let pause = service.convert_pause.load(std::sync::atomic::Ordering::Relaxed);
        tokio::time::sleep(Duration::from_millis(pause)).await;
    }
    if !owned() {
        return Err("canceled".into());
    }
    if let Some(why) = refusal(&probed) {
        return Err(why.into());
    }
    let duration = probed.duration;
    let segments = segment_count(duration);
    let position = a.position.clamp(0.0, duration);
    let first = ((position / SEGMENT).floor() as usize).min(segments - 1);
    let start = match a.target {
        Target::Hls => first as f64 * SEGMENT,
        // The stream begins at the playhead's second: the television counts from there.
        Target::Ts => position.floor(),
    };

    let base = service.cache_dir().join(super::HLS_DIR);
    std::fs::create_dir_all(&base).map_err(|_| "unreadable".to_string())?;
    // One conversion's files at a time, under the rendition's transient dot-dir: whatever is there
    // and not being served now is a leftover.
    sweep_now(service);

    let mut skip: Vec<Encoder> = Vec::new();
    loop {
        let encoder = {
            let (ffmpeg, skip) = (ffmpeg.clone(), skip.clone());
            crate::net_runtime::spawn_blocking(move || find_encoder(&ffmpeg, &skip)).await.map_err(|_| "no_encoder".to_string())?
        };
        if !owned() {
            return Err("canceled".into());
        }
        let Some(encoder) = encoder else {
            return Err(if skip.is_empty() { "no_encoder" } else { "encoder_failed" }.into());
        };
        let plan = Plan::new(a.target, encoder, &probed, audio_index);
        // Room for what this conversion can come to hold, and to spare. HLS: the whole film — the
        // playlist offers all of it, and a seek back fills the part before the start inside this same
        // conversion, with no second check. DLNA: what is left from the start, since a seek there is
        // a new conversion with a check of its own.
        let need = plan.estimate(if a.target == Target::Hls { duration } else { duration - start });
        if free_bytes(&base).is_some_and(|free| free < need + DISK_SPARE) {
            return Err("no_space".into());
        }
        let conversion = {
            // From its directory to its install, no sweep runs: one would see the directory and not yet
            // its owner.
            let _dirs = service.dirs.lock().unwrap_or_else(|p| p.into_inner());
            let dir = base.join(format!("conv-{:016x}", rand::random::<u64>()));
            std::fs::create_dir_all(&dir).map_err(|_| "unreadable".to_string())?;
            let path = match a.target {
                Target::Hls => {
                    std::fs::write(dir.join(PLAYLIST), playlist(duration)).map_err(|_| "no_space".to_string())?;
                    dir.join(PLAYLIST)
                }
                Target::Ts => dir.join(STREAM),
            };
            let conversion = Arc::new(Conversion {
                service: Arc::downgrade(service),
                ffmpeg: ffmpeg.clone(),
                src: src.clone(),
                dir: dir.clone(),
                budget: plan.estimate(duration) * 2 + 64 * 1024 * 1024,
                info: ConvertInfo {
                    path: path.to_string_lossy().into_owned(),
                    encoder: encoder.ffmpeg_name(),
                    target: a.target,
                    start,
                    duration,
                    width: probed.width,
                    height: probed.height,
                    bitrate: plan.bitrate,
                    audio: plan.audio_at(start).name(),
                },
                plan,
                segments,
                run: Mutex::new(Run::default()),
                handoff: Mutex::new(()),
            });
            {
                let mut slot = slot(service);
                if slot.epoch != epoch {
                    drop(slot);
                    conversion.stop();
                    return Err("canceled".into());
                }
                slot.current = Some(conversion.clone());
            }
            conversion
        };
        conversion.start_run(first);

        // The first of it, or the reason there is none.
        let ready = match a.target {
            Target::Hls => conversion.wait_segment(first).await,
            Target::Ts => {
                let until = Instant::now() + HOLD;
                loop {
                    let len = conversion.stream_len();
                    match conversion.phase() {
                        // A run that failed after writing a little is not a stream to hand over.
                        Phase::Failed => break false,
                        // Read again: the last bytes may have landed after `len` was taken.
                        Phase::Done => break conversion.stream_len() > 0,
                        Phase::Running if len >= TS_LEAD_BYTES => break true,
                        Phase::Running => {}
                    }
                    if Instant::now() > until {
                        break false;
                    }
                    tokio::time::sleep(Duration::from_millis(80)).await;
                }
            }
        };
        if ready && owned() {
            return Ok(conversion.info.clone());
        }
        let (why, encoded) = {
            let run = conversion.lock();
            let why = match &run.outcome {
                Some(Err(e)) => e.clone(),
                _ if run.stopped => "canceled".into(),
                _ => "encoder_failed".into(),
            };
            (why, run.encoded)
        };
        {
            let mut slot = slot(service);
            if slot.current.as_ref().is_some_and(|c| Arc::ptr_eq(c, &conversion)) {
                slot.current = None;
            }
        }
        conversion.stop();
        if !owned() {
            return Err("canceled".into());
        }
        // An encoder that passed its trial and could not start this picture: the next one.
        if why == "encoder_failed" && !encoded {
            forget_encoder(encoder);
            skip.push(encoder);
            continue;
        }
        return Err(why);
    }
}

/// The running conversion and its speed (× real time), for the casting screen and the report.
#[derive(Serialize)]
pub struct ConvertStatus {
    pub info: Option<ConvertInfo>,
    pub speed: f64,
    pub running: bool,
}

pub fn status(service: &Arc<CastService>) -> ConvertStatus {
    let current = current(service);
    ConvertStatus {
        running: current.as_ref().is_some_and(|c| c.phase() == Phase::Running),
        speed: current.as_ref().map_or(0.0, |c| c.speed()),
        info: current.map(|c| c.info.clone()),
    }
}

/// The encoder this machine converts with, for the page to say before it offers the rung.
pub fn available_encoder() -> Option<&'static str> {
    let ffmpeg = super::ffmpeg_bin()?;
    find_encoder(&ffmpeg, &[]).map(Encoder::ffmpeg_name)
}

/// A DLNA conversion with no encoder behind it, installed as the current one: a test writes its
/// stream by hand and says when it is done (`done_by_hand`), so the server's growing-stream answers
/// are checked at moments a real encoder would not hold still for.
#[cfg(test)]
pub(crate) fn by_hand(service: &Arc<CastService>) -> Arc<Conversion> {
    by_hand_for(service, Target::Ts)
}

/// `by_hand` for either target: an HLS one has no segments until a test writes them.
#[cfg(test)]
pub(crate) fn by_hand_for(service: &Arc<CastService>, target: Target) -> Arc<Conversion> {
    let source = Source { video_stream: 0, width: 1280, height: 720, fps: 25.0, bit_depth: 8, hdr: false, duration: 60.0, audio: None };
    let plan = Plan::new(target, Encoder::VideoToolbox, &source, 0);
    let dir = service.cache_dir().join(super::HLS_DIR).join(format!("conv-{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(STREAM), b"").unwrap();
    let conversion = Arc::new(Conversion {
        service: Arc::downgrade(service),
        ffmpeg: PathBuf::new(),
        src: PathBuf::new(),
        dir: dir.clone(),
        budget: u64::MAX,
        info: ConvertInfo {
            path: dir.join(STREAM).to_string_lossy().into_owned(),
            encoder: "by_hand",
            target,
            start: 0.0,
            duration: source.duration,
            width: source.width,
            height: source.height,
            bitrate: plan.bitrate,
            audio: "none",
        },
        plan,
        segments: segment_count(source.duration),
        run: Mutex::new(Run::default()),
        handoff: Mutex::new(()),
    });
    let mut slot = slot(service);
    slot.epoch += 1;
    slot.current = Some(conversion.clone());
    conversion
}

#[cfg(test)]
impl Conversion {
    /// The hand-written run of `by_hand` has finished.
    pub(crate) fn done_by_hand(&self) {
        let generation = self.lock().generation;
        self.finish(generation, Ok(()));
    }
}

/// `f`, run only while `conversion` is the current one and under the lock every start and stop
/// takes: no newer conversion is installed until `f` is done, so what `f` registers or sends cannot
/// land after a newer conversion's own.
pub(crate) fn while_current<R>(service: &CastService, conversion: &Arc<Conversion>, f: impl FnOnce() -> R) -> Option<R> {
    let slot = slot(service);
    if slot.current.as_ref().is_some_and(|c| Arc::ptr_eq(c, conversion)) {
        Some(f())
    } else {
        None
    }
}

/// The running conversion, if there is one.
pub(crate) fn current(service: &Arc<CastService>) -> Option<Arc<Conversion>> {
    slot(service).current.clone()
}

/// Ends the conversion, and any attempt still starting one: the session that would have used it is
/// over.
pub fn stop(service: &Arc<CastService>) {
    let current = {
        let mut slot = slot(service);
        slot.epoch += 1;
        slot.current.take()
    };
    if let Some(conversion) = current {
        conversion.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A launch whose conversion stopped, or whose run was replaced, while it waited for the
    /// hand-over spawns nothing; the run in charge does.
    #[test]
    fn a_launch_that_reaches_the_hand_over_after_a_stop_spawns_nothing() {
        let cast = CastService::with_cache(crate::cast::tests::scratch("convert-handover").join("cache"));
        let conversion = by_hand(&cast);
        let first = conversion.begin(&mut conversion.lock(), 0).unwrap();
        let second = conversion.begin(&mut conversion.lock(), 0).unwrap();
        assert!(conversion.hand_over(first.generation).is_none(), "a replaced run spawns nothing");
        assert!(conversion.hand_over(second.generation).is_some(), "the run in charge spawns");
        conversion.stop();
        assert!(conversion.hand_over(second.generation).is_none(), "a stopped conversion spawns nothing");
    }

    /// A `HEAD` for a segment far ahead of the encoder is answered at once and leaves the encoder
    /// where it is; the same request as a `GET` moves it.
    #[tokio::test]
    async fn a_probe_far_ahead_does_not_move_the_encoder() {
        let cast = CastService::with_cache(crate::cast::tests::scratch("convert-probe").join("cache"));
        let conversion = by_hand_for(&cast, Target::Hls);
        {
            let mut run = conversion.lock();
            run.first = 0;
            run.limit = conversion.segments;
        }
        let far = AHEAD + 4;
        assert!(far < conversion.segments);
        assert!(!conversion.probe_segment(far).await);
        assert_eq!(conversion.lock().generation, 0, "a probe moved the encoder");
        // Written while a probe for it waits: it is answered once it exists.
        std::fs::write(conversion.dir.join(segment_name(1)), b"ts").unwrap();
        assert!(conversion.probe_segment(1).await);
    }

    /// `stop` ends the encoders it takes inside the hand-over: while a launch holds it, the replaced
    /// encoder stays where that launch reaps it, and nothing is ended beside it.
    #[cfg(unix)]
    #[test]
    fn a_stop_waits_for_the_hand_over_before_it_takes_an_encoder() {
        let cast = CastService::with_cache(crate::cast::tests::scratch("convert-stop").join("cache"));
        let conversion = by_hand(&cast);
        let encoder = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        conversion.lock().retired.push(encoder);
        let launch = conversion.handoff.lock().unwrap();
        let stopping = {
            let conversion = conversion.clone();
            std::thread::spawn(move || conversion.stop())
        };
        std::thread::sleep(Duration::from_millis(150));
        {
            let run = conversion.lock();
            assert!(run.stopped, "the stop is published at once");
            assert_eq!(run.retired.len(), 1, "the encoder is not taken while a launch holds the hand-over");
        }
        drop(launch);
        stopping.join().unwrap();
        assert!(conversion.lock().retired.is_empty());
    }

    fn source(w: u32, h: u32, audio: Option<(&str, u32)>) -> Source {
        Source {
            video_stream: 0,
            width: w,
            height: h,
            fps: 24000.0 / 1001.0,
            bit_depth: 8,
            hdr: false,
            duration: 600.0,
            audio: audio.map(|(c, n)| (c.to_string(), n)),
        }
    }

    #[test]
    fn the_encoder_is_the_first_listed_one_that_works() {
        let listed = listed_encoders(
            " V....D h264_amf             AMD AMF H.264 Encoder (codec h264)\n V....D h264_mf              H264 via MediaFoundation (codec h264)\n V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n V....D h264_qsv             H264 (Intel Quick Sync Video acceleration) (codec h264)\n A....D aac                  AAC (Advanced Audio Coding)\n ------\n",
        );
        assert_eq!(listed, ["h264_amf", "h264_mf", "h264_nvenc", "h264_qsv"]);
        let windows = [Encoder::Nvenc, Encoder::Qsv, Encoder::Amf, Encoder::MediaFoundation];
        // Every one works: the order decides.
        assert_eq!(choose(&windows, &listed, |_| true), Some(Encoder::Nvenc));
        // A machine without an NVIDIA card: NVENC is listed and fails its frame.
        let mut tried = Vec::new();
        let picked = choose(&windows, &listed, |e| {
            tried.push(e);
            e != Encoder::Nvenc
        });
        assert_eq!(picked, Some(Encoder::Qsv));
        assert_eq!(tried, [Encoder::Nvenc, Encoder::Qsv]);
        // Only Media Foundation works.
        assert_eq!(choose(&windows, &listed, |e| e == Encoder::MediaFoundation), Some(Encoder::MediaFoundation));
        // A build that does not list it is not asked.
        let no_qsv: Vec<String> = listed.iter().filter(|l| *l != "h264_qsv").cloned().collect();
        assert_eq!(choose(&windows, &no_qsv, |e| e == Encoder::Qsv), None);
        // Nothing works: no encoder, and the rung says so.
        assert_eq!(choose(&windows, &listed, |_| false), None);
        assert_eq!(choose(&[Encoder::VideoToolbox], &listed, |_| true), None);
    }

    #[test]
    fn a_trial_that_hangs_is_ended() {
        // A child that would run for a minute is killed and reaped at the limit.
        let mut child = if cfg!(windows) {
            std::process::Command::new("ping").args(["-n", "60", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap()
        } else {
            std::process::Command::new("sleep").arg("60").spawn().unwrap()
        };
        let at = Instant::now();
        assert_eq!(wait_bounded(&mut child, Duration::from_millis(300)), None);
        assert!(at.elapsed() < Duration::from_secs(5));
        assert!(child.try_wait().unwrap().is_some(), "reaped");
    }

    #[test]
    fn only_a_picture_up_to_1080p_in_sdr_with_a_length_is_converted() {
        assert_eq!(refusal(&source(704, 400, None)), None);
        assert_eq!(refusal(&source(1920, 1080, None)), None);
        // Portrait is the same picture turned.
        assert_eq!(refusal(&source(1080, 1920, None)), None);
        assert_eq!(refusal(&source(2560, 1440, None)), Some("too_large"));
        assert_eq!(refusal(&source(1920, 1200, None)), Some("too_large"));
        assert_eq!(refusal(&Source { hdr: true, ..source(1920, 1080, None) }), Some("hdr"));
        assert_eq!(refusal(&Source { bit_depth: 10, ..source(1280, 720, None) }), Some("hdr"));
        // A length nobody could read is not a film of four seconds.
        assert_eq!(refusal(&Source { duration: 0.0, ..source(704, 400, None) }), Some("no_duration"));
    }

    #[test]
    fn audio_is_copied_only_where_it_starts_with_the_picture() {
        let a = |c: &str, n: u32| Some((c.to_string(), n));
        let enc = |codec: &'static str, channels: u32, kbps: u32, fold_51: bool| Audio::Encode { codec, channels, kbps, fold_51 };
        // Cast's HLS: stereo AAC, always encoded, so two runs' segments are one stream.
        assert_eq!(audio_plan(Target::Hls, a("aac", 2).as_ref()), enc("aac", 2, 192, false));
        assert_eq!(audio_plan(Target::Hls, a("aac", 6).as_ref()), enc("aac", 2, 192, true));
        assert_eq!(audio_plan(Target::Hls, a("ac3", 6).as_ref()), enc("aac", 2, 192, true));
        assert_eq!(audio_plan(Target::Hls, a("dts", 8).as_ref()), enc("aac", 2, 192, false));
        // The television's own player: AC-3 in a TS is what it was made for.
        assert_eq!(audio_plan(Target::Ts, a("ac3", 6).as_ref()), Audio::Copy);
        assert_eq!(audio_plan(Target::Ts, a("mp3", 2).as_ref()), Audio::Copy);
        assert_eq!(audio_plan(Target::Ts, a("dts", 8).as_ref()), enc("aac", 6, 384, false));
        assert_eq!(audio_plan(Target::Ts, a("pcm_s16le", 2).as_ref()), enc("aac", 2, 192, false));
        assert_eq!(audio_plan(Target::Ts, None), Audio::None);
        // From anywhere but the start a copy would begin before the picture: it is encoded, as
        // AC-3 where the source is AC-3 or E-AC-3.
        assert_eq!(audio_from(&Audio::Copy, a("ac3", 6).as_ref(), 0.0), Audio::Copy);
        assert_eq!(audio_from(&Audio::Copy, a("ac3", 6).as_ref(), 5.0), enc("ac3", 6, 448, false));
        assert_eq!(audio_from(&Audio::Copy, a("eac3", 8).as_ref(), 5.0), enc("ac3", 6, 448, false));
        assert_eq!(audio_from(&Audio::Copy, a("mp3", 2).as_ref(), 5.0), enc("aac", 2, 192, false));
        assert_eq!(audio_from(&enc("aac", 2, 192, true), a("ac3", 6).as_ref(), 5.0), enc("aac", 2, 192, true));
        assert_eq!(audio_from(&Audio::None, None, 5.0), Audio::None);
    }

    #[test]
    fn bitrate_and_level_follow_the_picture() {
        assert_eq!(video_bitrate(704, 400), 2500);
        assert_eq!(video_bitrate(1280, 720), 5000);
        assert_eq!(video_bitrate(1920, 1080), 8000);
        assert_eq!(video_level(1920, 1080, 23.976), "4.1");
        assert_eq!(video_level(1920, 1080, 30.0), "4.1");
        assert_eq!(video_level(1920, 1080, 50.0), "4.2");
        assert_eq!(video_level(1280, 720, 60.0), "4.1");
    }

    #[test]
    fn the_hls_run_starts_at_its_segment_and_keeps_the_film_s_clock() {
        let plan = Plan::new(Target::Hls, Encoder::VideoToolbox, &Source { video_stream: 2, ..source(704, 400, Some(("ac3", 6))) }, 1);
        let a = args("/m/x.avi", &plan, 60.0, 15, None, "/c/.hls/conv-1");
        let s = a.join(" ");
        assert!(s.starts_with("-y -hide_banner -loglevel error -nostats -nostdin -progress pipe:1 -ss 60.000 -i /m/x.avi"), "{s}");
        // The picture measured is the picture mapped: by its index in the file, not "the first".
        assert!(s.contains("-map 0:2 -map 0:a:1? -sn"), "{s}");
        assert!(!s.contains(" -t "), "{s}");
        assert!(s.contains("format=nv12"), "{s}");
        assert!(s.contains("-c:v h264_videotoolbox -profile:v high -level:v 4.1 -b:v 2500k -maxrate 3750k -bufsize 5000k -allow_sw 0"), "{s}");
        assert!(s.contains("-g 96 -force_key_frames expr:gte(t,n_forced*4)"), "{s}");
        assert!(s.contains("-c:a aac -b:a 192k -af pan=stereo|"), "{s}");
        assert!(s.contains("-f hls -hls_time 4 -hls_list_size 0 -hls_flags temp_file+independent_segments -start_number 15 -output_ts_offset 60.000"), "{s}");
        assert!(s.ends_with("-hls_segment_filename /c/.hls/conv-1/seg%05d.ts /c/.hls/conv-1/ffmpeg.m3u8"), "{s}");
        // From the beginning: no seek and no offset.
        let s = args("/m/x.avi", &plan, 0.0, 0, None, "/c/d").join(" ");
        assert!(!s.contains("-ss") && !s.contains("-output_ts_offset") && s.contains("-start_number 0"), "{s}");
        // Up to a segment an earlier run made: that much film and no more.
        let s = args("/m/x.avi", &plan, 20.0, 5, Some(12.0), "/c/d").join(" ");
        assert!(s.contains("-sn -t 12.000 -vf"), "{s}");
        // A `%` in the cache's path is a percent sign, not a format.
        let s = args("/m/x.avi", &plan, 0.0, 0, None, "/u/100%/c").join(" ");
        assert!(s.ends_with("-hls_segment_filename /u/100%%/c/seg%05d.ts /u/100%/c/ffmpeg.m3u8"), "{s}");
    }

    #[test]
    fn the_dlna_run_is_one_stream_with_its_audio_cut_where_the_picture_is() {
        let plan = Plan::new(Target::Ts, Encoder::Nvenc, &source(1920, 1080, Some(("ac3", 6))), 0);
        let s = args(r"C:\m\x.avi", &plan, 125.0, 0, None, r"C:\c\.hls\conv-2").join(" ");
        assert!(s.contains(r"-ss 125.000 -i C:\m\x.avi"), "{s}");
        assert!(s.contains("-c:v h264_nvenc -preset p4 -profile:v high -level:v 4.1 -rc vbr -b:v 8000k"), "{s}");
        assert!(s.contains("-forced-idr 1"), "{s}");
        assert!(s.contains("-c:a ac3 -b:a 448k -ac 6"), "{s}");
        assert!(s.ends_with(r"-f mpegts C:\c\.hls\conv-2\stream.ts"), "{s}");
        assert!(!s.contains("hls_time"), "{s}");
        // From the film's beginning the sound goes as it is.
        let s = args(r"C:\m\x.avi", &plan, 0.0, 0, None, r"C:\c").join(" ");
        assert!(s.contains("-c:a copy"), "{s}");
        // A silent film maps no audio.
        let silent = Plan::new(Target::Ts, Encoder::Qsv, &source(640, 360, None), 0);
        let s = args("/m/x.avi", &silent, 0.0, 0, None, "/c").join(" ");
        assert!(!s.contains("0:a:") && !s.contains("-c:a"), "{s}");
        assert!(s.contains("-forced_idr 1"), "{s}");
    }

    #[test]
    fn the_playlist_is_the_whole_film_before_it_is_encoded() {
        let p = playlist(10.0);
        assert!(p.contains("#EXT-X-PLAYLIST-TYPE:VOD") && p.ends_with("#EXT-X-ENDLIST\n"), "{p}");
        assert_eq!(p.matches("#EXTINF").count(), 3);
        assert!(p.contains("#EXTINF:4.000000,\nseg00000.ts\n#EXTINF:4.000000,\nseg00001.ts\n#EXTINF:2.000000,\nseg00002.ts\n"), "{p}");
        assert_eq!(segment_count(8.0), 2);
        assert_eq!(segment_count(8.03), 2);
        assert_eq!(segment_count(8.2), 3);
        assert_eq!(segment_count(0.0), 1);
        assert_eq!(segment_index("seg00012.ts"), Some(12));
        for bad in ["seg12.ts", "seg0001x.ts", "index.m3u8", "seg00012.ts.tmp", "xseg00012.ts"] {
            assert_eq!(segment_index(bad), None, "{bad}");
        }
    }

    #[test]
    fn every_encoder_is_told_its_bitrate_its_level_and_idr() {
        for e in [Encoder::VideoToolbox, Encoder::Nvenc, Encoder::Qsv, Encoder::Amf, Encoder::MediaFoundation] {
            let a = e.args(5000, "4.2").join(" ");
            assert!(a.starts_with(&format!("-c:v {}", e.ffmpeg_name())), "{a}");
            assert!(a.contains("-b:v 5000k"), "{a}");
        }
        // Quick Sync's level is the codec context's integer: Intel's 42, not 4.2 read as 4.
        assert!(Encoder::Qsv.args(5000, "4.2").join(" ").contains("-level:v 42 "));
        assert!(Encoder::Qsv.args(5000, "4.1").join(" ").contains("-level:v 41 "));
        // The others have named levels of their own.
        for e in [Encoder::VideoToolbox, Encoder::Nvenc, Encoder::Amf] {
            assert!(e.args(5000, "4.1").join(" ").contains("-level:v 4.1 "), "{e:?}");
        }
        // A forced keyframe is an IDR frame wherever the encoder has the switch.
        assert!(Encoder::Amf.args(5000, "4.1").join(" ").ends_with("-forced_idr 1"));
        assert!(Encoder::Qsv.args(5000, "4.1").join(" ").ends_with("-forced_idr 1"));
        assert!(Encoder::Nvenc.args(5000, "4.1").join(" ").ends_with("-forced-idr 1"));
    }

    #[test]
    fn a_failure_is_logged_without_its_paths() {
        let line = "/Users/someone/Films/My Film.avi: Invalid data found when processing input";
        let known = ["/Users/someone/Films/My Film.avi", "/c/.hls/conv-1"];
        assert_eq!(redact(line, &known), "<path>: Invalid data found when processing input");
        // One it was not told about is still a path by its shape.
        assert_eq!(redact(r"Error opening output C:\Users\x\seg00001.ts: No space", &[]), "Error opening output <path> No space");
        assert_eq!(redact("Error while opening encoder - maybe incorrect parameters", &[]), "Error while opening encoder - maybe incorrect parameters");
    }

    #[test]
    fn the_estimate_is_the_film_at_its_peak_rate() {
        let plan = Plan::new(Target::Hls, Encoder::VideoToolbox, &source(1920, 1080, Some(("ac3", 6))), 0);
        // 8000 kbit/s at its 1.5× peak and 192 kbit/s of sound, for an hour, and a tenth more.
        let hour = plan.estimate(3600.0);
        assert_eq!(hour, ((12_000.0 + 192.0) * 3600.0 * 1000.0 / 8.0 * 1.1) as u64);
        assert_eq!(plan.estimate(-5.0), 0);
    }
}
