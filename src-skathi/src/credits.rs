//! Finding an episode's closing credits without chapters, by their song and by
//! the picture.
//!
//! **By the song first.** A series whose credits run under the same song each
//! episode shares it with its neighbour, as it shares its opening, and
//! `intro::ending_find` finds it the same way. That is the only way to find
//! credits drawn over a picture, which the search below cannot see; and the
//! song can end before the file does, when a scene follows the credits.
//!
//! **By the picture otherwise.** Closing credits often run under a different
//! song each episode, so there the sound shares nothing. What they do share is
//! how they look: text on black. So the last minutes are
//! sampled one keyframe every few seconds, and the credits are the last long
//! run of frames that are almost entirely black. A subtitle line inside that
//! run means somebody is still talking — a dark scene, not the credits — so the
//! start moves past the last line of dialogue, except a lone line at the very
//! end, which is the translator's own credit.
//!
//! **Walked backward from the end**, and stopped as soon as the episode is
//! reached: only the credits and a few seconds before them are decoded, not the
//! whole tail. Only keyframes, which decode on their own, one decoder thread,
//! the thumbnail service's lower QoS, and a hard deadline. Measured on two
//! episodes, a 750 MB AVI and a 10 GB 2160p HEVC MKV: the whole last ten
//! minutes cost 0.14 s and 9.9 s of one core; walked backward, the 4K file
//! decodes ~25 keyframes rather than 205.
//!
//! **Only whole files.** A file with holes reads zeros there, and the demuxer
//! hunting for a cluster across gigabytes of zeros was measured spinning a core
//! for ten minutes — which is what the deadline is also for.
//!
//! **The two together** (`combine`): a run of black that starts right after the
//! song (a distributor's list of the dub's cast after the series' own credits)
//! is one stretch with it, to the end of the file.
//!
//! What the picture cannot do: credits over a picture, credits that are not at the end
//! (a scene after them longer than `END_TAIL_SECONDS`), a scene on a flat black
//! background (a text epilogue) that runs into the credits with no subtitles
//! to tell the two apart. A dark scene is told from them by its background
//! not being one tone (`FLAT_FRACTION`).

use std::time::{Duration, Instant};

use ffmpeg::codec::Id;
use ffmpeg_the_third as ffmpeg;

use crate::intro::Span;

/// How far back from the end the credits may start. A film's run longer.
const MAX_TAIL_SECONDS: f64 = 12.0 * 60.0;

/// Shorter files are not searched: a short has no credits worth a button.
const MIN_FILE_SECONDS: f64 = 15.0 * 60.0;

/// Between samples, in seconds of the file. The sample is the keyframe at or
/// before each point, so a file with sparse keyframes samples more sparsely.
const STEP_SECONDS: f64 = 3.0;

/// Darker than this, on the 8-bit scale of a downscaled frame, is background.
const DARK_LEVEL: u8 = 40;

/// A frame this much background is "black": the credits' text on it is a few
/// percent of the frame. Measured: credit frames 0.94–1.00, the darkest scenes
/// of the series measured inside the episode mostly 0.50–0.90.
const DARK_FRACTION: f64 = 0.93;

/// The background of a credits frame is one tone: this much of the frame lies
/// within `FLAT_SPREAD` levels of its median. A dark scene is dark all over and
/// flat nowhere, and its start was taken for the credits', sixteen seconds
/// early, in a file with no subtitles to say somebody was still talking.
/// Measured on that episode and its neighbours: credit frames 0.93–1.00, the
/// dark scene before them 0.32–0.75 (and 0.84–0.92 of it under `DARK_LEVEL`).
/// Against the median rather than against zero, so a transfer whose black is
/// lifted is still flat.
const FLAT_FRACTION: f64 = 0.85;
const FLAT_SPREAD: usize = 8;

/// What may follow the credits at the very end without counting against them:
/// a studio or distributor's logo.
const END_TAIL_SECONDS: f64 = 45.0;

/// Non-black this long inside the run ends it. Allows a card or a logo between
/// two stretches of credits; an episode's dark frames are further apart.
const GAP_SECONDS: f64 = 8.0;

/// The shortest run called credits. It was 25 s, and of one season of
/// twenty-three episodes seven had no button: their credits run 25–30 s, and
/// a run is measured between keyframes, which in those files stand up to 12 s
/// apart. What kept it long was the dark scene taken for credits, which
/// `FLAT_FRACTION` now tells apart.
const MIN_CREDITS_SECONDS: f64 = 15.0;

