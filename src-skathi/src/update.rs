//! The update: where an installed copy looks for a newer release, why it believes what it finds, and
//! the check → download → restart the page drives (`native:mpv`'s `update*` calls,
//! `app/src/host/updater.ts`). The platform halves (`{macos,windows}/velo.rs`) start Velopack, log,
//! and close the windows before the swap.
//!
//! **The feed.** Velopack's own `releases.<channel>.json`, one folder per platform under
//! [`FEED_BASE`] (`osx-arm64/`, `win-x64/`), the channel `<platform>-stable`. Velopack checks every
//! package it downloads against that feed's SHA-256 and size, so whoever can write the feed can
//! ship code. **The feed is therefore signed**: `releases.<channel>.json.sig` beside it holds an
//! ed25519 signature, in hex, over [`signed_message`] (a fixed prefix, the channel and the file's
//! bytes, so a feed of one platform cannot be served as another's). The public keys are
//! `../update-keys.txt`, compiled in; `scripts/feed-sign.mjs` writes the signature in CI and checks it
//! against the same file. [`SignedHttpSource`] fetches both files, verifies, and only then hands the
//! feed to Velopack; a feed that names a file outside its folder is refused as well (velopack#1135).
//!
//! **The packages come from the GitHub release first.** The feed and its signature are a few
//! kilobytes; a package is tens of megabytes, and some networks cut every long transfer from the
//! bucket's host while letting short ones through — the check found the update and the download
//! never finished. So a copy reading the built-in feed asks [`RELEASES_BASE`]`/v<version>/<file>`
//! for each package (the release workflow attaches them to the version's pre-release) and falls
//! back to the bucket when that fails. The host is not a question of trust: every attempt is held
//! to the signed feed's size and SHA-256 ([`matches_feed`]) before the next one is tried, and
//! Velopack checks the file again after.
//!
//! **Overrides**, for tests: `FPUI_UPDATE_FEED` names another feed (an http(s) URL, verified the
//! same way, or a local folder, which is not: whoever sets the variable owns the process anyway), and
//! `FPUI_UPDATE_KEY` another public key (hex) for a throwaway feed signed with a throwaway key.

use std::path::Path;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use velopack::bundle::Manifest;
use velopack::sources::{FileSource, HttpSource, UpdateSource};
use velopack::{Error, HttpOptions, UpdateCheck, UpdateInfo, UpdateManager, VelopackAsset, VelopackAssetFeed};

/// Where installed copies look, without the platform's folder. The bucket's public address
/// (docs/v2-beta-release.md, "Hosting").
pub const FEED_BASE: &str = "https://updates-v2.frameplayer.app";

/// Where each version's packages are attached as release assets, by tag (`v<version>`).
pub const RELEASES_BASE: &str = "https://github.com/risenxxx/frame-player/releases/download";

/// The platform's folder in the bucket, and the first half of its channel name.
pub const PLATFORM: &str = if cfg!(target_os = "macos") { "osx-arm64" } else { "win-x64" };

/// The public keys a feed may be signed with: `../update-keys.txt`, one 32-byte key in hex per line.
const KEYS: &str = include_str!("../update-keys.txt");

/// What the signature covers before the feed's own bytes.
const DOMAIN: &[u8] = b"FramePlayer2 feed v1\n";

/// A feed is small (a few hundred bytes per release); anything larger is not ours.
const FEED_LIMIT: u64 = 1 << 20;

/// The feed this copy reads: the variable's when it is set and not empty, else the built-in one for
/// an installed copy, else none (a development build has nothing to update).
pub fn feed_url(env: Option<&str>, installed: bool) -> Option<String> {
    match env.map(str::trim) {
        Some(v) if !v.is_empty() => Some(v.to_string()),
        _ if installed => Some(format!("{FEED_BASE}/{PLATFORM}")),
        _ => None,
    }
}

/// The keys of `text` (`update-keys.txt`'s format): blank lines and `#` comments skipped, anything
/// else must be 64 hex digits.
pub fn parse_keys(text: &str) -> Result<Vec<[u8; 32]>, String> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| {
            let bytes = hex(l).ok_or_else(|| format!("not a key: {l:?}"))?;
            <[u8; 32]>::try_from(bytes.as_slice()).map_err(|_| format!("a key is 32 bytes, not {}: {l:?}", bytes.len()))
        })
        .collect()
}

