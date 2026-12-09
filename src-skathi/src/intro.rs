//! Finding a series' opening without chapters (ROADMAP 46).
//!
//! What every episode of a season shares is its theme music, so the opening is
//! the longest stretch of sound the first minutes of this episode share with a
//! neighbour's. Both are fingerprinted with Chromaprint's algorithm
//! (`rusty-chromaprint`, a pure-Rust port, so nothing joins the bundled FFmpeg)
//! and the fingerprints are matched against each other.
//!
//! Measured on two episodes of one season (a 750 MB AVI and a 10 GB 2160p MKV):
//! 0.6–1.0 s of one core to fingerprint ten minutes of one file, under a
//! millisecond to match, 18 KB per fingerprint. The opening came back 2–3 s
//! from where the picture says it starts and up to ~10 s short at its end,
//! where a dub's voice-over over the title card no longer matches.
//!
//! **Only whole files.** A torrent's file is sparse while it downloads, and a
//! stretch that has not arrived reads back as zeros — a fingerprint of those is
//! garbage that still matches something. The caller hands over only files that
//! are complete (`torrent_local_path`, which the live session answers piece by piece).
//!
//! What it cannot do: a film, an episode with no neighbour, a cold open that
//! moves the theme, closing credits that change their music each episode.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use ffmpeg::format::sample::Type as SampleType;
use ffmpeg::format::Sample;
use ffmpeg_the_third as ffmpeg;
use rusty_chromaprint::{match_fingerprints, Configuration, Fingerprinter};
use serde::Serialize;

/// Chromaprint's own working rate; resampling to it is part of the algorithm.
const RATE: u32 = 11025;

/// How far into an episode an opening is looked for. Cold opens run five to
/// eight minutes in the series this was measured on; ten covers them and costs
/// a second.
const HEAD_SECONDS: f64 = 600.0;

/// An episode shorter than this is not searched for one: an opening of 20 s
/// inside a ten-minute short would be a large share of it, and a short's
/// neighbours share stings rather than openings.
const MIN_EPISODE_SECONDS: f64 = 15.0 * 60.0;

/// The shortest stretch called an opening. Matches below it are logos, stings
/// and silence — shared by every episode and not worth a button.
const MIN_INTRO_SECONDS: f64 = 20.0;

/// The longest. Anything longer shared at the start is not an opening — two
/// copies of one episode, a recap that repeats the previous episode.
const MAX_INTRO_SECONDS: f64 = 240.0;

/// Matched pieces this close are one opening broken by something that does not
/// match: a dub's voice-over, an episode title over the music.
const MERGE_GAP_SECONDS: f64 = 30.0;

/// ...as long as they keep the same alignment between the two episodes. A piece
/// that matches at a different offset is a different shared sound.
const SAME_OFFSET_SECONDS: f64 = 2.0;

/// Fingerprints kept, so going on to the next episode fingerprints one file.
const CACHE_ENTRIES: usize = 8;

/// The most one file's fingerprint may take. Ten minutes of sound decode in
/// about a second; a file that takes this long is one the demuxer is fighting
/// (a stream without timestamps, damage), and its fingerprint is not wanted at
/// that price.
const DEADLINE: std::time::Duration = std::time::Duration::from_secs(15);

/// The opening, in seconds of the file asked about.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Span {
    pub start: f64,
    pub end: f64,
}

/// One matched stretch, in seconds of each file.
#[derive(Debug, Clone, Copy)]
struct Piece {
    start1: f64,
    end1: f64,
    start2: f64,
}

impl Piece {
    fn offset(&self) -> f64 {
        self.start2 - self.start1
    }
}

struct Fingerprint {
    items: Vec<u32>,
    /// Where the first sample fingerprinted sits in the file, in seconds.
    start: f64,
}

type Key = (String, u64, Option<SystemTime>);

fn cache() -> &'static Mutex<HashMap<Key, Arc<Fingerprint>>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<Key, Arc<Fingerprint>>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The opening of `path`, found by comparing it with `neighbour` — another
/// episode of the same season. `None` when nothing long enough is shared.
pub fn intro_find(path: String, neighbour: String) -> Result<Option<Span>, String> {
    if path == neighbour {
        return Ok(None);
    }
    crate::thumbs::init();
    let _qos = crate::thumbs::background_qos_scoped();
    let config = Configuration::preset_test2();
    let a = fingerprint(&path, &config)?;
    let b = fingerprint(&neighbour, &config)?;
    let Some(a) = a else { return Ok(None) };
    let Some(b) = b else { return Ok(None) };
    let segments = match_fingerprints(&a.items, &b.items, &config).map_err(|e| format!("match: {e:?}"))?;
    let pieces: Vec<Piece> = segments
        .iter()
        .map(|s| Piece {
            start1: a.start + f64::from(s.start1(&config)),
            end1: a.start + f64::from(s.end1(&config)),
            start2: b.start + f64::from(s.start2(&config)),
        })
        .collect();
    Ok(intro_from_pieces(&pieces))
}

