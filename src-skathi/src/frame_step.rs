//! Version 2's own copy. It began as version 1's `src-tauri/src/frame_step.rs`; the two are
//! maintained separately since, and a fix both players need is made in both files. What differs:
//! no Tauri — the probe is a plain blocking function, run by `#[task]` on Skathi's pool from
//! `macos/app.rs` and `windows/app.rs`; and `group_at` seeks again from further back when the
//! demuxer lands past the position (its comment says why), which version 1's does not yet.
//!
//! What the frame stepper needs to know before it lets mpv decode backward.
//!
//! Stepping back by one frame through mpv's own `frame-back-step` is an exact
//! seek: decode from the keyframe before the target up to it. On a file whose
//! keyframes are seconds apart that costs a second or more *per press*. mpv's
//! backward playback (`play-direction=backward`) does the same decode once and
//! keeps every frame of the group, so the presses after it are one frame
//! period each — at the price of holding a whole group of pictures, decoded,
//! in memory. That price is the question this module answers: how long the
//! groups around a position are, and how much memory this machine has.
//!
//! Only packets are read — the container's index and the key flags — never a
//! frame decoded, so a probe is a few milliseconds on a local file. See the
//! frame-stepping line in docs/rules/mpv-playback.md.

use ffmpeg::media;
use ffmpeg_the_third as ffmpeg;

/// Stop reading after this much of the file past the position: a group longer
/// than this is not one backward playback should hold anyway.
const MAX_SCAN_SECS: f64 = 120.0;
/// …and after this many packets of any stream, for a stream with broken
/// timestamps (a packet without one, or another stream's, counts all the same).
const MAX_SCAN_PACKETS: usize = 50_000;
const PTS_EPS: f64 = 0.0005;
/// `group_from`'s answer when the demuxer put it past the position.
const LANDED_AFTER: &str = "seek landed after the position";
/// `group_from`'s answer when the next keyframe lies past what may be read.
const PAST_BOUND: &str = "the group runs past what has arrived";
/// `group_from`'s answer when a scan limit ended it before the next keyframe.
const SCAN_LIMIT: &str = "the group runs past the scan's limit";

#[derive(serde::Serialize, Debug)]
pub struct GopProbe {
    /// The keyframe at or before the position, in seconds of the file.
    start: f64,
    /// The keyframe after it, if the file has one.
    next: Option<f64>,
    /// The keyframe before `start`: stepping back crosses into that group, and
    /// mpv starts decoding it as soon as the current one is handed over.
    prev: Option<f64>,
    /// The longest of the groups measured, in seconds.
    longest: f64,
    /// Physical memory, in bytes; 0 when the system would not say.
    ram: u64,
}

struct Probe {
    ictx: ffmpeg::format::context::Input,
    stream_index: usize,
    time_base: f64,
    start_offset: f64,
    /// The bytes of the file that may be read, `[lo, hi)`: a torrent still
    /// downloading is sparse and a hole reads back as zeros, not as an error,
    /// so the caller names the stretch that has arrived and a packet whose
    /// bytes lie outside it ends the scan as an error. Bytes, not seconds:
    /// the map of what has arrived is of bytes, and time only estimates them
    /// on a file of varying bitrate. Unbounded for a file that is all there.
    /// The container's header and index are read by `open` regardless: mpv
    /// has read them already to play the file, so they have arrived.
    bytes: Option<(i64, i64)>,
    max_packets: usize,
}

impl Probe {
    fn open(path: &str, bytes: Option<(i64, i64)>) -> Result<Self, String> {
        let ictx = ffmpeg::format::input(path).map_err(|e| format!("open: {e}"))?;
        let stream = ictx
            .streams()
            .best(media::Type::Video)
            .ok_or("no video stream")?;
        let stream_index = stream.index();
        let tb = stream.time_base();
        let time_base = tb.numerator() as f64 / tb.denominator() as f64;
        let st = stream.start_time();
        let start_offset = if st == i64::MIN { 0.0 } else { st as f64 * time_base };
        Ok(Probe { ictx, stream_index, time_base, start_offset, bytes, max_packets: MAX_SCAN_PACKETS })
    }

