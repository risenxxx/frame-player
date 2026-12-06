//! The exact frame's "Auto" (ROADMAP-v2 V2-12, "Keep the decoder verdict"): whether the preview core's
//! frame under a resting cursor is worth having on this machine for this kind of file, and with which
//! decoder. The keepers (macos/preview_host.rs, windows/preview_host.rs) measure; this module holds what
//! both share and what can be tested without a core: the kind of a file, the rule, and the file the
//! verdicts are kept in.
//!
//! What is measured, on the first rests over a kind of file:
//! - **the time to the exact frame**, with each decoder: the core's own decoder timing (three seeks on
//!   each), and the hovers answered meanwhile;
//! - **playback's dropped frames** over the same stretch (from the first rest until a second after the
//!   last answered hover), against playback's own rate of drops while nobody hovers.
//!
//! Within the limits the exact frame stays on for that kind, with the faster decoder; outside them it is
//! off and the popup keeps the storyboard's frame. The verdict goes to a file keyed by the GPU and its
//! driver (Windows) or the system's version (macOS), so a kind is measured once per machine and driver.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};

/// The limits, **provisional until a weak machine is measured** (integrated graphics, 8 GB: the
/// roadmap's "Measurements still owed"). Both machines measured so far are the top of their lines, and
/// their slowest kind answered in a median of 541 ms in hardware and 204 in software (4K60 VP9 on
/// Apple silicon): so the line is drawn where a resting cursor waits visibly longer than a storyboard
/// cell plus its fade, not from a weak machine's numbers.
///
/// The median time to the exact frame above which the exact frame is off, unless the viewer set
/// another (Settings, 0.1 to 1 s): 200 ms by the owner's eye, where the frame replacing the
/// storyboard's stops reading as one motion.
pub const DEFAULT_LIMIT_MS: f64 = 200.0;
pub const LIMIT_MS: (f64, f64) = (100.0, 1000.0);

/// The viewer's limit as the page sent it, held to the setting's range.
pub fn limit_ms(asked: f64) -> f64 {
    if asked.is_finite() { asked.clamp(LIMIT_MS.0, LIMIT_MS.1) } else { DEFAULT_LIMIT_MS }
}
/// Dropped frames over a hover window beyond what playback drops anyway, at and above which they are
/// the hovers' ([`judge_drops`]).
pub const DROPS_MIN: u64 = 3;
/// Playback's rate of drops is known once it has played this long with nobody at the seekbar.
pub const BASELINE_MIN_S: f64 = 5.0;
/// Without the core's decoder timing (it decodes in software from the start), this many answered
/// hovers give the time.
pub const MIN_SAMPLES: usize = 3;

/// The keeper's answer to a rest over a kind whose verdict is "off", in Auto: the page then keeps the
/// storyboard's frame and asks no more for this file. The page knows it by this text (thumbs.svelte.ts).
pub const AUTO_OFF: &str = "auto: the exact frame is off for this kind of file";

/// The start of a keeper's error that is the hover's alone (a newer hover took its place, the core was
/// closed or is being opened, its picture could not go up): the page asks the core again at the next rest
/// instead of leaving the file to the frame service. The page knows it by this text (`exact-mode.ts`).
pub const TRANSIENT: &str = "this hover: ";

/// The kind a verdict is kept for: the codec, the size class of the coded picture, its bit depth,
/// whether it is a high frame rate (4K60 VP9 and 4K30 VP9 differed by more than two times on the same
/// machine), and whether its keyframes are sparse (`gap`, [`keyframe_gap`]: an exact seek decodes from
/// the keyframe before it, so the same codec and size answered in 77 to 262 ms with keyframes 10 s
/// apart against 38 with 2 s). `None` when playback does not know the file's video yet.
pub fn kind(codec: &str, w: i64, h: i64, pixfmt: &str, fps: f64, gap: Option<f64>) -> Option<String> {
    if codec.is_empty() || w <= 0 || h <= 0 {
        return None;
    }
    let rate = if fps >= 48.0 { " hfr" } else { "" };
    let sparse = if gap.is_some_and(|g| g > SPARSE_GAP_S) { " sparse" } else { "" };
    Some(format!("{codec} {} {}-bit{rate}{sparse}", size_class(w, h), depth(pixfmt)))
}