fn hex(s: &str) -> Option<Vec<u8>> {
    let s = s.trim();
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

/// The keys this copy trusts: `FPUI_UPDATE_KEY` alone when it is set, else the compiled-in ones.
fn trusted_keys() -> Result<Vec<[u8; 32]>, String> {
    match std::env::var("FPUI_UPDATE_KEY") {
        Ok(k) if !k.trim().is_empty() => parse_keys(&k),
        _ => parse_keys(KEYS),
    }
}

/// What is signed: the domain, the channel and a newline, then the feed exactly as served.
pub fn signed_message(channel: &str, feed: &[u8]) -> Vec<u8> {
    let mut m = Vec::with_capacity(DOMAIN.len() + channel.len() + 1 + feed.len());
    m.extend_from_slice(DOMAIN);
    m.extend_from_slice(channel.as_bytes());
    m.push(b'\n');
    m.extend_from_slice(feed);
    m
}

/// The feed's bytes are the ones one of `keys` signed for `channel`. `sig` is the `.sig` file: 128
/// hex digits, surrounding whitespace allowed.
pub fn verify_feed(channel: &str, feed: &[u8], sig: &str, keys: &[[u8; 32]]) -> Result<(), String> {
    let sig = hex(sig).filter(|s| s.len() == 64).ok_or("the signature is not 64 bytes of hex")?;
    if keys.is_empty() {
        return Err("no key to check the signature with".into());
    }
    let message = signed_message(channel, feed);
    let ok = keys.iter().any(|k| {
        ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, k).verify(&message, &sig).is_ok()
    });
    if ok {
        Ok(())
    } else {
        Err(format!("the feed of {channel} is not signed by a key this copy trusts"))
    }
}

/// A file name a feed may name: one plain name in the feed's folder.
pub fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':', '?', '#', '%'])
        && !name.chars().any(|c| c.is_control())
}

/// The feed parsed, once its signature held: every asset's file a plain name, every asset this
/// package's.
pub fn parse_feed(feed: &[u8], package: &str) -> Result<VelopackAssetFeed, String> {
    let parsed: VelopackAssetFeed = serde_json::from_slice(feed).map_err(|e| format!("the feed is not JSON: {e}"))?;
    for a in &parsed.Assets {
        if !safe_file_name(&a.FileName) {
            return Err(format!("the feed names a file outside its folder: {:?}", a.FileName));
        }
        if !package.is_empty() && !a.PackageId.eq_ignore_ascii_case(package) {
            return Err(format!("the feed lists another package: {:?}", a.PackageId));
        }
    }
    Ok(parsed)
}

/// Where a package of `version` named `file` sits on its GitHub release, or none when the version
/// could not be a tag (it comes from the signed feed, but it becomes part of a URL).
pub fn release_url(version: &str, file: &str) -> Option<String> {
    let tag_safe = !version.is_empty()
        && version.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_'));
    (tag_safe && safe_file_name(file)).then(|| format!("{RELEASES_BASE}/v{version}/{file}"))
}

/// How long the GitHub attempt at a package of `size` bytes may take before the bucket is tried:
/// a minute to connect and start, plus the transfer at 128 KiB/s (about 1 Mbit/s). A package is
/// tens of megabytes, so a valid one finishes well inside it on any connection an update is
/// practical over (50 MB: under eight minutes), while a transfer that stalls — the failure this
/// path exists for, on the other host — gives way to the bucket instead of hanging the update.
/// The budget is the whole request's: Velopack 1.2.161 passes only `TimeoutMilliseconds` to its
/// agent, which ureq applies as one deadline, and has no stall (idle-read) timeout to set.
pub fn release_timeout_ms(size: u64) -> u64 {
    const START_MS: u64 = 60_000;
    const BYTES_PER_SECOND: u64 = 128 * 1024;
    START_MS.saturating_add(size.saturating_mul(1000) / BYTES_PER_SECOND)
}

/// Whether the file at `path` is the one the feed describes: its size, and its SHA-256 when the
/// feed carries one (Velopack's own check falls back to SHA-1, which it then does itself).
pub fn matches_feed(path: &Path, asset: &VelopackAsset) -> bool {
    use std::io::Read;
    let Ok(meta) = std::fs::metadata(path) else { return false };
    if meta.len() != asset.Size {
        return false;
    }
    if asset.SHA256.is_empty() {
        return true;
    }
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = vec![0u8; 1 << 20];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => ctx.update(&buf[..n]),
            Err(_) => return false,
        }
    }
    let hex: String = ctx.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect();
    hex.eq_ignore_ascii_case(&asset.SHA256)
}