    /// The keyframe at or before `t` and the one after it.
    ///
    /// A container may seek by decoding time, which runs ahead of the
    /// presentation time by the reorder delay wherever there are B-frames: in
    /// an MP4 a keyframe shown at 10.000 is decoded at 9.967, so a seek to
    /// 9.999 lands *on* it and nothing read says where the group containing
    /// 9.999 begins. That was the probe for the previous group every time (it
    /// asks for a millisecond before a keyframe), measured on H.264 and HEVC
    /// with B-frames: `prev` never found. So a seek that lands past the
    /// position is made again from further back; the scan keeps the last
    /// keyframe at or before the position, so starting earlier costs packets
    /// read, not the answer.
    fn group_at(&mut self, t: f64) -> Result<(f64, Option<f64>), String> {
        let mut last = Err(String::new());
        for back in [0.0, 1.0, 5.0, 30.0] {
            // A seek that lands before what may be read ends with PAST_BOUND,
            // and so ends the retries.
            let from = t - back;
            last = self.group_from(t, from);
            match &last {
                Err(e) if e == LANDED_AFTER && from > 0.0 => continue,
                _ => break,
            }
        }
        last
    }

    /// `group_at`, reading from a seek to `from` (at or before `t`).
    fn group_from(&mut self, t: f64, from: f64) -> Result<(f64, Option<f64>), String> {
        let ts = ((from + self.start_offset).max(0.0) * ffmpeg::ffi::AV_TIME_BASE as f64) as i64;
        // ..=ts (inclusive!): see gotcha 2 in CLAUDE.md.
        self.ictx.seek(ts, ..=ts).map_err(|e| format!("seek: {e}"))?;
        let mut start: Option<f64> = None;
        let mut read = 0usize;
        for res in self.ictx.packets() {
            // A read error is an answer, not the end of the file: a scan cut
            // short would report the last group as running to the position.
            let (stream, packet) = res.map_err(|e| format!("read: {e}"))?;
            read += 1;
            if read > self.max_packets {
                // The group's length is not known: an error, never a short answer.
                return Err(SCAN_LIMIT.into());
            }
            if let Some((lo, hi)) = self.bytes {
                // Every stream's packets: bytes are bytes. One with no position
                // cannot be shown to lie inside, so it does not. The demuxer
                // reads a little ahead of the packet it hands out; the caller's
                // band is narrowed by a margin far wider than that buffer.
                let at = packet.position() as i64;
                if at < lo || at < 0 || at + packet.size() as i64 > hi {
                    return Err(PAST_BOUND.into());
                }
            }
            if stream.index() != self.stream_index {
                continue;
            }
            let Some(raw) = packet.pts().or(packet.dts()) else { continue };
            let at = raw as f64 * self.time_base - self.start_offset;
            if packet.is_key() {
                if at <= t + PTS_EPS {
                    start = Some(at);
                } else if start.is_some() {
                    return Ok((start.unwrap_or(0.0), Some(at)));
                } else {
                    // The demuxer landed past the position: nothing here says
                    // where the group containing it begins.
                    return Err(LANDED_AFTER.into());
                }
            }
            if at > t + MAX_SCAN_SECS {
                return Err(SCAN_LIMIT.into());
            }
        }
        // The end of the file: the last group runs to it, and has no next keyframe.
        start.map(|s| (s, None)).ok_or_else(|| "no keyframe found".into())
    }
}

fn probe(path: &str, pos: f64, bytes: Option<(i64, i64)>) -> Result<GopProbe, String> {
    probe_with(Probe::open(path, bytes)?, pos)
}