/// Keyframes further apart than this, s, make a file's kind "sparse". Films are cut at 1 to 4 s (a
/// disc's limit is about 1 s, a streaming encode's 2 to 4); camera files and screen recordings go to
/// 5 s and far beyond.
pub const SPARSE_GAP_S: f64 = 4.0;

/// How far apart a file's keyframes are, s: the distance nine in ten are within, from their times in
/// the container's index (any order). The ninth decile and not the mean: one scene of fast cuts does
/// not make a long-GOP file dense, and a rest lands in a long stretch as often as it is long. `None`
/// below three keyframes: a one-minute clip with a keyframe every 20 s has three, and is the case.
pub fn keyframe_gap(times: &mut [f64]) -> Option<f64> {
    if times.len() < 3 {
        return None;
    }
    times.sort_by(f64::total_cmp);
    let mut gaps: Vec<f64> = times.windows(2).map(|w| w[1] - w[0]).filter(|g| *g > 0.0).collect();
    gaps.sort_by(f64::total_cmp);
    gaps.get(gaps.len().checked_sub(1)? * 9 / 10).copied()
}

/// The picture's size by its pixels against the usual frames, with some room for cropped and odd sizes:
/// a 3840x1600 scope film is a 2160p one to the decoder.
fn size_class(w: i64, h: i64) -> &'static str {
    let px = w.max(1) * h.max(1);
    const CLASSES: [(i64, &str); 5] = [(1280 * 720, "720p"), (1920 * 1080, "1080p"), (2560 * 1440, "1440p"), (3840 * 2160, "2160p"), (i64::MAX, "4320p")];
    // A class is a size and anything up to a fifth above it: 1920x1088 (a coded 1080p) stays 1080p.
    CLASSES.iter().find(|(limit, _)| px * 5 <= limit.saturating_mul(6)).map_or("4320p", |(_, name)| name)
}

/// The bit depth a pixel format names: `yuv420p10`, `p010`, `gbrp12le` → 10, 10, 12; anything else 8.
/// mpv's hardware formats name their surface's format in `hw-pixelformat` (`p010` for VideoToolbox's
/// and D3D11VA's 10-bit), which the keepers read first. `nv12`'s digits are not a depth: only digits
/// after a `p` are.
fn depth(pixfmt: &str) -> u32 {
    let f = pixfmt.trim_end_matches("le").trim_end_matches("be");
    let digits = f.len() - f.trim_end_matches(|c: char| c.is_ascii_digit()).len();
    if digits == 0 || !f[..f.len() - digits].ends_with('p') {
        return 8;
    }
    match f[f.len() - digits..].parse::<u32>() {
        // `p010`/`p016`: a 16-bit container, the depth its middle digits.
        Ok(16) => 12,
        Ok(n) if (9..=16).contains(&n) => n,
        _ => 8,
    }
}

/// What is kept for a kind of file.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Entry {
    /// The decoder the timing kept: hardware, or software.
    pub hardware: bool,
    /// The median time to the exact frame with that decoder, in ms.
    pub median_ms: f64,
    /// Playback dropped frames because of the hovers ([`judge_drops`]): the exact frame is off.
    pub drops_tripped: bool,
    /// Whether playback's drops were judged: a window over a paused picture, or before playback's own
    /// rate was known, leaves them to the next rest on the kind while playing.
    pub drops_checked: bool,
}

impl Entry {
    /// The verdict under the viewer's limit: the exact frame on, or the storyboard's frame only. The
    /// time is kept rather than the answer, so moving the limit needs no new measurement.
    pub fn exact(&self, limit_ms: f64) -> bool {
        !self.drops_tripped && self.median_ms <= limit_ms
    }
}

/// Playback's frame counters at a moment: dropped (`frame-drop-count` and `decoder-frame-drop-count`)
/// and delayed (`vo-delayed-frame-count`).
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Counters {
    pub drops: u64,
    pub delayed: u64,
}