/// A subtitle line this far from the one before it, at the end, is the
/// translator's credit rather than dialogue.
const LONE_LINE_GAP_SECONDS: f64 = 20.0;

/// Lines of different tracks starting this close together are one line: the
/// translator's credit sits at the same moment in every language's track.
const SAME_LINE_SECONDS: f64 = 1.0;

/// Black that starts this soon after the song ends continues the same credits.
const JOIN_SECONDS: f64 = GAP_SECONDS;

/// The most the whole search may take, decoding and reading included.
const DEADLINE: Duration = Duration::from_secs(15);

/// The most keyframes decoded.
const MAX_DECODES: usize = 300;

const SAMPLE_W: u32 = 320;
const SAMPLE_H: u32 = 180;

/// One keyframe: its time and how much of it is black.
#[derive(Debug, Clone, Copy)]
struct Sample {
    t: f64,
    dark: f64,
}

/// One subtitle line, in seconds.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Cue {
    start: f64,
    end: f64,
}

/// The closing credits of `path`: their song shared with one of `neighbours`
/// (other episodes of the season, tried in order), a run of black frames at
/// the end, or both together. They reach the end of the file unless a scene
/// follows the song; `None` when neither search found them. `subtitles` are
/// external subtitle files of the same video, read for their timing only.
pub fn credits_find(path: String, subtitles: Vec<String>, neighbours: Vec<String>) -> Result<Option<Span>, String> {
    crate::thumbs::init();
    let _qos = crate::thumbs::background_qos_scoped();
    // One epoch for every neighbour: a clear of the caches during the search
    // revokes all its writes. A neighbour that cannot be read is skipped: the
    // next one, or the picture, may still answer.
    let epoch = crate::thumbs::cache_epoch();
    let song = neighbours.iter().find_map(|n| crate::intro::ending_find(&path, n, epoch).ok().flatten());
    let (duration, black) = by_picture(&path, &subtitles)?;
    Ok(combine(song, black, duration))
}

/// The credits from what each search found, in a file of `duration` seconds.
fn combine(song: Option<Span>, black: Option<Span>, duration: f64) -> Option<Span> {
    let Some(song) = song else { return black };
    // Black right after the song, or the song close enough to the end that
    // only a logo can follow it: the credits run to the end of the file.
    let joined = black.is_some_and(|b| b.start - song.end <= JOIN_SECONDS && b.end > song.end);
    if joined || duration - song.end <= END_TAIL_SECONDS {
        return Some(Span { start: song.start, end: duration });
    }
    // A scene after the song: the credits are the song alone, and black at
    // the very end after that scene is left to the end screen.
    Some(song)
}

/// The file's duration, and the credits the picture shows: the last long run
/// of black, from its start to the end of the file.
fn by_picture(path: &str, subtitles: &[String]) -> Result<(f64, Option<Span>), String> {
    let deadline = Instant::now() + DEADLINE;
    // FFmpeg asks the callback while it opens, probes and reads, so the
    // deadline holds wherever the time runs out — a file with holes included.
    let mut ictx = ffmpeg::format::input_with_interrupt(path, move || Instant::now() >= deadline)
        .map_err(|e| format!("open: {e}"))?;
    let duration = ictx.duration() as f64 / 1_000_000.0;
    if duration < MIN_FILE_SECONDS {
        return Ok((duration, None));
    }
    // Every time here is counted from the start of the file, which is where the
    // player counts from: a transport stream's timestamps begin at 900 s, and
    // seeks and packets are shifted by its start (`intro.rs` does the same).
    // SAFETY: a plain field of the open context, read while `ictx` is alive.
    let file_start = unsafe { (*ictx.as_ptr()).start_time };
    let origin = if file_start == ffmpeg::ffi::AV_NOPTS_VALUE { 0.0 } else { file_start as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE) };
    let samples = sample_backward(&mut ictx, duration, origin, deadline)?;
    let Some((start, last_dark)) = run_from_samples(&samples, duration) else { return Ok((duration, None)) };
    // A subtitle file that could not be read is dialogue nobody checked, so the
    // run is not offered on its silence either.
    let Some(external) = subtitles.iter().map(|p| external_cues(p)).collect::<Option<Vec<_>>>() else { return Ok((duration, None)) };
    let mut cues: Vec<Cue> = external.into_iter().flatten().collect();
    // Subtitles that could not be read to the end say nothing about whether
    // somebody is still talking, so the run is not offered on their silence.
    let Some(embedded) = embedded_cues(&mut ictx, start, duration, origin, deadline) else { return Ok((duration, None)) };
    cues.extend(embedded);
    let Some(start) = after_dialogue(start, last_dark, &cues, &samples) else { return Ok((duration, None)) };
    Ok((duration, Some(Span { start, end: duration })))
}