fn probe_with(mut p: Probe, pos: f64) -> Result<GopProbe, String> {
    let (start, next) = p.group_at(pos)?;
    // Backing off by a millisecond is enough when the demuxer seeks exactly; a
    // container whose index is coarse can land on `start` again, which only
    // means the previous group stays unknown — the frontend's landing check is
    // what catches a group longer than the budget it was given.
    let prev = if start > 0.01 {
        p.group_at(start - 0.001).ok().map(|(s, _)| s).filter(|s| *s < start - PTS_EPS)
    } else {
        None
    };
    let mut longest = 0.0f64;
    if let Some(n) = next {
        longest = longest.max(n - start);
    }
    if let Some(pv) = prev {
        longest = longest.max(start - pv);
    }
    if longest <= 0.0 {
        // Only one keyframe found (the last group of a file, or a file with a
        // single one): the group runs at least to the position.
        longest = (pos - start).max(0.0);
    }
    Ok(GopProbe { start, next, prev, longest, ram: physical_memory() })
}

/// Blocking: reads the container's packets. Called from a `#[task]`.
///
/// `within`: the stretch that has arrived on disk, as fractions of the file's
/// bytes (a torrent still downloading); `None` for a file that is all there.
/// A torrent's file has its whole length from the start (`set_len`), so the
/// fractions of the map are fractions of this length.
pub fn frame_step_probe(path: String, pos: f64, within: Option<(f64, f64)>) -> Result<GopProbe, String> {
    let bytes = match within {
        None => None,
        Some((a, b)) => {
            let len = std::fs::metadata(&path).map_err(|e| format!("size: {e}"))?.len() as f64;
            Some(((a.max(0.0) * len).ceil() as i64, (b.min(1.0) * len).floor() as i64))
        }
    };
    probe(&path, pos, bytes)
}

#[cfg(target_os = "macos")]
fn physical_memory() -> u64 {
    let mut value: u64 = 0;
    let mut size = std::mem::size_of::<u64>();
    let name = c"hw.memsize";
    // SAFETY: `value` is a u64 and `size` says so; sysctl writes at most that.
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            &mut value as *mut u64 as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc == 0 { value } else { 0 }
}

#[cfg(windows)]
fn physical_memory() -> u64 {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    // SAFETY: a struct of integers, for which all zeroes is a valid value.
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    // SAFETY: a local struct for the call to fill, with `dwLength` set to its
    // size first, as the call requires.
    if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
        status.ullTotalPhys
    } else {
        0
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn physical_memory() -> u64 {
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// FP_TEST_VIDEO=<path> cargo test --lib frame_step_probe_smoke -- --nocapture
    #[test]
    fn frame_step_probe_smoke() {
        let Ok(path) = std::env::var("FP_TEST_VIDEO") else {
            return;
        };
        let _ = ffmpeg::init();
        for pos in [0.5, 12.3, 30.0, 34.9] {
            let g = probe(&path, pos, None).expect("probe");
            println!("pos {pos}: {g:?}");
            assert!(g.start <= pos + PTS_EPS, "the group must begin at or before the position");
            if let Some(n) = g.next {
                assert!(n > pos, "the next keyframe must lie after the position");
            }
            assert!(g.longest > 0.0);
            // Past the first group there is a group before it to find — and with
            // B-frames a seek a millisecond before a keyframe lands on it.
            if g.start > 0.01 {
                assert!(g.prev.is_some_and(|p| p < g.start), "the previous keyframe must be found");
            }
        }
        // Bounded to an arrived stretch that ends before the next keyframe:
        // no answer rather than a short one.
        // Bounded to bytes that end long before the position: no answer
        // rather than a short one.
        let len = std::fs::metadata(&path).expect("size").len() as i64;
        // Every byte arrived: the same answer as no bound at all.
        let whole = probe(&path, 34.9, None).expect("probe");
        let bounded = probe(&path, 34.9, Some((0, len))).expect("bounded probe");
        assert_eq!((bounded.start, bounded.next, bounded.prev), (whole.start, whole.next, whole.prev));
        let cut = probe(&path, 12.3, Some((0, len / 100)));
        assert_eq!(cut.err().as_deref(), Some(PAST_BOUND));
        // A scan limit reached before the next keyframe is no answer either.
        let mut tight = Probe::open(&path, None).expect("open");
        tight.max_packets = 3;
        let short = probe_with(tight, 12.3);
        assert_eq!(short.err().as_deref(), Some(SCAN_LIMIT));
        assert!(physical_memory() > 0, "this platform reports its memory");
    }
}