/// Playback's drops while nobody hovers, on the file being played.
#[derive(Clone, Copy, Default, Debug)]
pub struct Baseline {
    pub drops: u64,
    pub secs: f64,
}

impl Baseline {
    /// A stretch of playing with nobody at the seekbar. A counter that went back is another file's.
    pub fn add(&mut self, before: Counters, now: Counters, secs: f64) {
        if now.drops >= before.drops && secs > 0.0 {
            self.drops += now.drops - before.drops;
            self.secs += secs;
        }
    }
}

/// A hover window: from the first rest to a second after the last answered hover.
#[derive(Clone, Copy, Debug)]
pub struct Window {
    pub drops: u64,
    pub secs: f64,
    /// Playback played through all of it (not paused, not seeking, not waiting for data).
    pub playing: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Drops {
    Clear,
    Tripped,
    /// Nothing to judge: playback did not play through the window, or dropped frames before its own
    /// rate was known.
    Unjudged,
}

/// **The attribution rule.** Playback's drops in a hover window are the hovers' only beyond what
/// playback drops anyway: its rate with nobody at the seekbar ([`Baseline`], at least
/// [`BASELINE_MIN_S`] of playing on the same file) times the window's length is expected, and the
/// window trips only when it drops at least [`DROPS_MIN`] frames more than that **and** at least twice
/// that. So a file that drops frames with no hover (a decoder at its limit, a display at an odd rate)
/// does not turn the exact frame off, while one that plays clean and drops a few frames exactly while
/// the core decodes does. Without a baseline, fewer than [`DROPS_MIN`] drops are clear (even if all
/// were the hovers', they are under the limit), and more are left unjudged rather than blamed.
pub fn judge_drops(w: &Window, base: &Baseline) -> Drops {
    if !w.playing {
        return Drops::Unjudged;
    }
    if base.secs < BASELINE_MIN_S {
        return if w.drops < DROPS_MIN { Drops::Clear } else { Drops::Unjudged };
    }
    let expected = base.drops as f64 / base.secs * w.secs;
    let excess = w.drops as f64 - expected;
    if excess >= (DROPS_MIN as f64).max(expected) { Drops::Tripped } else { Drops::Clear }
}

/// What is kept from the time and the drops.
pub fn judge(hardware: bool, median_ms: f64, drops: Drops) -> Entry {
    Entry { hardware, median_ms, drops_tripped: drops == Drops::Tripped, drops_checked: drops != Drops::Unjudged }
}

pub fn median(v: &[f64]) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    let mut v = v.to_vec();
    v.sort_by(f64::total_cmp);
    let n = v.len();
    Some(if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 })
}

/// What the core's decoder timing found, as the keeper reads it.
#[derive(Clone, Debug, PartialEq)]
pub enum Timing {
    /// Still to come: the core times the decoders after its first answered hover.
    Pending,
    /// The decoder kept, and its times over the timing's seeks (ms, request to picture).
    Done { hardware: bool, ms: Vec<f64> },
    /// None will come: the core decodes in software from the start, was opened with a known decoder,
    /// or the timing gave up.
    Off,
}

/// One kind's measurement, from the first rest on it to its verdict.
pub struct Measure {
    pub path: String,
    pub kind: String,
    /// The time part already kept (a verdict whose drops were left unjudged): only the drops are measured.
    pub known: Option<Entry>,
    started: Instant,
    start: Counters,
    /// Playback played at the start and at every look since.
    playing: bool,
    /// Answered hovers: the decoder that answered (hardware or not) and the time, ms.
    hovers: Vec<(bool, f64)>,
    pub last: Instant,
}

/// What a finished measurement says, for the log.
#[derive(Debug)]
pub struct Finished {
    pub entry: Entry,
    pub window: Window,
    pub drops: Drops,
    pub delayed: u64,
    pub expected: f64,
}

impl Measure {
    pub fn new(path: &str, kind: &str, known: Option<Entry>, start: Counters, playing: bool) -> Self {
        let now = Instant::now();
        Self { path: path.into(), kind: kind.into(), known, started: now, start, playing, hovers: Vec::new(), last: now }
    }

