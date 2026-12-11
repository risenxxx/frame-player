//! What a release's main file carries, for the catalog's "Tracks" button: its audio and subtitle
//! streams, and the picture's codec and size, read through the loopback server the way mpv would
//! read the file.
//!
//! Only the container's own description is wanted, so FFmpeg is asked for nothing past its open: the
//! header (Matroska's Tracks, MP4's moov) names every stream with its codec, language and title, and
//! the short probe after it fills in what a header can leave out, such as a stream's channel count.
//! The server turns those reads into piece priority, so the swarm is asked for the head of the file,
//! and the tail as well when an MP4 keeps its index at the end; the page holds the torrent for no
//! longer than this call takes (`lib/torrent/probe.svelte.ts`), and the reconciler pauses it after.
//!
//! **The deadline is the point.** A piece no peer has stalls a read for ever, and FFmpeg asks its
//! interrupt callback while it opens and probes, so one clock bounds the whole call wherever it runs
//! out (`credits.rs` has the same for a file with holes).

use std::time::{Duration, Instant};

use ffmpeg_the_third as ffmpeg;
use serde::Serialize;

/// How long the swarm gets to hand over the header. A well-seeded release answers in a few seconds;
/// past this the release is not one that would play either.
const DEADLINE: Duration = Duration::from_secs(60);