/// Keyframes from the end backward, newest first, until the run of black ends
/// (`run_from_samples` would not change with more) or a limit is reached.
fn sample_backward(ictx: &mut ffmpeg::format::context::Input, duration: f64, origin: f64, deadline: Instant) -> Result<Vec<Sample>, String> {
    let stream = ictx.streams().best(ffmpeg::media::Type::Video).ok_or("no video")?;
    let index = stream.index();
    let tb = stream.time_base();
    let tb = f64::from(tb.numerator()) / f64::from(tb.denominator());
    let mut context = ffmpeg::codec::context::Context::from_parameters(stream.parameters()).map_err(|e| format!("codec: {e}"))?;
    context.set_threading(ffmpeg::codec::threading::Config { kind: ffmpeg::codec::threading::Type::Frame, count: 1 });
    let mut decoder = context.decoder().video().map_err(|e| format!("decoder: {e}"))?;
    let mut scaler: Option<ffmpeg::software::scaling::Context> = None;
    let mut frame = ffmpeg::frame::Video::empty();
    let mut gray = ffmpeg::frame::Video::empty();
    let mut samples: Vec<Sample> = Vec::new();
    let floor = (duration - MAX_TAIL_SECONDS).max(0.0);
    let mut at = duration - 1.0;
    while at > floor && samples.len() < MAX_DECODES && Instant::now() < deadline {
        let ts = ((at + origin) * 1_000_000.0) as i64;
        if ictx.seek(ts, ..=ts).is_err() {
            at -= STEP_SECONDS;
            continue;
        }
        decoder.flush();
        let mut keyframe = None;
        for item in ictx.packets() {
            let Ok((s, packet)) = item else { break };
            if Instant::now() >= deadline {
                break;
            }
            if s.index() != index || !packet.is_key() {
                continue;
            }
            keyframe = Some((packet.pts().or(packet.dts()).unwrap_or(0) as f64 * tb - origin, packet));
            break;
        }
        let Some((t, packet)) = keyframe else { break };
        // The keyframe at or before `at` can be one already sampled, when
        // keyframes are further apart than the step: go to the one before it.
        if samples.last().is_some_and(|s| t >= s.t - 0.01) {
            at = samples.last().map_or(at, |s| s.t) - STEP_SECONDS;
            continue;
        }
        let _ = decoder.send_packet(&packet);
        let _ = decoder.send_eof();
        if decoder.receive_frame(&mut frame).is_ok() {
            if scaler.is_none() {
                scaler = Some(
                    ffmpeg::software::scaling::Context::get(
                        frame.format(),
                        frame.width(),
                        frame.height(),
                        ffmpeg::format::Pixel::GRAY8,
                        SAMPLE_W,
                        SAMPLE_H,
                        ffmpeg::software::scaling::Flags::AREA,
                    )
                    .map_err(|e| format!("scaler: {e}"))?,
                );
            }
            if let Some(sc) = scaler.as_mut() {
                if sc.run(&frame, &mut gray).is_ok() {
                    samples.push(Sample { t, dark: dark_fraction(gray.data(0), gray.stride(0)) });
                }
            }
        }
        decoder.flush();
        if run_is_over(&samples, duration) {
            break;
        }
        at = t - STEP_SECONDS;
    }
    Ok(samples)
}

/// How much of a frame is black background: the share of it darker than
/// `DARK_LEVEL`, or, when that background is not one flat tone, the smaller
/// share that is (`FLAT_FRACTION`).
fn dark_fraction(data: &[u8], stride: usize) -> f64 {
    let (w, h) = (SAMPLE_W as usize, SAMPLE_H as usize);
    let mut levels = [0usize; 256];
    for row in (0..h).filter_map(|y| data.get(y * stride..y * stride + w)) {
        for &v in row {
            levels[usize::from(v)] += 1;
        }
    }
    dark_of_levels(&levels)
}

/// `dark_fraction` from a frame's histogram.
fn dark_of_levels(levels: &[usize; 256]) -> f64 {
    let total: usize = levels.iter().sum();
    if total == 0 {
        return 0.0;
    }
    let dark = levels[..usize::from(DARK_LEVEL)].iter().sum::<usize>() as f64 / total as f64;
    let mut below = 0;
    let median = levels.iter().position(|&n| {
        below += n;
        below * 2 >= total
    });
    let median = median.unwrap_or(0);
    let near = median.saturating_sub(FLAT_SPREAD)..=(median + FLAT_SPREAD).min(255);
    let flat = levels[near].iter().sum::<usize>() as f64 / total as f64;
    if flat >= FLAT_FRACTION { dark } else { dark.min(flat) }
}

