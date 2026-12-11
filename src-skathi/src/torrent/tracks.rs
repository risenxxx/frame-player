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

/// Only a file of a torrent this player serves itself: the page names the URL, and this must not
/// become a way to have FFmpeg fetch an arbitrary address.
fn is_stream_url(url: &str) -> bool {
    url.strip_prefix("http://127.0.0.1:")
        .and_then(|rest| rest.split_once('/'))
        .is_some_and(|(port, path)| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) && path.starts_with("t/"))
}

/// The streams of the torrent file at `url` (a `TorrentFile.url`). Blocking; minutes at worst are
/// cut to `DEADLINE`.
pub fn probe_tracks(url: &str) -> Result<Tracks, String> {
    if !is_stream_url(url) {
        return Err("not a torrent stream".into());
    }
    crate::thumbs::init();
    let deadline = Instant::now() + DEADLINE;
    let ictx = ffmpeg::format::input_with_interrupt(url, move || Instant::now() >= deadline).map_err(|e| {
        if Instant::now() >= deadline { "timeout".to_string() } else { format!("unreadable: {e}") }
    })?;
    Ok(describe(&ictx))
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
        assert!(is_stream_url("http://127.0.0.1:53211/t/0123abcd/0/Film.mkv"));
        assert!(!is_stream_url("http://127.0.0.1:53211/other/0/Film.mkv"));
        assert!(!is_stream_url("http://127.0.0.1:/t/x/0/a.mkv"));
        assert!(!is_stream_url("http://127.0.0.1:80x/t/x/0/a.mkv"));
        assert!(!is_stream_url("http://example.com:8080/t/x/0/a.mkv"));
        assert!(!is_stream_url("https://127.0.0.1:53211/t/x/0/a.mkv"));
        assert!(!is_stream_url("file:///etc/passwd"));
    }
}