/// The longest piece, grown by its neighbours at the same alignment — or
/// nothing that passes for an opening.
fn intro_from_pieces(pieces: &[Piece]) -> Option<Span> {
    let longest = pieces
        .iter()
        .max_by(|x, y| (x.end1 - x.start1).total_cmp(&(y.end1 - y.start1)))?;
    let mut aligned: Vec<&Piece> = pieces
        .iter()
        .filter(|p| (p.offset() - longest.offset()).abs() <= SAME_OFFSET_SECONDS)
        .collect();
    aligned.sort_by(|x, y| x.start1.total_cmp(&y.start1));
    let mut span = Span { start: longest.start1, end: longest.end1 };
    // Outward from the longest piece in both directions, stopping at the first
    // gap too wide to be the same opening.
    let at = aligned.iter().position(|p| std::ptr::eq(*p, longest))?;
    for p in aligned[..at].iter().rev() {
        if span.start - p.end1 > MERGE_GAP_SECONDS {
            break;
        }
        span.start = span.start.min(p.start1);
    }
    for p in &aligned[at + 1..] {
        if p.start1 - span.end > MERGE_GAP_SECONDS {
            break;
        }
        span.end = span.end.max(p.end1);
    }
    let length = span.end - span.start;
    (MIN_INTRO_SECONDS..=MAX_INTRO_SECONDS).contains(&length).then_some(span)
}

/// The fingerprint of the first `HEAD_SECONDS` of the file's default audio,
/// from the cache when the file has not changed. `None` for a file too short
/// or without sound.
fn fingerprint(path: &str, config: &Configuration) -> Result<Option<Arc<Fingerprint>>, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    let key = (path.to_string(), meta.len(), meta.modified().ok());
    if let Some(hit) = cache().lock().map_err(|e| e.to_string())?.get(&key) {
        return Ok(Some(hit.clone()));
    }
    let Some(made) = decode(path, config)? else { return Ok(None) };
    let made = Arc::new(made);
    let mut cache = cache().lock().map_err(|e| e.to_string())?;
    if cache.len() >= CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(key, made.clone());
    Ok(Some(made))
}

