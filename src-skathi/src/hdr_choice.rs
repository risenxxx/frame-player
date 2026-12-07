//! The viewer's "HDR output" choice (Settings, Video), on either system.
//!
//! In version 2 mpv draws through the render API, where `target-colorspace-hint` does nothing: the
//! host itself puts an HDR file on screen as HDR whenever the display can show it (Windows: the HDR10
//! swap chain of the layer routes; macOS: PQ into a BT.2100 EDR layer). The page's row still writes
//! that option, in mpv.conf and live with `set`, so the option stays the one place the choice is kept,
//! and the hosts' control threads read it: `no` is SDR (an HDR file is tone-mapped by mpv to SDR and
//! drawn into an 8-bit sRGB target, on an HDR display too), anything else (`auto`, `yes`) is Auto.
//! The page starts mpv with `auto`, so mpv's own default for the option does not decide it.
//!
//! One flag, written by a control thread and read by the render thread (Windows `layer_hdr`) and by
//! whoever asks whether HDR output is chosen.

use std::sync::atomic::{AtomicBool, Ordering};

static SDR: AtomicBool = AtomicBool::new(false);

/// Whether the viewer chose SDR output.
pub fn sdr() -> bool {
    SDR.load(Ordering::Relaxed)
}

/// What mpv's `target-colorspace-hint` says (`None`: not read): `Some(true)` for SDR output.
pub fn parse(hint: Option<&str>) -> Option<bool> {
    hint.filter(|h| !h.is_empty()).map(|h| h == "no")
}

/// Takes a choice read with `parse`; returns it when it changed, and logs it. Windows stores it before
/// it moves mpv's target, and shows the new chain only once that target has settled (`TARGET_KIND` in
/// windows/mpv.rs); macOS moves the target first and then its own flag for the layer's format.
pub fn store(sdr: bool) -> Option<bool> {
    if SDR.swap(sdr, Ordering::Relaxed) == sdr {
        return None;
    }
    eprintln!("[fpui hdr] output choice: {}", if sdr { "SDR (tone-mapped, 8-bit sRGB)" } else { "Auto (HDR where the display is in HDR)" });
    Some(sdr)
}

/// The choice mpv is started with (the last `target-colorspace-hint` of its options; none is Auto), taken
/// before any thread draws, so that a start with SDR chosen never makes an HDR target first. Logged.
pub fn start<'a>(options: impl DoubleEndedIterator<Item = (&'a str, &'a str)>) {
    let hint = options.rev().find(|(k, _)| *k == "target-colorspace-hint").map(|(_, v)| v);
    let sdr = parse(hint).unwrap_or(false);
    SDR.store(sdr, Ordering::Relaxed);
    eprintln!("[fpui hdr] output choice at start: {}", if sdr { "SDR (tone-mapped, 8-bit sRGB)" } else { "Auto (HDR where the display is in HDR)" });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_no_is_sdr() {
        assert_eq!(parse(None), None);
        assert_eq!(parse(Some("")), None);
        assert_eq!(parse(Some("auto")), Some(false));
        assert_eq!(parse(Some("yes")), Some(false));
        assert_eq!(parse(Some("no")), Some(true));
        assert_eq!(store(false), None);
        assert_eq!(store(true), Some(true));
        assert!(sdr());
        assert_eq!(store(true), None);
        assert_eq!(store(false), Some(false));
        assert!(!sdr());
        start([("target-colorspace-hint", "auto"), ("vo", "libmpv"), ("target-colorspace-hint", "no")].into_iter());
        assert!(sdr());
        start([("vo", "libmpv")].into_iter());
        assert!(!sdr());
    }
}