/// Where the walk backward stands: settled, with the run or without one, or
/// still open, with the run as far as it has been seen.
#[derive(Debug, PartialEq)]
enum Scan {
    Over(Option<(f64, f64)>),
    Open(Option<(f64, f64)>),
}

/// The run of black at the end, from samples newest first: its start and its
/// last black sample. Non-black at the very end (a logo) and short gaps inside
/// it are allowed. So is a short stretch of black inside the end's allowance —
/// a fade to black after a logo that itself follows the credits — which is set
/// aside rather than taken for a run too short to be credits.
fn scan(samples: &[Sample], duration: f64) -> Scan {
    let mut start: Option<f64> = None;
    let mut last_dark: Option<f64> = None;
    let long_enough = |begin: f64, last: f64| (last - begin >= MIN_CREDITS_SECONDS).then_some((begin, last));
    for s in samples {
        if s.dark >= DARK_FRACTION {
            last_dark.get_or_insert(s.t);
            start = Some(s.t);
            continue;
        }
        match (start, last_dark) {
            (None, _) if duration - s.t > END_TAIL_SECONDS => return Scan::Over(None),
            (Some(begin), Some(last)) if begin - s.t > GAP_SECONDS => {
                if let Some(run) = long_enough(begin, last) {
                    return Scan::Over(Some(run));
                }
                if duration - s.t > END_TAIL_SECONDS {
                    return Scan::Over(None);
                }
                start = None;
                last_dark = None;
            }
            _ => {}
        }
    }
    Scan::Open(start.zip(last_dark).and_then(|(begin, last)| long_enough(begin, last)))
}

/// Has the walk backward gone past the start of the run, or past where one
/// could still begin?
fn run_is_over(samples: &[Sample], duration: f64) -> bool {
    matches!(scan(samples, duration), Scan::Over(_))
}

fn run_from_samples(samples: &[Sample], duration: f64) -> Option<(f64, f64)> {
    match scan(samples, duration) {
        Scan::Over(run) | Scan::Open(run) => run,
    }
}

/// The credits' start once dialogue is taken into account: past the last line
/// spoken inside the run, a lone final line excepted; then the first black
/// sample after it. `None` when too little of the run is left.
fn after_dialogue(start: f64, last_dark: f64, cues: &[Cue], samples: &[Sample]) -> Option<f64> {
    let mut inside: Vec<Cue> = cues.iter().copied().filter(|c| c.end > start && c.start < last_dark).collect();
    inside.sort_by(|a, b| a.start.total_cmp(&b.start));
    if let Some(last) = inside.last().copied() {
        let at = inside.partition_point(|c| c.start < last.start - SAME_LINE_SECONDS);
        let before = inside[..at].iter().map(|c| c.end).reduce(f64::max);
        // The translator's credit stands apart from the dialogue *and* well into
        // the run; a single line at the run's very start is somebody talking.
        let apart = before.is_none_or(|end| last.start - end >= LONE_LINE_GAP_SECONDS);
        if apart && last.start - start >= LONE_LINE_GAP_SECONDS {
            inside.truncate(at);
        }
    }
    let Some(spoken) = inside.iter().map(|c| c.end).reduce(f64::max) else { return Some(start) };
    if spoken <= start {
        return Some(start);
    }
    let moved = samples
        .iter()
        .filter(|s| s.dark >= DARK_FRACTION && s.t >= spoken)
        .map(|s| s.t)
        .reduce(f64::min)?;
    (last_dark - moved >= MIN_CREDITS_SECONDS).then_some(moved)
}