/// Velopack's `HttpSource`, with the feed read and verified here first.
pub struct SignedHttpSource {
    base: String,
    keys: Vec<[u8; 32]>,
    downloads: HttpSource,
    /// Try each package's GitHub release before the feed's folder: only for the built-in feed,
    /// since a test feed's packages are on no release.
    releases_first: bool,
}

impl SignedHttpSource {
    pub fn new(base: &str, keys: Vec<[u8; 32]>) -> Self {
        let base = base.trim_end_matches('/').to_string();
        // Exactly the built-in feed: another folder under the same host (an
        // `FPUI_UPDATE_FEED` test feed) keeps its downloads to that folder.
        let releases_first = base == format!("{FEED_BASE}/{PLATFORM}");
        Self { downloads: HttpSource::new(&base), base, keys, releases_first }
    }

    fn fetch(&self, name: &str) -> Result<Vec<u8>, Error> {
        let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(30))).build().into();
        let url = format!("{}/{name}", self.base);
        let mut response = agent.get(&url).call().map_err(|e| Error::Other(format!("{url}: {e}")))?;
        response
            .body_mut()
            .with_config()
            .limit(FEED_LIMIT)
            .read_to_vec()
            .map_err(|e| Error::Other(format!("{url}: {e}")))
    }
}

impl UpdateSource for SignedHttpSource {
    fn get_release_feed(&self, channel: &str, app: &Manifest, _staged_user_id: &str) -> Result<VelopackAssetFeed, Error> {
        let name = format!("releases.{channel}.json");
        let feed = self.fetch(&name)?;
        let sig = self.fetch(&format!("{name}.sig"))?;
        let sig = String::from_utf8(sig).map_err(|_| Error::Other("the signature is not text".into()))?;
        verify_feed(channel, &feed, &sig, &self.keys).map_err(Error::Other)?;
        parse_feed(&feed, &app.id).map_err(Error::Other)
    }

    fn download_release_entry(&self, asset: &VelopackAsset, local_file: &Path, progress: Option<Sender<i16>>) -> Result<(), Error> {
        if !safe_file_name(&asset.FileName) {
            return Err(Error::Other(format!("refused to download {:?}", asset.FileName)));
        }
        if self.releases_first {
            if let Some(url) = release_url(&asset.Version, &asset.FileName) {
                let base = &url[..url.len() - asset.FileName.len() - 1];
                let options = HttpOptions { TimeoutMilliseconds: release_timeout_ms(asset.Size), ..Default::default() };
                match HttpSource::new_with_options(base, options).download_release_entry(asset, local_file, progress.clone()) {
                    Ok(()) if matches_feed(local_file, asset) => return Ok(()),
                    Ok(()) => eprintln!("[update] {url}: not the file the feed describes; trying the feed's folder"),
                    Err(e) => eprintln!("[update] {url}: {e}; trying the feed's folder"),
                }
            }
        }
        self.downloads.download_release_entry(asset, local_file, progress)
    }
}

/// An update manager for `feed`: verified over http(s), as it is from a local folder.
pub fn manager(feed: &str) -> Result<UpdateManager, String> {
    if feed.contains("://") {
        let keys = trusted_keys()?;
        UpdateManager::new(SignedHttpSource::new(feed, keys), None, None)
    } else {
        UpdateManager::new(FileSource::new(feed), None, None)
    }
    .map_err(|e| e.to_string())
}

/// This copy's feed (`FPUI_UPDATE_FEED`, else the built-in one when installed).
pub fn this_feed() -> Option<String> {
    feed_url(std::env::var("FPUI_UPDATE_FEED").ok().as_deref(), crate::commands::installed())
}

// ---- The state the page reads (`updateState`) ----

/// Where the update stands. The page polls it while a download runs.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Phase {
    /// Nothing found yet, or nothing newer.
    #[default]
    Idle,
    Checking,
    /// A newer release is in the feed.
    Available,
    /// Being downloaded; whole percent.
    Downloading(u8),
    /// Downloaded and verified; applied when the player restarts for it.
    Ready,
    /// The last step failed; the text is for the console.
    Failed(String),
}