fn decode(path: &str, config: &Configuration) -> Result<Option<Fingerprint>, String> {
    // Opening and probing count against the deadline too: FFmpeg asks the
    // callback while it reads, so a file it is fighting is abandoned wherever
    // the time runs out.
    let deadline = std::time::Instant::now() + DEADLINE;
    let mut ictx = ffmpeg::format::input_with_interrupt(path, move || std::time::Instant::now() >= deadline)
        .map_err(|e| format!("open: {e}"))?;
    if (ictx.duration() as f64 / 1_000_000.0) < MIN_EPISODE_SECONDS {
        return Ok(None);
    }
    let Some(stream) = ictx.streams().best(ffmpeg::media::Type::Audio) else { return Ok(None) };
    let index = stream.index();
    let tb = stream.time_base();
    let tb = f64::from(tb.numerator()) / f64::from(tb.denominator());
    // Times are counted from the start of the file (the container's start, in
    // AV_TIME_BASE units): a transport stream that begins at 900 s still has its
    // opening in its first ten minutes, and a sound track that starts 5 s after
    // the picture keeps those 5 s.
    // SAFETY: a plain field of the open context, read while `ictx` is alive.
    let file_start = unsafe { (*ictx.as_ptr()).start_time };
    let offset = if file_start == ffmpeg::ffi::AV_NOPTS_VALUE { 0.0 } else { file_start as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE) };
    let context = ffmpeg::codec::context::Context::from_parameters(stream.parameters()).map_err(|e| format!("codec: {e}"))?;
    let mut decoder = context.decoder().audio().map_err(|e| format!("decoder: {e}"))?;
    let mut resampler = ffmpeg::software::resampling::Context::get2(
        decoder.format(),
        decoder.ch_layout(),
        decoder.rate(),
        Sample::I16(SampleType::Packed),
        ffmpeg::ChannelLayout::MONO,
        RATE,
    )
    .map_err(|e| format!("resampler: {e}"))?;
    let mut printer = Fingerprinter::new(config);
    printer.start(RATE, 1).map_err(|e| format!("fingerprint: {e:?}"))?;
    let mut decoded = ffmpeg::frame::Audio::empty();
    let mut mono = ffmpeg::frame::Audio::empty();
    let mut first: Option<f64> = None;
    // Sound decoded so far, in seconds: the clock for frames without a
    // timestamp, so that a stream without any still stops at the limit.
    let mut heard = 0.0;
    'packets: for item in ictx.packets() {
        // The end of the file ends the iterator; an error here is a read that
        // failed or was cut short by the deadline, and a fingerprint of half
        // the opening must not be cached as the whole of it.
        let Ok((s, packet)) = item else { return Ok(None) };
        if std::time::Instant::now() >= deadline {
            return Ok(None);
        }
        if s.index() != index || decoder.send_packet(&packet).is_err() {
            continue;
        }
        while decoder.receive_frame(&mut decoded).is_ok() {
            let t = decoded.pts().map_or(heard, |pts| pts as f64 * tb - offset);
            if decoded.rate() > 0 {
                heard += decoded.samples() as f64 / f64::from(decoded.rate());
            }
            if t >= HEAD_SECONDS || heard >= HEAD_SECONDS * 2.0 {
                break 'packets;
            }
            first.get_or_insert(t.max(0.0));
            // A broken block is a gap in the fingerprint, not the end of it.
            if resampler.run(&decoded, &mut mono).is_err() {
                continue;
            }
            let samples = mono.samples();
            let bytes = mono.data(0);
            let count = samples.min(bytes.len() / 2);
            let pcm: Vec<i16> = bytes[..count * 2].as_chunks::<2>().0.iter().map(|b| i16::from_ne_bytes(*b)).collect();
            printer.consume(&pcm);
        }
    }
    // A demuxer may report a read the deadline cut short as the end of the
    // file, so the clock is asked once more before anything is cached.
    if std::time::Instant::now() >= deadline {
        return Ok(None);
    }
    printer.finish();
    let items = printer.fingerprint().to_vec();
    if items.is_empty() {
        return Ok(None);
    }
    Ok(Some(Fingerprint { items, start: first.unwrap_or(0.0) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(start1: f64, end1: f64, start2: f64) -> Piece {
        Piece { start1, end1, start2 }
    }

    /// What two episodes of one season gave: the theme matched whole from
    /// 5:34, and in three short pieces before it where a dub's voice-over talks
    /// over the music — all at the same 21 s offset.
    #[test]
    fn pieces_broken_by_a_voice_over_are_one_opening() {
        let pieces = [
            piece(299.50, 303.70, 320.54),
            piece(306.06, 308.41, 327.10),
            piece(311.01, 315.71, 332.06),
            piece(334.90, 393.47, 355.95),
        ];
        assert_eq!(intro_from_pieces(&pieces), Some(Span { start: 299.50, end: 393.47 }));
    }

    #[test]
    fn a_piece_at_another_alignment_is_not_joined() {
        let pieces = [piece(10.0, 14.0, 80.0), piece(30.0, 70.0, 50.0)];
        assert_eq!(intro_from_pieces(&pieces), Some(Span { start: 30.0, end: 70.0 }));
    }

    #[test]
    fn a_sting_is_not_an_opening() {
        assert_eq!(intro_from_pieces(&[piece(0.87, 2.35, 0.0)]), None);
        assert_eq!(intro_from_pieces(&[]), None);
    }

    #[test]
    fn a_whole_shared_head_is_not_an_opening() {
        assert_eq!(intro_from_pieces(&[piece(0.0, 590.0, 0.0)]), None);
    }

    /// Two real episodes of one season, by hand:
    /// `FP_INTRO_A=… FP_INTRO_B=… cargo test intro::tests::real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_episodes() {
        let (Ok(a), Ok(b)) = (std::env::var("FP_INTRO_A"), std::env::var("FP_INTRO_B")) else { return };
        for (x, y) in [(&a, &b), (&b, &a)] {
            let t = std::time::Instant::now();
            let found = intro_find(x.clone(), y.clone()).expect("intro_find");
            println!("{x}: {found:?} in {:.2} s", t.elapsed().as_secs_f64());
        }
    }
}