/// Text subtitle streams inside the file, from `from` to the end: read, not
/// decoded — a packet's time is the line's time.
/// `None` when they could not be read to the end: the deadline ran out or the
/// file would not seek.
fn embedded_cues(ictx: &mut ffmpeg::format::context::Input, from: f64, to: f64, origin: f64, deadline: Instant) -> Option<Vec<Cue>> {
    let text: Vec<(usize, f64, bool)> = ictx
        .streams()
        .filter(|s| {
            s.parameters().medium() == ffmpeg::media::Type::Subtitle
                && matches!(s.parameters().id(), Id::SUBRIP | Id::SRT | Id::ASS | Id::SSA | Id::WEBVTT | Id::MOV_TEXT | Id::TEXT)
        })
        .map(|s| {
            let tb = s.time_base();
            let ass = matches!(s.parameters().id(), Id::ASS | Id::SSA);
            (s.index(), f64::from(tb.numerator()) / f64::from(tb.denominator()), ass)
        })
        .collect();
    if text.is_empty() {
        return Some(Vec::new());
    }
    let ts = ((from + origin) * 1_000_000.0) as i64;
    ictx.seek(ts, ..=ts).ok()?;
    let mut cues = Vec::new();
    for item in ictx.packets() {
        // The end of the file ends the iterator; an error is a read that failed
        // or that the deadline cut short.
        let Ok((s, packet)) = item else { return None };
        if Instant::now() >= deadline {
            return None;
        }
        let Some(&(_, tb, ass)) = text.iter().find(|(i, _, _)| *i == s.index()) else { continue };
        let Some(pts) = packet.pts() else { continue };
        let start = pts as f64 * tb - origin;
        if start > to {
            break;
        }
        let raw = String::from_utf8_lossy(packet.data().unwrap_or_default()).into_owned();
        // In Matroska an ASS packet is the event line without its times:
        // `ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text`.
        let text = if ass { raw.splitn(9, ',').nth(8).unwrap_or_default().to_string() } else { raw };
        if is_description(&text) {
            continue;
        }
        cues.push(Cue { start, end: start + packet.duration().max(0) as f64 * tb });
    }
    if Instant::now() >= deadline {
        return None;
    }
    Some(cues)
}

/// Not somebody speaking: a sound or music described for the hard of hearing
/// (`[music playing]`, `(door slams)`, `♪ … ♪`), or nothing at all. Override
/// tags (`{\an8}`, `<i>`) are not text.
fn is_description(text: &str) -> bool {
    // Formatting tags and bracketed sound descriptions are dropped alike: a cue
    // is a description when nothing is left but them. `[door slams] Do not
    // leave me. [footsteps]` keeps its line.
    let mut plain = String::with_capacity(text.len());
    let mut depth = 0i32;
    for c in text.replace("\\N", " ").replace("\\n", " ").chars() {
        match c {
            '{' | '<' | '[' | '(' => depth += 1,
            '}' | '>' | ']' | ')' => depth = (depth - 1).max(0),
            _ if depth == 0 => plain.push(c),
            _ => {}
        }
    }
    // What is left of a description is punctuation, a speaker's dash and the
    // marks that lead a right-to-left line; a lyric is marked by its note.
    plain.contains(['♪', '♫']) || !plain.chars().any(char::is_alphanumeric)
}

/// The timing of an external SRT, WebVTT, ASS or SSA file. Anything else, or a
/// file too large to be subtitles, gives nothing.
/// `None` when the file is there but could not be read whole. A track mpv
/// streams from somewhere else (`memory://`, a link) has no file to read and
/// tells nothing either way.
fn external_cues(path: &str) -> Option<Vec<Cue>> {
    const MAX_BYTES: u64 = 16 << 20;
    if path.contains("://") {
        return Some(Vec::new());
    }
    if std::fs::metadata(path).ok()?.len() > MAX_BYTES {
        return None;
    }
    Some(parse_cues(&subtitle_text(&std::fs::read(path).ok()?)?))
}

/// Subtitle files come in UTF-8 and, from older tools, in UTF-16 with a byte
/// order mark; read as UTF-8, the latter has a NUL between every character
/// and no timing line would match. `None` for UTF-16 that is not whole: a
/// file damaged there cannot be trusted to have said everything.
fn subtitle_text(bytes: &[u8]) -> Option<String> {
    let utf16 = |rest: &[u8], from: fn([u8; 2]) -> u16| {
        let (pairs, odd) = rest.as_chunks::<2>();
        if !odd.is_empty() {
            return None;
        }
        String::from_utf16(&pairs.iter().map(|b| from(*b)).collect::<Vec<u16>>()).ok()
    };
    match bytes {
        [0xFF, 0xFE, rest @ ..] => utf16(rest, u16::from_le_bytes),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, u16::from_be_bytes),
        [0xEF, 0xBB, 0xBF, rest @ ..] => Some(String::from_utf8_lossy(rest).into_owned()),
        _ => Some(String::from_utf8_lossy(bytes).into_owned()),
    }
}