    pub fn hover(&mut self, hardware: bool, ms: f64) {
        self.hovers.push((hardware, ms));
        self.last = Instant::now();
    }

    /// A look at playback during the window.
    pub fn look(&mut self, playing: bool) {
        self.playing &= playing;
    }

    /// The time part: the decoder and its median, once there is one.
    fn time(&self, timing: &Timing) -> Option<(bool, f64)> {
        if let Some(k) = self.known {
            return Some((k.hardware, k.median_ms));
        }
        let of = |hw: bool| self.hovers.iter().filter(move |(h, _)| *h == hw).map(|(_, ms)| *ms);
        let (hw, ms): (bool, Vec<f64>) = match timing {
            Timing::Pending => return None,
            // The timing's seeks choose the decoder; the wait is what the rests on it took, where there
            // are any. The timing lands near where the core already was (57 ms of median on a file whose
            // rests took 77 to 262), so the larger of the two medians is kept. A core that took its
            // decoder from an earlier file of the session (same codec, size and rate, which a kind's
            // keyframe spacing is not part of) timed nothing: then the rests are the time, as with none.
            Timing::Done { hardware, ms } => {
                let rests: Vec<f64> = of(*hardware).collect();
                if ms.is_empty() && rests.len() < MIN_SAMPLES {
                    return None;
                }
                let slower = median(ms).unwrap_or(0.0).max(median(&rests).unwrap_or(0.0));
                return Some((*hardware, slower + dev_slow_ms()));
            }
            Timing::Off => {
                let hw = self.hovers.last()?.0;
                let ms: Vec<f64> = of(hw).collect();
                if ms.len() < MIN_SAMPLES {
                    return None;
                }
                (hw, ms)
            }
        };
        Some((hw, median(&ms)? + dev_slow_ms()))
    }

    /// The verdict, once the time part has an answer; `now`: playback's counters at the window's end.
    pub fn finish(&self, timing: &Timing, now: Counters, playing: bool, base: &Baseline) -> Option<Finished> {
        let (hardware, median_ms) = self.time(timing)?;
        let window = Window {
            drops: now.drops.saturating_sub(self.start.drops) + dev_drops(),
            secs: self.started.elapsed().as_secs_f64(),
            playing: self.playing && playing,
        };
        let drops = judge_drops(&window, base);
        let expected = if base.secs > 0.0 { base.drops as f64 / base.secs * window.secs } else { 0.0 };
        Some(Finished { entry: judge(hardware, median_ms, drops), window, drops, delayed: now.delayed.saturating_sub(self.start.delayed), expected })
    }
}

/// `FPUI_PREVIEW_AUTO_SLOW=<ms>`, a developer's switch: added to every measured median, so a run on a
/// fast machine shows the verdict trip.
fn dev_slow_ms() -> f64 {
    std::env::var("FPUI_PREVIEW_AUTO_SLOW").ok().and_then(|v| v.parse().ok()).unwrap_or(0.0)
}

/// `FPUI_PREVIEW_AUTO_DROPS=<n>`: as many dropped frames added to every hover window (which must still
/// be one playback played through: the switch does not stand in for the attribution rule).
fn dev_drops() -> u64 {
    std::env::var("FPUI_PREVIEW_AUTO_DROPS").ok().and_then(|v| v.parse().ok()).unwrap_or(0)
}

/// The verdicts file: `FPUI_PREVIEW_VERDICTS=<path>` names it (a run that shows the persisted result),
/// else it is in the data directory. Nothing in it names a file: kinds and machines only.
pub fn path() -> PathBuf {
    std::env::var_os("FPUI_PREVIEW_VERDICTS").map_or_else(|| crate::commands::data_dir().join("preview-verdicts.json"), PathBuf::from)
}

const VERSION: u32 = 2;

#[derive(Serialize, Deserialize, Default)]
struct File {
    version: u32,
    /// Machine (the GPU and its driver or the system's version) → kind → verdict.
    machines: BTreeMap<String, BTreeMap<String, Entry>>,
}

