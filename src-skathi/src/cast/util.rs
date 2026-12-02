//! Version 2's own. Three small functions the casting code takes from the torrent code in version 1
//! (`torrent/http.rs`, `torrent/storage.rs`), which version 2 does not have: they are copied here, and
//! a fix both players need is made in both.

/// Percent-encode everything that is not unreserved: one file name for one URL.
pub(crate) fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// `Some(Some((start, end_inclusive)))` for a usable range, `Some(None)` for one that is present but
/// unsatisfiable, `None` for a header we do not understand (which is served as the whole file, per
/// RFC 9110). Only the single-range `bytes=` form: that is what a receiver sends, and a multipart
/// response to a media player would be answering a question nobody asked.
pub(crate) fn parse_range(value: &str, total: u64) -> Option<Option<(u64, u64)>> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start, end) = spec.split_once('-')?;
    let (start, end) = (start.trim(), end.trim());

    // A suffix range ("last N bytes"): a player reads a trailing index with it.
    if start.is_empty() {
        let n: u64 = end.parse().ok()?;
        if n == 0 || total == 0 {
            return Some(None);
        }
        let n = n.min(total);
        return Some(Some((total - n, total - 1)));
    }

    let start: u64 = start.parse().ok()?;
    if start >= total {
        return Some(None);
    }
    let end = if end.is_empty() { total - 1 } else { end.parse::<u64>().ok()?.min(total - 1) };
    if end < start {
        return Some(None);
    }
    Some(Some((start, end)))
}

#[cfg(unix)]
fn file_disk_size(meta: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt as _;
    meta.blocks().saturating_mul(512)
}

#[cfg(not(unix))]
fn file_disk_size(meta: &std::fs::Metadata) -> u64 {
    meta.len()
}

/// Bytes on disk under a path. A symlink is measured as the link and never followed: one pointing out
/// of the cache would be counted as ours, and a cycle would not end.
pub(crate) fn dir_size(path: &std::path::Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return file_disk_size(&meta);
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    entries.flatten().map(|e| dir_size(&e.path())).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some(Some((0, 99))));
        assert_eq!(parse_range("bytes=900-", 1000), Some(Some((900, 999))));
        assert_eq!(parse_range("bytes=-100", 1000), Some(Some((900, 999))));
        assert_eq!(parse_range("bytes=990-5000", 1000), Some(Some((990, 999))));
        assert_eq!(parse_range("bytes=1000-", 1000), Some(None));
        assert_eq!(parse_range("bytes=5-2", 1000), Some(None));
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
    }

    #[test]
    fn a_name_in_a_url_cannot_add_a_path_or_a_header() {
        assert_eq!(urlencode("a b/c?.mkv"), "a%20b%2Fc%3F.mkv");
        assert_eq!(urlencode("x\r\nHost: y"), "x%0D%0AHost%3A%20y");
        assert_eq!(urlencode("фильм.mp4"), "%D1%84%D0%B8%D0%BB%D1%8C%D0%BC.mp4");
    }
}