/// One pass over the lines: a cue's text is the lines after its timing, up to
/// a blank line or the next timing.
fn parse_cues(text: &str) -> Vec<Cue> {
    let mut cues = Vec::new();
    let mut open: Option<(Cue, String)> = None;
    let close = |open: &mut Option<(Cue, String)>, cues: &mut Vec<Cue>| {
        if let Some((cue, body)) = open.take() {
            if !is_description(&body) {
                cues.push(cue);
            }
        }
    };
    for line in text.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("Dialogue:") {
            close(&mut open, &mut cues);
            // ASS/SSA: `Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`.
            let fields: Vec<&str> = rest.splitn(10, ',').collect();
            let (Some(start), Some(end)) = (fields.get(1).and_then(|f| clock(f)), fields.get(2).and_then(|f| clock(f))) else { continue };
            if !is_description(fields.get(9).copied().unwrap_or_default()) {
                cues.push(Cue { start, end });
            }
            continue;
        }
        if let Some((a, b)) = line.split_once("-->") {
            close(&mut open, &mut cues);
            // WebVTT puts cue settings after the end time.
            if let (Some(start), Some(end)) = (clock(a), b.split_whitespace().next().and_then(clock)) {
                open = Some((Cue { start, end }, String::new()));
            }
            continue;
        }
        if line.is_empty() {
            close(&mut open, &mut cues);
        } else if let Some((_, body)) = open.as_mut() {
            body.push(' ');
            body.push_str(line);
        }
    }
    close(&mut open, &mut cues);
    cues
}

