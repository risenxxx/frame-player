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
//!   (`#EXT-X-PLAYLIST-TYPE:VOD`, every segment of the film listed), so the receiver sees an
//!   ordinary film with its full length and a seek bar it may use anywhere. A segment that is not
//!   encoded yet is **held** by the LAN server until it is (`wait_segment`), and one that is far
//!   from where the encoder is — a seek ahead, or back past where it started — **restarts the
//!   encoder at that segment**. Keyframes are forced every 4 s from the film's own zero, so a
//!   segment's boundaries do not depend on where the run that made it started, and the
//!   timestamps carry the segment's place in the film (`-output_ts_offset`): two runs make
//!   segments that join.
//! - **DLNA: one progressive MPEG-TS from the playhead**, growing while it is encoded and served
//!   without a length (`serve_growing` in server.rs). The audio is copied when a television takes
//!   it in a TS (AAC, AC-3, E-AC-3, MP3, MP2) and AAC otherwise. Such a stream cannot be seeked by
//!   bytes, so it is announced as not seekable, and a seek from the player starts a new one at
//!   the target.
//!
//! The encoder is chosen at run time, once per run of the player: on a Mac VideoToolbox; on
//! Windows NVENC, Quick Sync, AMF and Media Foundation, in that order, each tried with one frame
//! before it is believed (a listed encoder whose hardware is absent fails at its first frame).
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{ffmpeg_command, run_ffmpeg_job, CastService};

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

    /// The encoder's own options for a picture of this bitrate and level. Every one is told to
    /// make the forced keyframes IDR frames where it has a switch for it, because a segment must
    /// start with one.
    fn args(self, bitrate: u32, level: &str) -> Vec<String> {
        let rate = format!("{bitrate}k");
        let max = format!("{}k", bitrate * 3 / 2);
        let buf = format!("{}k", bitrate * 2);
        let mut a: Vec<String> = vec!["-c:v".into(), self.ffmpeg_name().into()];
        let push = |a: &mut Vec<String>, list: &[&str]| a.extend(list.iter().map(|s| s.to_string()));
        match self {
            Encoder::VideoToolbox => {
                push(&mut a, &["-profile:v", "high", "-level:v", level, "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf]);
                // Hardware only: a software fallback inside VideoToolbox would be slower than the
                // film, which is the one thing this rung must not be.
                push(&mut a, &["-allow_sw", "0"]);
            }
            Encoder::Nvenc => push(
                &mut a,
                &["-preset", "p4", "-profile:v", "high", "-level:v", level, "-rc", "vbr", "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf, "-forced-idr", "1"],
            ),
            Encoder::Qsv => push(
                &mut a,
                &["-preset", "medium", "-profile:v", "high", "-level:v", level, "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf, "-forced_idr", "1"],
            ),
            Encoder::Amf => push(
                &mut a,
                &["-quality", "balanced", "-profile:v", "high", "-level:v", level, "-rc", "vbr_peak", "-b:v", &rate, "-maxrate", &max, "-bufsize", &buf],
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
/// is the one-frame trial.
pub(crate) fn choose(candidates: &[Encoder], listed: &[String], mut works: impl FnMut(Encoder) -> bool) -> Option<Encoder> {
    candidates
        .iter()
        .copied()
        .filter(|e| listed.iter().any(|l| l == e.ffmpeg_name()))
        .find(|e| works(*e))
}

/// One frame through the encoder, to nowhere. A listed encoder whose hardware is not there (NVENC
/// without an NVIDIA card) fails here, in a fraction of a second, instead of in front of a viewer.
fn trial(ffmpeg: &Path, encoder: Encoder) -> bool {
    let mut cmd = ffmpeg_command(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=25:d=0.4"])
        .args(["-frames:v", "2", "-pix_fmt", "nv12"])
        .args(encoder.args(1000, "4.1"))
        .args(["-f", "null", "-"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.status().is_ok_and(|s| s.success())
}

/// The encoder this run of the player converts with, found once: `None` when there is none, and
/// then the rung is refused with that reason.
pub(crate) fn encoder(ffmpeg: &Path) -> Option<Encoder> {
    static FOUND: OnceLock<Option<Encoder>> = OnceLock::new();
    *FOUND.get_or_init(|| {
        let listed = ffmpeg_command(ffmpeg)
            .args(["-hide_banner", "-encoders"])
            .stdin(std::process::Stdio::null())
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        choose(candidates(), &listed_encoders(&listed), |e| trial(ffmpeg, e))
    })
}

// ---- The source, and what is done to it.

/// What the conversion needs to know of the file, read by FFmpeg itself.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Source {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bit_depth: u32,
    pub hdr: bool,
    pub duration: f64,
    /// The chosen audio track: its codec's name and its channels.
    pub audio: Option<(String, u32)>,
}

/// Read the file's video stream and its `audio_index`-th audio stream.
pub(crate) fn probe(path: &Path, audio_index: usize) -> Result<Source, String> {
    use ffmpeg_the_third as ffmpeg;
    let ictx = ffmpeg::format::input(path).map_err(|e| format!("open: {e}"))?;
    let video = ictx.streams().best(ffmpeg::media::Type::Video).ok_or("no video stream")?;
    let rate = video.avg_frame_rate();
    let fps = if rate.denominator() > 0 { rate.numerator() as f64 / rate.denominator() as f64 } else { 0.0 };
    let mut source = Source {
        fps,
        duration: if ictx.duration() > 0 { ictx.duration() as f64 / ffmpeg::ffi::AV_TIME_BASE as f64 } else { 0.0 },
        ..Default::default()
    };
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
    /// Re-encoded with FFmpeg's own AAC encoder (LGPL): channels, kbit/s, and whether a 5.1 source
    /// is folded to stereo by the downmix the HLS rendition uses.
    Aac { channels: u32, kbps: u32, fold_51: bool },
}

/// Codecs a television takes inside an MPEG-TS, so the DLNA stream carries them as they are.
const TS_AUDIO_COPY: &[&str] = &["aac", "ac3", "eac3", "mp3", "mp2"];

pub(crate) fn audio_plan(target: Target, audio: Option<&(String, u32)>) -> Audio {
    let Some((codec, channels)) = audio else { return Audio::None };
    let channels = if *channels == 0 { 2 } else { *channels };
    match target {
        // Measured on the receiver: HLS plays H.264 with stereo AAC; AC-3 and E-AC-3 are refused
        // and 5.1 AAC in TS starts and then kills the receiver's app (docs/casting.md).
        Target::Hls if codec == "aac" && channels <= 2 => Audio::Copy,
        Target::Hls => Audio::Aac { channels: 2, kbps: 192, fold_51: channels == 6 },
        Target::Ts if TS_AUDIO_COPY.contains(&codec.as_str()) => Audio::Copy,
        Target::Ts => {
            let ch = channels.min(6);
            Audio::Aac { channels: ch, kbps: if ch > 2 { 384 } else { 192 }, fold_51: false }
        }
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
    pub audio_index: usize,
    pub audio: Audio,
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
            audio_index,
            audio: audio_plan(target, source.audio.as_ref()),
            bitrate: video_bitrate(source.width, source.height),
            level: video_level(source.width, source.height, fps),
            gop: (fps * SEGMENT).round().max(1.0) as u32,
        }
    }
}

/// The ffmpeg arguments for one run from `segment`. Pure, so a test pins it.
pub(crate) fn args(src: &str, plan: &Plan, start: f64, segment: usize, dir: &str) -> Vec<String> {
    let mut a: Vec<String> = ["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-progress", "pipe:1"]
        .map(String::from)
        .to_vec();
    if start > 0.0 {
        a.extend(["-ss".into(), format!("{start:.3}")]);
    }
    a.extend(["-i".into(), src.into(), "-map".into(), "0:v:0".into()]);
    if plan.audio != Audio::None {
        a.extend(["-map".into(), format!("0:a:{}?", plan.audio_index)]);
    }
    a.push("-sn".into());
    // An interlaced picture is deinterlaced (`deint=interlaced` leaves a progressive one alone);
    // H.264 4:2:0 wants even sides; and 8-bit 4:2:0 is what the hardware encoders take.
    a.extend(["-vf".into(), "bwdif=mode=send_frame:deint=interlaced,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=nv12".into()]);
    a.extend(plan.encoder.args(plan.bitrate, plan.level));
    a.extend(["-g".into(), plan.gop.to_string(), "-force_key_frames".into(), format!("expr:gte(t,n_forced*{SEGMENT})")]);
    match &plan.audio {
        Audio::None => {}
        Audio::Copy => a.extend(["-c:a".into(), "copy".into()]),
        Audio::Aac { channels, kbps, fold_51 } => {
            a.extend(["-c:a".into(), "aac".into(), "-b:a".into(), format!("{kbps}k")]);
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
            a.extend(["-hls_segment_filename".into(), format!("{dir}{sep}seg%05d.ts")]);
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

// ---- A conversion while it runs.

#[derive(Default)]
struct Run {
    /// Bumped by every start: a run that ends reports only if it is still the current one.
    generation: u64,
    /// The segment the current run began at, and the next one it has not made yet.
    first: usize,
    cursor: usize,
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
    /// `copy`, `aac` or `none`.
    pub audio: &'static str,
}

pub struct Conversion {
    service: Weak<CastService>,
    ffmpeg: PathBuf,
    src: PathBuf,
    pub(crate) dir: PathBuf,
    plan: Plan,
    segments: usize,
    run: Mutex<Run>,
    pub(crate) info: ConvertInfo,
}

impl Conversion {
    fn lock(&self) -> std::sync::MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Start (or restart) the encoder at `segment`; for the DLNA stream, at the start position.
    fn start_run(self: &Arc<Self>, segment: usize) {
        let Some(service) = self.service.upgrade() else { return };
        let (generation, start) = {
            let mut run = self.lock();
            if run.stopped {
                return;
            }
            run.generation += 1;
            run.first = segment;
            run.cursor = segment;
            run.outcome = None;
            let start = match self.plan.target {
                Target::Hls => segment as f64 * SEGMENT,
                Target::Ts => self.info.start,
            };
            (run.generation, start)
        };
        let mut cmd = ffmpeg_command(&self.ffmpeg);
        cmd.args(args(&self.src.to_string_lossy(), &self.plan, start, segment, &self.dir.to_string_lossy()));
        let me = self.clone();
        std::thread::spawn(move || {
            // No duration: the fraction would be of a run, not of the film; the speed is reported.
            let outcome = run_ffmpeg_job(&service, cmd, 0.0);
            let mut run = me.lock();
            if run.generation == generation {
                if let Err(e) = &outcome {
                    // Canceled from outside (the session ended, another prepare began) or failed:
                    // either way this conversion is over, and a request must not bring it back.
                    eprintln!("[cast] conversion ended: {e}");
                    run.stopped = true;
                }
                run.outcome = Some(outcome);
            }
        });
    }

    pub(crate) fn stopped(&self) -> bool {
        self.lock().stopped
    }

    /// The current run has ended (finished or failed).
    pub(crate) fn ended(&self) -> bool {
        let run = self.lock();
        run.stopped || run.outcome.is_some()
    }

    /// Ends the conversion: no run starts again, the running one is killed, its files go.
    pub(crate) fn stop(&self) {
        let running = {
            let mut run = self.lock();
            let running = !run.stopped && run.outcome.is_none();
            run.stopped = true;
            running
        };
        if running {
            if let Some(service) = self.service.upgrade() {
                super::prepare_cancel(&service);
            }
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }

    /// Hold a request for segment `index` until it exists, moving the encoder to it when it is not
    /// coming soon. `false`: it will not exist (the conversion is over, or out of the film).
    pub(crate) async fn wait_segment(self: &Arc<Self>, index: usize) -> bool {
        if index >= self.segments {
            return false;
        }
        let file = self.dir.join(segment_name(index));
        let until = Instant::now() + HOLD;
        let mut moved = false;
        loop {
            if file.is_file() {
                return true;
            }
            let restart = {
                let mut run = self.lock();
                if run.stopped {
                    return false;
                }
                while run.cursor < self.segments && self.dir.join(segment_name(run.cursor)).is_file() {
                    run.cursor += 1;
                }
                let behind = index < run.first;
                let far = index > run.cursor + AHEAD;
                // A run that ended without it began after it, or was cut short.
                let passed = run.outcome.is_some();
                !moved && (behind || far || passed)
            };
            if restart {
                moved = true;
                self.start_run(index);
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

/// Start a conversion and answer once the television can be given it: the first segment at the
/// start position exists (Cast), or the stream has its lead (DLNA). A second conversion ends the
/// first, as a second prepare does.
pub async fn start(service: &Arc<CastService>, a: ConvertArgs) -> Result<ConvertInfo, String> {
    let src = PathBuf::from(&a.path);
    if !src.is_file() {
        return Err("no such file".into());
    }
    let ffmpeg = super::ffmpeg_bin().ok_or("no ffmpeg binary")?;
    let audio_index = a.audio_index.max(0) as usize;
    let probed = {
        let src = src.clone();
        crate::net_runtime::spawn_blocking(move || probe(&src, audio_index)).await.map_err(|e| e.to_string())??
    };
    if let Some(why) = refusal(&probed) {
        return Err(why.into());
    }
    let encoder = {
        let ffmpeg = ffmpeg.clone();
        crate::net_runtime::spawn_blocking(move || encoder(&ffmpeg)).await.map_err(|e| e.to_string())?
    }
    .ok_or("no_encoder")?;
    let plan = Plan::new(a.target, encoder, &probed, audio_index);
    let duration = probed.duration.max(SEGMENT);

    // One conversion's files at a time, under the rendition's transient dot-dir: whatever is there
    // and not being served now is a leftover.
    let base = service.cache_dir().join(super::HLS_DIR);
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let serving = super::served_path(service);
    if let Ok(entries) = std::fs::read_dir(&base) {
        for entry in entries.flatten() {
            let path = entry.path();
            let in_use = serving.as_ref().is_some_and(|s| s == &path || s.parent() == Some(path.as_path()));
            if !in_use && entry.file_name().to_string_lossy().starts_with("conv-") {
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }
    if let Some(old) = service.convert.lock().unwrap_or_else(|p| p.into_inner()).take() {
        old.stop();
    }
    let dir = base.join(format!("conv-{:016x}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let segments = segment_count(duration);
    let position = a.position.clamp(0.0, duration);
    let first = ((position / SEGMENT).floor() as usize).min(segments - 1);
    let (path, start) = match a.target {
        Target::Hls => {
            std::fs::write(dir.join(PLAYLIST), playlist(duration)).map_err(|e| e.to_string())?;
            (dir.join(PLAYLIST), first as f64 * SEGMENT)
        }
        // The stream begins at the playhead's second: the television counts from there.
        Target::Ts => (dir.join(STREAM), position.floor()),
    };
    let conversion = Arc::new(Conversion {
        service: Arc::downgrade(service),
        ffmpeg,
        src,
        dir: dir.clone(),
        info: ConvertInfo {
            path: path.to_string_lossy().into_owned(),
            encoder: encoder.ffmpeg_name(),
            target: a.target,
            start,
            duration,
            width: probed.width,
            height: probed.height,
            bitrate: plan.bitrate,
            audio: match plan.audio {
                Audio::None => "none",
                Audio::Copy => "copy",
                Audio::Aac { .. } => "aac",
            },
        },
        plan,
        segments,
        run: Mutex::new(Run::default()),
    });
    *service.convert.lock().unwrap_or_else(|p| p.into_inner()) = Some(conversion.clone());
    *service.speed.lock().unwrap_or_else(|p| p.into_inner()) = 0.0;
    conversion.start_run(first);

    // The first of it, or the reason there is none.
    let ready = match a.target {
        Target::Hls => conversion.wait_segment(first).await,
        Target::Ts => {
            let until = Instant::now() + HOLD;
            loop {
                if conversion.stream_len() >= TS_LEAD_BYTES || (conversion.ended() && conversion.stream_len() > 0) {
                    break !conversion.stopped() || conversion.stream_len() > 0;
                }
                if conversion.stopped() || Instant::now() > until {
                    break false;
                }
                tokio::time::sleep(Duration::from_millis(80)).await;
            }
        }
    };
    if !ready {
        let why = match conversion.lock().outcome.clone() {
            Some(Err(e)) => e,
            _ => "the encoder made nothing".into(),
        };
        let current = service.convert.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|c| Arc::ptr_eq(c, &conversion));
        if current {
            service.convert.lock().unwrap_or_else(|p| p.into_inner()).take();
        }
        conversion.stop();
        return Err(why);
    }
    Ok(conversion.info.clone())
}

/// The running conversion and its speed (× real time), for the casting screen and the report.
#[derive(Serialize)]
pub struct ConvertStatus {
    pub info: Option<ConvertInfo>,
    pub speed: f64,
    pub running: bool,
}

pub fn status(service: &Arc<CastService>) -> ConvertStatus {
    let current = service.convert.lock().unwrap_or_else(|p| p.into_inner()).clone();
    ConvertStatus {
        running: current.as_ref().is_some_and(|c| !c.ended()),
        info: current.map(|c| c.info.clone()),
        speed: *service.speed.lock().unwrap_or_else(|p| p.into_inner()),
    }
}

/// The encoder this machine converts with, for the page to say before it offers the rung.
pub fn available_encoder() -> Option<&'static str> {
    let ffmpeg = super::ffmpeg_bin()?;
    encoder(&ffmpeg).map(Encoder::ffmpeg_name)
}

/// The running conversion, if there is one.
pub(crate) fn current(service: &Arc<CastService>) -> Option<Arc<Conversion>> {
    service.convert.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// Ends the running conversion, if there is one: the session that used it is over.
pub fn stop(service: &Arc<CastService>) {
    if let Some(conversion) = service.convert.lock().unwrap_or_else(|p| p.into_inner()).take() {
        conversion.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(w: u32, h: u32, audio: Option<(&str, u32)>) -> Source {
        Source { width: w, height: h, fps: 24000.0 / 1001.0, bit_depth: 8, hdr: false, duration: 600.0, audio: audio.map(|(c, n)| (c.to_string(), n)) }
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
    fn only_a_picture_up_to_1080p_in_sdr_is_converted() {
        assert_eq!(refusal(&source(704, 400, None)), None);
        assert_eq!(refusal(&source(1920, 1080, None)), None);
        // Portrait is the same picture turned.
        assert_eq!(refusal(&source(1080, 1920, None)), None);
        assert_eq!(refusal(&source(2560, 1440, None)), Some("too_large"));
        assert_eq!(refusal(&source(1920, 1200, None)), Some("too_large"));
        assert_eq!(refusal(&Source { hdr: true, ..source(1920, 1080, None) }), Some("hdr"));
        assert_eq!(refusal(&Source { bit_depth: 10, ..source(1280, 720, None) }), Some("hdr"));
    }

    #[test]
    fn audio_is_copied_where_the_transport_takes_it() {
        let a = |c: &str, n: u32| Some((c.to_string(), n));
        // Cast's HLS: stereo AAC only.
        assert_eq!(audio_plan(Target::Hls, a("aac", 2).as_ref()), Audio::Copy);
        assert_eq!(audio_plan(Target::Hls, a("aac", 6).as_ref()), Audio::Aac { channels: 2, kbps: 192, fold_51: true });
        assert_eq!(audio_plan(Target::Hls, a("ac3", 6).as_ref()), Audio::Aac { channels: 2, kbps: 192, fold_51: true });
        assert_eq!(audio_plan(Target::Hls, a("mp3", 2).as_ref()), Audio::Aac { channels: 2, kbps: 192, fold_51: false });
        assert_eq!(audio_plan(Target::Hls, a("dts", 8).as_ref()), Audio::Aac { channels: 2, kbps: 192, fold_51: false });
        // The television's own player: AC-3 in a TS is what it was made for.
        assert_eq!(audio_plan(Target::Ts, a("ac3", 6).as_ref()), Audio::Copy);
        assert_eq!(audio_plan(Target::Ts, a("mp3", 2).as_ref()), Audio::Copy);
        assert_eq!(audio_plan(Target::Ts, a("dts", 8).as_ref()), Audio::Aac { channels: 6, kbps: 384, fold_51: false });
        assert_eq!(audio_plan(Target::Ts, a("pcm_s16le", 2).as_ref()), Audio::Aac { channels: 2, kbps: 192, fold_51: false });
        assert_eq!(audio_plan(Target::Ts, None), Audio::None);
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
        let plan = Plan::new(Target::Hls, Encoder::VideoToolbox, &source(704, 400, Some(("ac3", 6))), 1);
        let a = args("/m/x.avi", &plan, 60.0, 15, "/c/.hls/conv-1");
        let s = a.join(" ");
        assert!(s.starts_with("-y -hide_banner -loglevel error -nostats -nostdin -progress pipe:1 -ss 60.000 -i /m/x.avi"), "{s}");
        assert!(s.contains("-map 0:v:0 -map 0:a:1? -sn"), "{s}");
        assert!(s.contains("format=nv12"), "{s}");
        assert!(s.contains("-c:v h264_videotoolbox -profile:v high -level:v 4.1 -b:v 2500k -maxrate 3750k -bufsize 5000k -allow_sw 0"), "{s}");
        assert!(s.contains("-g 96 -force_key_frames expr:gte(t,n_forced*4)"), "{s}");
        assert!(s.contains("-c:a aac -b:a 192k -af pan=stereo|"), "{s}");
        assert!(s.contains("-f hls -hls_time 4 -hls_list_size 0 -hls_flags temp_file+independent_segments -start_number 15 -output_ts_offset 60.000"), "{s}");
        assert!(s.ends_with("-hls_segment_filename /c/.hls/conv-1/seg%05d.ts /c/.hls/conv-1/ffmpeg.m3u8"), "{s}");
        // From the beginning: no seek and no offset.
        let s = args("/m/x.avi", &plan, 0.0, 0, "/c/d").join(" ");
        assert!(!s.contains("-ss") && !s.contains("-output_ts_offset") && s.contains("-start_number 0"), "{s}");
    }

    #[test]
    fn the_dlna_run_is_one_stream_with_its_audio_as_it_is() {
        let plan = Plan::new(Target::Ts, Encoder::Nvenc, &source(1920, 1080, Some(("ac3", 6))), 0);
        let s = args(r"C:\m\x.avi", &plan, 125.0, 0, r"C:\c\.hls\conv-2").join(" ");
        assert!(s.contains(r"-ss 125.000 -i C:\m\x.avi"), "{s}");
        assert!(s.contains("-c:v h264_nvenc -preset p4 -profile:v high -level:v 4.1 -rc vbr -b:v 8000k"), "{s}");
        assert!(s.contains("-forced-idr 1"), "{s}");
        assert!(s.contains("-c:a copy"), "{s}");
        assert!(s.ends_with(r"-f mpegts C:\c\.hls\conv-2\stream.ts"), "{s}");
        assert!(!s.contains("hls_time"), "{s}");
        // A silent film maps no audio.
        let silent = Plan::new(Target::Ts, Encoder::Qsv, &source(640, 360, None), 0);
        let s = args("/m/x.avi", &silent, 0.0, 0, "/c").join(" ");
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
    fn every_encoder_is_told_its_bitrate() {
        for e in [Encoder::VideoToolbox, Encoder::Nvenc, Encoder::Qsv, Encoder::Amf, Encoder::MediaFoundation] {
            let a = e.args(5000, "4.1").join(" ");
            assert!(a.starts_with(&format!("-c:v {}", e.ffmpeg_name())), "{a}");
            assert!(a.contains("-b:v 5000k"), "{a}");
        }
    }
}