/// The verdicts of every machine the data directory has seen (a portable copy moves between them), of
/// which this one's are read and written.
pub struct Store {
    path: PathBuf,
    machine: String,
    file: File,
}

impl Store {
    /// A file that cannot be read or parsed, or of another version, is ignored: it is rewritten whole
    /// with the next verdict.
    pub fn load(path: &Path, machine: &str) -> Self {
        let file = std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<File>(&b).ok())
            .filter(|f| f.version == VERSION)
            .unwrap_or(File { version: VERSION, machines: BTreeMap::new() });
        Self { path: path.into(), machine: machine.into(), file }
    }

    pub fn get(&self, kind: &str) -> Option<Entry> {
        self.file.machines.get(&self.machine)?.get(kind).copied()
    }

    /// Keeps a verdict and writes the file: whole, beside it first and then renamed over it, so a quit
    /// in the middle leaves the old file or the new one.
    pub fn put(&mut self, kind: &str, entry: Entry) -> std::io::Result<()> {
        self.file.machines.entry(self.machine.clone()).or_default().insert(kind.into(), entry);
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&self.file).map_err(std::io::Error::other)?)?;
        std::fs::rename(&tmp, &self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(kind("hevc", 3840, 2160, "p010", 23.976, None).as_deref(), Some("hevc 2160p 10-bit"));
        assert_eq!(kind("h264", 1920, 1080, "yuv420p", 30.0, None).as_deref(), Some("h264 1080p 8-bit"));
        assert_eq!(kind("h264", 1920, 1088, "nv12", 25.0, None).as_deref(), Some("h264 1080p 8-bit"));
        assert_eq!(kind("vp9", 3840, 2160, "yuv420p", 60.0, None).as_deref(), Some("vp9 2160p 8-bit hfr"));
        assert_eq!(kind("hevc", 3840, 1600, "yuv420p10le", 24.0, None).as_deref(), Some("hevc 2160p 10-bit"));
        assert_eq!(kind("av1", 1280, 720, "yuv420p12", 30.0, None).as_deref(), Some("av1 720p 12-bit"));
        assert_eq!(kind("h264", 640, 360, "yuv420p", 30.0, None).as_deref(), Some("h264 720p 8-bit"));
        assert_eq!(kind("hevc", 2560, 1440, "p016", 30.0, None).as_deref(), Some("hevc 1440p 12-bit"));
        assert_eq!(kind("hevc", 7680, 4320, "p010", 30.0, None).as_deref(), Some("hevc 4320p 10-bit"));
        assert_eq!(kind("hevc", 3840, 2160, "p010", 30.0, Some(2.0)).as_deref(), Some("hevc 2160p 10-bit"));
        assert_eq!(kind("hevc", 3840, 2160, "p010", 30.0, Some(10.0)).as_deref(), Some("hevc 2160p 10-bit sparse"));
        assert_eq!(kind("vp9", 3840, 2160, "yuv420p", 60.0, Some(5.3)).as_deref(), Some("vp9 2160p 8-bit hfr sparse"));
        // Keyframes every 2 s with one stretch of 12: dense. Every 10 s with a burst of cuts: sparse.
        let mut dense: Vec<f64> = (0..40).map(|i| i as f64 * 2.0).chain([92.0]).collect();
        assert_eq!(keyframe_gap(&mut dense), Some(2.0));
        let mut long: Vec<f64> = (0..30).map(|i| i as f64 * 10.0).chain([1.0, 2.0]).collect();
        assert_eq!(keyframe_gap(&mut long), Some(10.0));
        assert_eq!(keyframe_gap(&mut [0.0, 20.0, 40.0]), Some(20.0));
        assert_eq!(keyframe_gap(&mut [0.0, 2.0]), None);
        assert_eq!(kind("", 1920, 1080, "yuv420p", 30.0, None), None);
        assert_eq!(kind("h264", 0, 0, "", 0.0, None), None);
        assert_eq!(depth("gbrp10"), 10);
        assert_eq!(depth("videotoolbox"), 8);
        assert_eq!(depth("rgb24"), 8);
    }

    #[test]
    fn drops_attribution() {
        let base = Baseline { drops: 0, secs: 10.0 };
        let w = |drops, playing| Window { drops, secs: 2.0, playing };
        assert_eq!(judge_drops(&w(0, true), &base), Drops::Clear);
        assert_eq!(judge_drops(&w(2, true), &base), Drops::Clear);
        assert_eq!(judge_drops(&w(3, true), &base), Drops::Tripped);
        // Paused: nothing to judge, whatever the counters say.
        assert_eq!(judge_drops(&w(30, false), &base), Drops::Unjudged);
        // A file that drops 5 a second with nobody hovering: 10 expected over 2 s.
        let dropping = Baseline { drops: 50, secs: 10.0 };
        assert_eq!(judge_drops(&w(12, true), &dropping), Drops::Clear);
        assert_eq!(judge_drops(&w(19, true), &dropping), Drops::Clear);
        assert_eq!(judge_drops(&w(20, true), &dropping), Drops::Tripped);
        // A few stray drops in a long baseline do not lower the bar under DROPS_MIN.
        let stray = Baseline { drops: 1, secs: 60.0 };
        assert_eq!(judge_drops(&w(2, true), &stray), Drops::Clear);
        // No baseline yet: a few drops are clear, more are not blamed.
        let none = Baseline { drops: 0, secs: 2.0 };
        assert_eq!(judge_drops(&w(2, true), &none), Drops::Clear);
        assert_eq!(judge_drops(&w(9, true), &none), Drops::Unjudged);
    }

    #[test]
    fn verdicts() {
        let d = DEFAULT_LIMIT_MS;
        assert_eq!(judge(true, 120.0, Drops::Clear), Entry { hardware: true, median_ms: 120.0, drops_tripped: false, drops_checked: true });
        assert!(!judge(false, 201.0, Drops::Clear).exact(d));
        assert!(judge(false, 200.0, Drops::Clear).exact(d));
        // The same kept time under another limit, with no new measurement.
        assert!(judge(false, 201.0, Drops::Clear).exact(400.0));
        assert!(!judge(false, 150.0, Drops::Clear).exact(100.0));
        assert!(!judge(true, 100.0, Drops::Tripped).exact(1000.0));
        let paused = judge(true, 100.0, Drops::Unjudged);
        assert!(paused.exact(d) && !paused.drops_checked);
        assert_eq!((limit_ms(50.0), limit_ms(250.0), limit_ms(5000.0), limit_ms(f64::NAN)), (100.0, 250.0, 1000.0, 200.0));
        assert_eq!(median(&[3.0, 1.0, 2.0]), Some(2.0));
        assert_eq!(median(&[4.0, 1.0, 2.0, 3.0]), Some(2.5));
        assert_eq!(median(&[]), None);
    }

    #[test]
    fn measure_time_part() {
        let m = |hovers: &[(bool, f64)]| {
            let mut m = Measure::new("/f", "k", None, Counters::default(), true);
            for &(hw, ms) in hovers {
                m.hover(hw, ms);
            }
            m
        };
        let base = Baseline { drops: 0, secs: 10.0 };
        assert!(m(&[(true, 50.0)]).finish(&Timing::Pending, Counters::default(), true, &base).is_none());
        // The larger of the timing's median and the kept decoder's rests'; the other decoder's hovers do not count.
        let f = m(&[(true, 900.0), (false, 60.0)]).finish(&Timing::Done { hardware: false, ms: vec![70.0, 80.0, 500.0] }, Counters::default(), true, &base).unwrap();
        assert_eq!((f.entry.hardware, f.entry.median_ms, f.entry.exact(200.0)), (false, 80.0, true));
        // The rests on the kept decoder took longer than its timing: theirs is the wait.
        let f = m(&[(true, 240.0), (true, 260.0)]).finish(&Timing::Done { hardware: true, ms: vec![50.0, 55.0, 60.0] }, Counters::default(), true, &base).unwrap();
        assert_eq!((f.entry.median_ms, f.entry.exact(200.0)), (250.0, false));
        // A decoder the core took from an earlier file, with no timing of its own: the rests on it, as
        // with no timing at all (three are enough, two are not).
        let reused = |hw| Timing::Done { hardware: hw, ms: Vec::new() };
        assert!(m(&[(true, 90.0), (true, 110.0)]).finish(&reused(true), Counters::default(), true, &base).is_none());
        let f = m(&[(true, 90.0), (true, 110.0), (true, 300.0), (false, 20.0)]).finish(&reused(true), Counters::default(), true, &base).unwrap();
        assert_eq!((f.entry.hardware, f.entry.median_ms), (true, 110.0));
        // Software from the start: three hovers are enough, two are not.
        assert!(m(&[(false, 500.0), (false, 450.0)]).finish(&Timing::Off, Counters::default(), true, &base).is_none());
        let f = m(&[(false, 500.0), (false, 450.0), (false, 420.0)]).finish(&Timing::Off, Counters::default(), true, &base).unwrap();
        assert!(!f.entry.exact(200.0));
        // Drops in the window, counted from the first rest.
        let mut d = Measure::new("/f", "k", None, Counters { drops: 10, delayed: 4 }, true);
        d.hover(true, 50.0);
        let f = d.finish(&Timing::Done { hardware: true, ms: vec![50.0] }, Counters { drops: 16, delayed: 9 }, true, &base).unwrap();
        assert_eq!((f.window.drops, f.delayed, f.drops, f.entry.exact(200.0)), (6, 5, Drops::Tripped, false));
        // A pause during the window leaves the drops to a later rest.
        d.look(false);
        let f = d.finish(&Timing::Done { hardware: true, ms: vec![50.0] }, Counters { drops: 16, delayed: 9 }, true, &base).unwrap();
        assert_eq!((f.drops, f.entry.exact(200.0), f.entry.drops_checked), (Drops::Unjudged, true, false));
        // A kept time part: only the drops are measured.
        let known = Entry { hardware: true, median_ms: 90.0, drops_tripped: false, drops_checked: false };
        let k = Measure::new("/f", "k", Some(known), Counters::default(), true);
        let f = k.finish(&Timing::Pending, Counters::default(), true, &base).unwrap();
        assert_eq!(f.entry, Entry { drops_checked: true, ..known });
    }

    #[test]
    fn store_round_trip() {
        let dir = std::env::temp_dir().join(format!("fp-verdicts-{}", std::process::id()));
        let path = dir.join("v.json");
        let _ = std::fs::remove_dir_all(&dir);
        let e = Entry { hardware: true, median_ms: 73.5, drops_tripped: false, drops_checked: true };
        let mut s = Store::load(&path, "GPU A / OS 1");
        assert_eq!(s.get("hevc 2160p 10-bit"), None);
        s.put("hevc 2160p 10-bit", e).unwrap();
        assert_eq!(Store::load(&path, "GPU A / OS 1").get("hevc 2160p 10-bit"), Some(e));
        // Another machine, or the same GPU after a driver update, measures again; the first is kept.
        let mut other = Store::load(&path, "GPU A / OS 2");
        assert_eq!(other.get("hevc 2160p 10-bit"), None);
        other.put("h264 1080p 8-bit", Entry { drops_tripped: true, ..e }).unwrap();
        assert_eq!(Store::load(&path, "GPU A / OS 1").get("hevc 2160p 10-bit"), Some(e));
        // A corrupt file is ignored, then rewritten whole.
        std::fs::write(&path, b"{\"version\":2,\"machines\":{\"GPU A").unwrap();
        let mut s = Store::load(&path, "GPU A / OS 1");
        assert_eq!(s.get("hevc 2160p 10-bit"), None);
        s.put("vp9 2160p 8-bit hfr", e).unwrap();
        assert_eq!(Store::load(&path, "GPU A / OS 1").get("vp9 2160p 8-bit hfr"), Some(e));
        // Another version's file is not read as this one's.
        std::fs::write(&path, b"{\"version\":1,\"machines\":{}}").unwrap();
        assert_eq!(Store::load(&path, "GPU A / OS 1").get("vp9 2160p 8-bit hfr"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