/// `H:MM:SS.cc`, `HH:MM:SS,mmm`, `MM:SS.mmm` → seconds.
fn clock(text: &str) -> Option<f64> {
    let text = text.trim().replace(',', ".");
    let parts: Vec<&str> = text.split(':').collect();
    let (h, m, s) = match parts.as_slice() {
        [h, m, s] => (h.parse::<f64>().ok()?, m.parse::<f64>().ok()?, s.parse::<f64>().ok()?),
        [m, s] => (0.0, m.parse::<f64>().ok()?, s.parse::<f64>().ok()?),
        _ => return None,
    };
    Some(h * 3600.0 + m * 60.0 + s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn samples(list: &[(f64, f64)]) -> Vec<Sample> {
        list.iter().map(|&(t, dark)| Sample { t, dark }).collect()
    }

    /// The 2160p episode measured, newest first: black from 50:47.75, a logo at
    /// the very end between two black frames, the episode before 50:44.
    fn episode() -> Vec<Sample> {
        samples(&[
            (3102.81, 0.97),
            (3099.81, 0.97),
            (3095.80, 0.28),
            (3092.09, 0.99),
            (3088.38, 0.98),
            (3084.66, 0.96),
            (3080.95, 0.94),
            (3077.24, 0.94),
            (3073.53, 0.95),
            (3069.82, 0.95),
            (3066.11, 0.96),
            (3062.43, 0.96),
            (3058.76, 0.98),
            (3055.09, 0.98),
            (3051.42, 0.99),
            (3047.75, 0.995),
            (3044.08, 0.63),
            (3040.41, 0.60),
            (3036.74, 0.57),
        ])
    }

    #[test]
    fn credits_are_the_last_run_of_black() {
        let s = episode();
        assert_eq!(run_from_samples(&s, 3109.0), Some((3047.75, 3102.81)));
        assert!(run_is_over(&s, 3109.0));
        assert!(!run_is_over(&s[..17], 3109.0));
    }

    /// A frame's histogram from `(level, share)` pairs.
    fn levels(parts: &[(usize, f64)]) -> [usize; 256] {
        let mut out = [0usize; 256];
        for &(level, share) in parts {
            out[level] += (share * 57_600.0).round() as usize;
        }
        out
    }

    #[test]
    fn a_dark_scene_is_not_black() {
        // A credits frame: text on one black tone.
        assert!(dark_of_levels(&levels(&[(0, 0.96), (150, 0.04)])) >= DARK_FRACTION);
        // A transfer whose black is lifted, with its grain.
        assert!(dark_of_levels(&levels(&[(20, 0.3), (23, 0.4), (26, 0.26), (180, 0.04)])) >= DARK_FRACTION);
        // A night scene, measured: 0.92 of it under the dark level, spread
        // from black to the faces' shadows, so no tone holds most of it.
        let night = levels(&[(0, 0.2), (4, 0.15), (9, 0.15), (15, 0.12), (22, 0.12), (30, 0.1), (37, 0.08), (70, 0.08)]);
        assert!(dark_of_levels(&night) < DARK_FRACTION);
        assert_eq!(dark_of_levels(&[0; 256]), 0.0);
    }

    #[test]
    fn short_credits_between_sparse_keyframes_are_found() {
        // Measured: 24 s of credits and a logo, keyframes 12 s apart.
        let s = samples(&[(2463.9, 1.0), (2460.9, 0.01), (2453.8, 0.96), (2441.3, 0.99), (2428.8, 0.21), (2425.7, 0.25)]);
        assert_eq!(run_from_samples(&s, 2465.5), Some((2441.3, 2463.9)));
    }

    #[test]
    fn nothing_black_at_the_end_is_no_credits() {
        // Past the allowance for a logo with nothing black: the walk stops there.
        let s = samples(&[(3105.0, 0.2), (3090.0, 0.3), (3060.0, 0.2), (3040.0, 0.99)]);
        assert_eq!(run_from_samples(&s, 3109.0), None);
        assert!(!run_is_over(&s[..2], 3109.0));
        assert!(run_is_over(&s[..3], 3109.0));
    }

    /// Credits, then a bright logo, then a few seconds of black: the black at
    /// the very end is set aside and the walk goes on to the credits.
    #[test]
    fn a_black_ending_after_a_logo_is_set_aside() {
        let s = samples(&[
            (1797.0, 0.99),
            (1795.0, 0.99),
            (1791.0, 0.3),
            (1785.0, 0.3),
            (1779.0, 0.3),
            (1773.0, 0.3),
            (1770.0, 0.98),
            (1740.0, 0.98),
            (1710.0, 0.98),
            (1680.0, 0.98),
            (1670.0, 0.4),
        ]);
        assert!(!run_is_over(&s[..4], 1800.0));
        assert_eq!(run_from_samples(&s, 1800.0), Some((1680.0, 1770.0)));
        assert!(run_is_over(&s, 1800.0));
    }

    /// One line spoken at the run's very start is dialogue, not a credit.
    #[test]
    fn a_single_early_line_moves_the_start() {
        let cues = [Cue { start: 3048.0, end: 3052.0 }];
        assert_eq!(after_dialogue(3047.75, 3102.81, &cues, &episode()), Some(3055.09));
    }

    #[test]
    fn a_short_fade_is_not_credits() {
        let s = samples(&[(3105.0, 0.99), (3100.0, 0.99), (3095.0, 0.5), (3090.0, 0.4), (3085.0, 0.4)]);
        assert_eq!(run_from_samples(&s, 3109.0), None);
    }

    /// The episode's subtitles: the last dialogue ends 50:41.04, before the
    /// run, and a translator's line sits alone inside it at 51:40.
    #[test]
    fn the_translators_line_does_not_move_the_start() {
        let cues = [Cue { start: 3037.0, end: 3041.04 }, Cue { start: 3100.35, end: 3102.35 }];
        assert_eq!(after_dialogue(3047.75, 3102.81, &cues, &episode()), Some(3047.75));
    }

    #[test]
    fn dialogue_inside_the_run_moves_the_start_past_it() {
        let cues = [
            Cue { start: 3048.0, end: 3050.0 },
            Cue { start: 3052.0, end: 3054.0 },
            Cue { start: 3100.35, end: 3102.35 },
        ];
        assert_eq!(after_dialogue(3047.75, 3102.81, &cues, &episode()), Some(3055.09));
    }

    #[test]
    fn a_dark_scene_with_talking_throughout_is_not_credits() {
        let cues: Vec<Cue> = (0..12).map(|i| Cue { start: 3048.0 + i as f64 * 4.5, end: 3050.0 + i as f64 * 4.5 }).collect();
        assert_eq!(after_dialogue(3047.75, 3102.81, &cues, &episode()), None);
    }

    /// The 2160p episode's six tracks: a sound description where the credits
    /// begin (the English SDH) and the translator's line in three languages.
    #[test]
    fn simultaneous_lines_and_descriptions() {
        let srt = "1\n00:50:38,997 --> 00:50:41,041\n{\\an8}СОЖГИ ЭТО\n\n\
                   2\n00:50:47,756 --> 00:50:49,758\n[\"Come Talk To Me\" playing]\n\n\
                   3\n00:51:40,350 --> 00:51:42,352\nПеревод субтитров\n\n";
        let mut cues = parse_cues(srt);
        assert_eq!(cues.len(), 2);
        cues.push(Cue { start: 3100.35, end: 3102.352 });
        cues.push(Cue { start: 3100.35, end: 3102.352 });
        assert_eq!(after_dialogue(3047.75, 3102.81, &cues, &episode()), Some(3047.75));
        assert!(is_description("♪ la la ♪"));
        assert!(is_description("<i>(door slams)</i>"));
        assert!(!is_description("{\\an8}- Bye."));
        assert!(!is_description("[door slams]\nDo not leave me.\n[footsteps]"));
        assert!(is_description("- [door slams]\\N- (footsteps)"));
        assert!(is_description("\u{202b}[צעקות]"));
    }

    #[test]
    fn subtitle_formats() {
        let srt = "643\n00:51:40,350 --> 00:51:42,352\nПеревод\n\n644\n00:51:43,000 --> 00:51:44,000\n♪\n";
        assert_eq!(parse_cues(srt), vec![Cue { start: 3100.35, end: 3102.352 }]);
        let vtt = "00:01.000 --> 00:04.500 align:start\nHi\n";
        assert_eq!(parse_cues(vtt), vec![Cue { start: 1.0, end: 4.5 }]);
        let ass = "Dialogue: 0,0:50:38.99,0:50:41.04,Default,,0,0,0,,Text, with comma\nDialogue: 0,0:50:42.00,0:50:43.00,Default,,0,0,0,,[music]\n";
        assert_eq!(parse_cues(ass), vec![Cue { start: 3038.99, end: 3041.04 }]);
    }

    /// A season whose credits run over a picture, measured (seconds): the song
    /// matched in every pair of neighbours, and the picture found black only
    /// where a distributor's cast list followed it.
    #[test]
    fn the_song_and_the_black_after_it_are_one() {
        let song = |start, end| Some(Span { start, end });
        // The cast list right after the song: to the end.
        assert_eq!(combine(song(1327.0, 1416.3), song(1420.0, 1505.6), 1505.6), song(1327.0, 1505.6));
        // A short black tail the picture does not call credits: the song is
        // close enough to the end.
        assert_eq!(combine(song(1315.4, 1401.8), None, 1427.0), song(1315.4, 1427.0));
        // A scene after the song: the song alone, the black after the scene
        // left to the end screen.
        assert_eq!(combine(song(1225.4, 1311.7), None, 1427.3), song(1225.4, 1311.7));
        assert_eq!(combine(song(1225.4, 1311.7), song(1395.0, 1427.3), 1427.3), song(1225.4, 1311.7));
        // No song: the picture's answer, as before.
        assert_eq!(combine(None, song(3047.75, 3109.0), 3109.0), song(3047.75, 3109.0));
        assert_eq!(combine(None, None, 3109.0), None);
    }

    /// Real files by hand:
    /// `FP_CREDITS=… [FP_CREDITS_SUBS=…] [FP_CREDITS_NEXT=…] cargo test credits::tests::real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_file() {
        let Ok(path) = std::env::var("FP_CREDITS") else { return };
        let subs: Vec<String> = std::env::var("FP_CREDITS_SUBS").map(|s| vec![s]).unwrap_or_default();
        let next: Vec<String> = std::env::var("FP_CREDITS_NEXT").map(|s| vec![s]).unwrap_or_default();
        let t = Instant::now();
        let found = credits_find(path.clone(), subs, next).expect("credits_find");
        println!("{path}: {found:?} in {:.2} s", t.elapsed().as_secs_f64());
    }

    #[test]
    fn utf16_subtitles_are_read_by_their_mark() {
        let srt = "1\r\n00:50:00,000 --> 00:50:02,000\r\nHello\r\n";
        let le: Vec<u8> = [0xFF, 0xFE].into_iter().chain(srt.encode_utf16().flat_map(u16::to_le_bytes)).collect();
        let be: Vec<u8> = [0xFE, 0xFF].into_iter().chain(srt.encode_utf16().flat_map(u16::to_be_bytes)).collect();
        for bytes in [le, be] {
            let cues = parse_cues(&subtitle_text(&bytes).unwrap());
            assert_eq!(cues.len(), 1);
            assert!((cues[0].start - 3000.0).abs() < 1e-9);
        }
        // An odd trailing byte, and a lone surrogate.
        assert!(subtitle_text(&[0xFF, 0xFE, 0x31, 0x00, 0x32]).is_none());
        assert!(subtitle_text(&[0xFF, 0xFE, 0x00, 0xD8, 0x31, 0x00]).is_none());
    }

    #[test]
    fn an_unreadable_subtitle_file_is_not_silence() {
        assert!(external_cues("/nonexistent/episode.srt").is_none());
        assert_eq!(external_cues("memory://subtitle").map(|c| c.len()), Some(0));
    }
}