#[derive(Default)]
struct State {
    phase: Phase,
    info: Option<UpdateInfo>,
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn set_phase(phase: Phase) {
    state().lock().unwrap().phase = phase;
}

/// The state as the page reads it: `{ phase, version, notes, percent, error }`.
pub fn snapshot() -> Value {
    let s = state().lock().unwrap();
    let (version, notes) = match &s.info {
        Some(i) => (Some(i.TargetFullRelease.Version.clone()), Some(i.TargetFullRelease.NotesMarkdown.clone()).filter(|n| !n.is_empty())),
        None => (None, None),
    };
    let (phase, percent, error) = match &s.phase {
        Phase::Idle => ("idle", None, None),
        Phase::Checking => ("checking", None, None),
        Phase::Available => ("available", None, None),
        Phase::Downloading(p) => ("downloading", Some(*p), None),
        Phase::Ready => ("ready", Some(100), None),
        Phase::Failed(e) => ("failed", None, Some(e.clone())),
    };
    json!({ "phase": phase, "version": version, "notes": notes, "percent": percent, "error": error })
}

/// One check of the feed. A copy that has an update downloaded already reports it ready rather than
/// downloading it twice. Returns [`snapshot`].
pub fn check(log: &dyn Fn(&str)) -> Value {
    {
        let s = state().lock().unwrap();
        if matches!(s.phase, Phase::Downloading(_) | Phase::Ready | Phase::Checking) {
            return drop_then_snapshot(s);
        }
    }
    let Some(feed) = this_feed() else {
        return snapshot();
    };
    set_phase(Phase::Checking);
    let result = (|| -> Result<Option<UpdateInfo>, String> {
        let um = manager(&feed)?;
        log(&format!("check {feed}: current {}", um.get_current_version_as_string()));
        match um.check_for_updates().map_err(|e| e.to_string())? {
            UpdateCheck::UpdateAvailable(info) => Ok(Some(*info)),
            UpdateCheck::NoUpdateAvailable | UpdateCheck::RemoteIsEmpty => Ok(None),
        }
    })();
    let mut s = state().lock().unwrap();
    match result {
        Ok(Some(info)) => {
            log(&format!(
                "check: update {} ({} bytes), base {:?}, deltas {}",
                info.TargetFullRelease.Version,
                info.TargetFullRelease.Size,
                info.BaseRelease.as_ref().map(|b| b.Version.clone()),
                info.DeltasToTarget.len()
            ));
            s.info = Some(info);
            s.phase = Phase::Available;
        }
        Ok(None) => {
            log("check: nothing newer");
            s.info = None;
            s.phase = Phase::Idle;
        }
        Err(e) => {
            log(&format!("check failed: {e}"));
            s.phase = Phase::Failed(e);
        }
    }
    drop_then_snapshot(s)
}

fn drop_then_snapshot(s: std::sync::MutexGuard<'_, State>) -> Value {
    drop(s);
    snapshot()
}

/// Downloads the release [`check`] found (a delta when the feed has one from this version), with
/// the percent in the state as it goes. Returns [`snapshot`] at the end.
pub fn download(log: &dyn Fn(&str)) -> Value {
    let info = {
        let mut s = state().lock().unwrap();
        match (&s.phase, &s.info) {
            (Phase::Available | Phase::Failed(_), Some(info)) => {
                let info = info.clone();
                s.phase = Phase::Downloading(0);
                info
            }
            _ => return drop_then_snapshot(s),
        }
    };
    let Some(feed) = this_feed() else {
        set_phase(Phase::Failed("no feed".into()));
        return snapshot();
    };
    let t = std::time::Instant::now();
    let result = (|| -> Result<(), String> {
        let um = manager(&feed)?;
        let (tx, rx) = std::sync::mpsc::channel::<i16>();
        let progress = std::thread::spawn(move || {
            for p in rx {
                set_phase(Phase::Downloading(p.clamp(0, 99) as u8));
            }
        });
        let r = um.download_updates(&info, Some(tx)).map_err(|e| e.to_string());
        let _ = progress.join();
        r
    })();
    match result {
        Ok(()) => {
            log(&format!("download of {} done in {} ms", info.TargetFullRelease.Version, t.elapsed().as_millis()));
            set_phase(Phase::Ready);
        }
        Err(e) => {
            log(&format!("download failed: {e}"));
            set_phase(Phase::Failed(e));
        }
    }
    snapshot()
}

/// Hands the downloaded release to Velopack's updater, which waits for this process to end, swaps
/// it in and starts the new one. The caller then closes the windows the ordinary way, so mpv shuts
/// down before the files are replaced.
pub fn apply(log: &dyn Fn(&str)) -> Result<(), String> {
    let info = {
        let s = state().lock().unwrap();
        match (&s.phase, &s.info) {
            (Phase::Ready, Some(info)) => info.clone(),
            _ => return Err("nothing downloaded to apply".into()),
        }
    };
    let feed = this_feed().ok_or("no feed")?;
    let um = manager(&feed)?;
    um.wait_exit_then_apply_updates(&info.TargetFullRelease, true, true, Vec::<String>::new()).map_err(|e| e.to_string())?;
    log(&format!("updater started for {} (silent, restart)", info.TargetFullRelease.Version));
    Ok(())
}

/// The headless path of the earlier test builds, kept for the test scripts: with `FPUI_UPDATE_DELAY`
/// set (seconds), one check that downloads and applies by itself, then `close`. `blocked` says why
/// this copy cannot be replaced, if it cannot (macOS: run from the disk image); then the download
/// stays and nothing is applied. Without the variable the page drives the update.
pub fn headless(log: Arc<dyn Fn(&str) + Send + Sync>, blocked: fn() -> Option<String>, close: fn()) {
    let Some(delay) = std::env::var("FPUI_UPDATE_DELAY").ok().and_then(|v| v.parse::<u64>().ok()) else {
        return;
    };
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(delay));
        let log = &*log;
        let s = check(log);
        if s["phase"] != "available" {
            return;
        }
        let s = download(log);
        if s["phase"] != "ready" {
            return;
        }
        if std::env::var("FPUI_UPDATE_APPLY").is_ok_and(|v| v == "0") {
            log("apply skipped (FPUI_UPDATE_APPLY=0)");
            return;
        }
        if let Some(why) = blocked() {
            log(&format!("update not applied: {why}"));
            return;
        }
        match apply(log) {
            Ok(()) => close(),
            Err(e) => log(&format!("apply failed: {e}")),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn pair() -> Ed25519KeyPair {
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    fn public(k: &Ed25519KeyPair) -> [u8; 32] {
        k.public_key().as_ref().try_into().unwrap()
    }

    fn sign(k: &Ed25519KeyPair, channel: &str, feed: &[u8]) -> String {
        k.sign(&signed_message(channel, feed)).as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    const FEED: &[u8] = br#"{"Assets":[{"PackageId":"FramePlayer2","Version":"2.0.0-beta.82","Type":"Full","FileName":"FramePlayer2-2.0.0-beta.82-osx-arm64-stable-full.nupkg","SHA1":"","SHA256":"AB","Size":10}]}"#;

    #[test]
    fn the_built_in_feed_is_for_installed_copies_and_the_variable_wins() {
        assert_eq!(feed_url(None, false), None);
        assert_eq!(feed_url(Some(""), false), None);
        assert_eq!(feed_url(Some("  "), true), Some(format!("{FEED_BASE}/{PLATFORM}")));
        assert_eq!(feed_url(None, true), Some(format!("https://updates-v2.frameplayer.app/{PLATFORM}")));
        assert_eq!(feed_url(Some("http://127.0.0.1:8000/x"), false).as_deref(), Some("http://127.0.0.1:8000/x"));
        assert!(FEED_BASE.starts_with("https://") && !FEED_BASE.ends_with('/'));
    }

    #[test]
    fn the_compiled_in_keys_parse() {
        let keys = parse_keys(KEYS).unwrap();
        assert!(!keys.is_empty());
        assert!(parse_keys("# only a comment\n\n").unwrap().is_empty());
        assert!(parse_keys("abcd").is_err());
        assert!(parse_keys(&"zz".repeat(32)).is_err());
    }

    #[test]
    fn a_signed_feed_is_accepted() {
        let k = pair();
        let sig = sign(&k, "osx-arm64-stable", FEED);
        assert_eq!(verify_feed("osx-arm64-stable", FEED, &format!("{sig}\n"), &[public(&k)]), Ok(()));
        // Any one of the trusted keys will do (a rotation).
        let other = pair();
        assert_eq!(verify_feed("osx-arm64-stable", FEED, &sig, &[public(&other), public(&k)]), Ok(()));
    }

    #[test]
    fn anything_else_is_refused() {
        let k = pair();
        let sig = sign(&k, "osx-arm64-stable", FEED);
        let keys = [public(&k)];
        // Another platform's channel: the same bytes, signed for macOS.
        assert!(verify_feed("win-x64-stable", FEED, &sig, &keys).is_err());
        // One byte of the feed changed.
        let mut changed = FEED.to_vec();
        *changed.last_mut().unwrap() = b' ';
        assert!(verify_feed("osx-arm64-stable", &changed, &sig, &keys).is_err());
        // Another key.
        assert!(verify_feed("osx-arm64-stable", FEED, &sig, &[public(&pair())]).is_err());
        // No key, a short signature, not hex.
        assert!(verify_feed("osx-arm64-stable", FEED, &sig, &[]).is_err());
        assert!(verify_feed("osx-arm64-stable", FEED, &sig[..126], &keys).is_err());
        assert!(verify_feed("osx-arm64-stable", FEED, &"g".repeat(128), &keys).is_err());
    }

    #[test]
    fn a_feed_names_only_its_own_files_and_package() {
        assert_eq!(parse_feed(FEED, "FramePlayer2").unwrap().Assets.len(), 1);
        assert!(parse_feed(FEED, "SomethingElse").is_err());
        let up = br#"{"Assets":[{"PackageId":"FramePlayer2","Version":"2.0.0","Type":"Full","FileName":"../x.nupkg","SHA256":"","Size":1}]}"#;
        assert!(parse_feed(up, "FramePlayer2").is_err());
        assert!(parse_feed(b"not json", "FramePlayer2").is_err());
        for bad in ["", ".", "..", "a/b", "a\\b", "C:x", "x?y", "a%2fb", "a\nb"] {
            assert!(!safe_file_name(bad), "{bad:?}");
        }
        assert!(safe_file_name("FramePlayer2-2.0.0-beta.82-win-x64-stable-delta.nupkg"));
        assert_eq!(
            release_url("2.0.0-beta.82", "FramePlayer2-2.0.0-beta.82-win-x64-stable-full.nupkg").as_deref(),
            Some("https://github.com/risenxxx/frame-player/releases/download/v2.0.0-beta.82/FramePlayer2-2.0.0-beta.82-win-x64-stable-full.nupkg")
        );
        assert_eq!(release_url("", "a.nupkg"), None);
        assert_eq!(release_url("2.0/../x", "a.nupkg"), None);
        assert_eq!(release_url("2.0.0", "../a.nupkg"), None);
    }

    #[test]
    fn the_release_attempt_is_bounded_by_the_package_size() {
        assert_eq!(release_timeout_ms(0), 60_000);
        // 50 MiB: a minute plus 400 s at 128 KiB/s.
        assert_eq!(release_timeout_ms(50 << 20), 460_000);
        assert!(release_timeout_ms(u64::MAX) > 0);
    }

    #[test]
    fn a_download_is_held_to_the_feed() {
        let path = std::env::temp_dir().join(format!("fp-update-test-{}.nupkg", std::process::id()));
        std::fs::write(&path, b"abc").unwrap();
        let sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let asset = |size, sha256: &str| VelopackAsset { Size: size, SHA256: sha256.into(), ..Default::default() };
        assert!(matches_feed(&path, &asset(3, sha)));
        assert!(matches_feed(&path, &asset(3, &sha.to_uppercase())));
        assert!(matches_feed(&path, &asset(3, "")));
        // A cut-off transfer, and a file that is not the one the feed describes.
        assert!(!matches_feed(&path, &asset(4, sha)));
        assert!(!matches_feed(&path, &asset(3, &"0".repeat(64))));
        std::fs::remove_file(&path).unwrap();
        assert!(!matches_feed(&path, &asset(3, sha)));
    }

    /// A real feed (beta.81's), signed by `scripts/feed-sign.mjs` with the key of `update-keys.txt`:
    /// the two sides agree on the message and the encoding.
    #[test]
    fn a_feed_signed_by_the_release_script_verifies_with_the_compiled_in_keys() {
        let feed = include_bytes!("update-fixture/releases.osx-arm64-stable.json");
        let sig = include_str!("update-fixture/releases.osx-arm64-stable.json.sig");
        let keys = parse_keys(KEYS).unwrap();
        assert_eq!(verify_feed("osx-arm64-stable", feed, sig, &keys), Ok(()));
        assert!(verify_feed("win-x64-stable", feed, sig, &keys).is_err());
        assert_eq!(parse_feed(feed, "FramePlayer2").unwrap().Assets[0].Version, "2.0.0-beta.81");
    }

    #[test]
    fn the_snapshot_says_idle_before_anything() {
        let s = snapshot();
        assert!(s["phase"] == "idle" || s["phase"] == "failed");
    }
}