/// One audio or subtitle stream as the container describes it.
#[derive(Debug, Default, Serialize)]
pub struct Track {
    /// FFmpeg's short codec name (`aac`, `eac3`, `subrip`, `hdmv_pgs_subtitle`…).
    pub codec: String,
    /// Audio only; 0 where the file does not say.
    pub channels: u32,
    /// The stream's `language` tag as written (`rus`, `eng`, `und`…), or nothing.
    pub language: Option<String>,
    /// The stream's `title` tag: where a release names its voice-over ("MVO LostFilm").
    pub title: Option<String>,
    pub default: bool,
    pub forced: bool,
    /// Subtitles for the deaf and hard of hearing.
    pub sdh: bool,
    pub commentary: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Picture {
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub hdr: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Tracks {
    pub video: Option<Picture>,
    pub audio: Vec<Track>,
    pub subtitles: Vec<Track>,
}

/// Only a file of a torrent this player serves itself, on the port its server listens on now: the
/// page names the URL, and this must not become a way to have FFmpeg fetch another address — not
/// even another service on this machine.
fn is_stream_url(url: &str, port: u16) -> bool {
    url.strip_prefix("http://127.0.0.1:")
        .and_then(|rest| rest.split_once('/'))
        .is_some_and(|(p, path)| p.parse::<u16>().ok() == Some(port) && !p.starts_with('0') && path.starts_with("t/"))
}

/// What FFmpeg may use to read the file. **The URL is ours; what the file says is the release's.**
/// A "video" that is really a playlist (HLS, DASH, concat) would have FFmpeg open the addresses it
/// lists, straight from this machine, past the torrent session's proxy and route, on a click that
/// was only a look. So the protocols are the loopback server's own and the demuxers are the
/// containers a release's video comes in; anything else fails as unreadable.
const PROTOCOLS: &str = "http,tcp";
const FORMATS: &str = "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpegts,mpeg,flv,asf,ogg";

/// The streams of the torrent file at `url` (a `TorrentFile.url`), served by the stream server on
/// `port`. Blocking; minutes at worst are cut to `DEADLINE`.
pub fn probe_tracks(url: &str, port: u16) -> Result<Tracks, String> {
    if !is_stream_url(url, port) {
        return Err("not a torrent stream".into());
    }
    crate::thumbs::init();
    let deadline = Instant::now() + DEADLINE;
    let ictx = open(url, deadline).map_err(|e| {
        if Instant::now() >= deadline { "timeout".to_string() } else { format!("unreadable: {e}") }
    })?;
    Ok(describe(&ictx))
}

/// `avformat_open_input` + `avformat_find_stream_info` with both an interrupt callback and options,
/// which ffmpeg-the-third offers only one at a time (`input_with_interrupt`, `input_with_dictionary`).
fn open(url: &str, deadline: Instant) -> Result<ffmpeg::format::context::Input, ffmpeg::Error> {
    use ffmpeg::ffi;
    use std::ffi::{c_int, c_void, CString};

    unsafe extern "C" fn past(opaque: *mut c_void) -> c_int {
        // SAFETY: `opaque` is the `Instant` below, which outlives the context's use of it: the
        // callback is cleared before `open` returns.
        c_int::from(Instant::now() >= unsafe { *(opaque as *const Instant) })
    }

    let path = CString::new(url).map_err(|_| ffmpeg::Error::InvalidData)?;
    let mut options: ffmpeg::Dictionary = [("protocol_whitelist", PROTOCOLS), ("format_whitelist", FORMATS)].into_iter().collect();
    let deadline = Box::new(deadline);
    // SAFETY: the plain FFmpeg open sequence; every failure path frees what it allocated, and the
    // callback's `opaque` is reset before the box holding it is dropped.
    unsafe {
        let mut ps = ffi::avformat_alloc_context();
        if ps.is_null() {
            return Err(ffmpeg::Error::Unknown);
        }
        (*ps).interrupt_callback = ffi::AVIOInterruptCB {
            callback: Some(past),
            opaque: &*deadline as *const Instant as *mut c_void,
        };
        // What FFmpeg did not take stays in `options`, freed with it.
        let opened = ffi::avformat_open_input(&mut ps, path.as_ptr(), std::ptr::null(), options.as_mut_ptr());
        if opened < 0 {
            // `avformat_open_input` frees the context on failure.
            return Err(ffmpeg::Error::from(opened));
        }
        let found = ffi::avformat_find_stream_info(ps, std::ptr::null_mut());
        // The deadline box goes with this function; nothing may call back into it afterwards.
        (*ps).interrupt_callback = ffi::AVIOInterruptCB { callback: None, opaque: std::ptr::null_mut() };
        if found < 0 {
            ffi::avformat_close_input(&mut ps);
            return Err(ffmpeg::Error::from(found));
        }
        Ok(ffmpeg::format::context::Input::wrap(ps))
    }
}

fn describe(ictx: &ffmpeg::format::context::Input) -> Tracks {
    use ffmpeg::format::stream::Disposition;
    use ffmpeg::media::Type;
    let mut tracks = Tracks::default();
    for s in ictx.streams() {
        let par = s.parameters();
        let disposition = s.disposition();
        let codec = par.id().name().to_string();
        match par.medium() {
            Type::Video if tracks.video.is_none() && !disposition.contains(Disposition::ATTACHED_PIC) => {
                // SAFETY: the stream's codec parameters, alive while `s` borrows the context.
                let (width, height, hdr) = unsafe {
                    let p = par.as_ptr();
                    if p.is_null() {
                        (0, 0, false)
                    } else {
                        use ffmpeg::ffi::AVColorTransferCharacteristic as Trc;
                        ((*p).width.max(0) as u32, (*p).height.max(0) as u32, matches!((*p).color_trc, Trc::SMPTE2084 | Trc::ARIB_STD_B67))
                    }
                };
                tracks.video = Some(Picture { codec, width, height, hdr });
            }
            kind @ (Type::Audio | Type::Subtitle) => {
                let tags = s.metadata();
                let tag = |key: &str| tags.get(key).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
                let channels = if kind == Type::Audio {
                    // SAFETY: as above.
                    unsafe {
                        let p = par.as_ptr();
                        if p.is_null() { 0 } else { (*p).ch_layout.nb_channels.max(0) as u32 }
                    }
                } else {
                    0
                };
                let track = Track {
                    codec,
                    channels,
                    language: tag("language"),
                    title: tag("title"),
                    default: disposition.contains(Disposition::DEFAULT),
                    forced: disposition.contains(Disposition::FORCED),
                    sdh: disposition.contains(Disposition::HEARING_IMPAIRED),
                    commentary: disposition.contains(Disposition::COMMENT),
                };
                if kind == Type::Audio { tracks.audio.push(track) } else { tracks.subtitles.push(track) }
            }
            _ => {}
        }
    }
    tracks
}

#[cfg(test)]
mod unit {
    use super::is_stream_url;

    #[test]
    fn only_the_players_own_stream_urls() {
        let port = 53211;
        assert!(is_stream_url("http://127.0.0.1:53211/t/0123abcd/0/Film.mkv", port));
        assert!(!is_stream_url("http://127.0.0.1:53212/t/0123abcd/0/Film.mkv", port));
        assert!(!is_stream_url("http://127.0.0.1:053211/t/0123abcd/0/Film.mkv", port));
        assert!(!is_stream_url("http://127.0.0.1:53211/other/0/Film.mkv", port));
        assert!(!is_stream_url("http://127.0.0.1:/t/x/0/a.mkv", port));
        assert!(!is_stream_url("http://127.0.0.1:80x/t/x/0/a.mkv", port));
        assert!(!is_stream_url("http://example.com:53211/t/x/0/a.mkv", port));
        assert!(!is_stream_url("https://127.0.0.1:53211/t/x/0/a.mkv", port));
        assert!(!is_stream_url("file:///etc/passwd", port));
    }
}
