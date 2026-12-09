//! A link opened by the preview core (ROADMAP-v2 V2-12, step 4): which sources are links, and which of
//! playback's options go with one.
//!
//! A link has no storyboard and no frame service (either would pull the stream a second time), so its
//! one preview is the core's frame under a resting cursor: the core opens what playback opened — the
//! stream a resolver gave (`stream-open-filename`), never the page's address, so yt-dlp is not run a
//! second time — with playback's own headers, cookies and proxy, and its usual still-picture options
//! (no read-ahead, no cache), so one rest is one seek and one request. It is not measured and has no
//! Auto verdict: a network's time is not the machine's.
//!
//! A torrent's loopback address is not a link: the core opens a torrent's file on disk, and only where
//! it has arrived, or the stream server would ask the swarm for a piece for a preview.

use std::ffi::CStr;

/// Playback's options a link's core is opened with, as playback has them for the file (a resolver sets
/// most of them file-locally). Read and set as nodes, so a header with a comma in it stays one header.
pub const CARRIED: [&CStr; 11] = [
    c"user-agent",
    c"referrer",
    c"http-header-fields",
    c"cookies",
    c"cookies-file",
    c"http-proxy",
    c"tls-verify",
    c"tls-ca-file",
    c"network-timeout",
    // A resolver's chunked requests, which a server may insist on: `request_size` for FFmpeg's HTTP,
    // `curl-max-request-size` for a libmpv built with curl (absent from one without: not carried).
    c"stream-lavf-o",
    c"curl-max-request-size",
];

/// Whether the preview core may open `path` as a link.
pub fn is_link(path: &str) -> bool {
    const SCHEMES: [&str; 2] = ["http", "https"];
    let Some((scheme, rest)) = path.trim_start().split_once("://") else { return false };
    SCHEMES.iter().any(|k| scheme.eq_ignore_ascii_case(k)) && !is_torrent_loopback(rest)
}

/// `127.0.0.1:<port>/t/<info hash>/<index>`: the torrent stream server (source.ts `parseTorrentUrl`).
fn is_torrent_loopback(rest: &str) -> bool {
    let Some((host, path)) = rest.split_once('/') else { return false };
    let Some(port) = host.strip_prefix("127.0.0.1:") else { return false };
    if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let mut parts = path.split('/');
    parts.next() == Some("t")
        && parts.next().is_some_and(|h| h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        && parts.next().is_some_and(|i| !i.is_empty() && i.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_told_from_files_and_torrents() {
        assert!(is_link("https://example.com/v.mp4"));
        assert!(is_link("HTTP://example.com/watch?v=1"));
        assert!(is_link("http://127.0.0.1:8000/film.mkv"));
        assert!(!is_link("/Users/someone/film.mkv"));
        assert!(!is_link("C:\\films\\film.mkv"));
        assert!(!is_link("rtmp://example.com/live"));
        assert!(!is_link("magnet:?xt=urn:btih:abc"));
        let hash = "a".repeat(40);
        assert!(!is_link(&format!("http://127.0.0.1:5000/t/{hash}/0/ep.mkv")));
        assert!(!is_link(&format!("http://127.0.0.1:5000/t/{hash}/3")));
        assert!(is_link(&format!("http://127.0.0.1:5000/x/{hash}/0")));
    }
}
