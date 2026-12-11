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
//! back to the bucket when that fails, resuming what the first host left. The host is not a question
//! of trust: [`crate::update_fetch`] holds the file to the signed feed's size and SHA-256 whichever
//! host finished it, and Velopack checks it again after.
//!
//! **Which host goes first is the site's hint.** GitHub is slower and less steady than the bucket
//! where both get through (measured 4–29 MB/s with stalls, against 19–36 MB/s), so each check of the
//! built-in feed asks [`HINT_URL`] once,
//! within a few seconds, which host to try first; the site answers by the request's country. Only an
//! exact `{"first":"bucket"}` puts the bucket first: anything else — no answer, a timeout, an error,
//! another value — keeps the GitHub release first. Whichever goes first is bounded the same way
//! ([`first_limits`]), so a cut or crawling transfer, or a file that does not match the feed, gives
//! way to the other host; if that one fails as well, a first host that was cut while its bytes were
//! still coming resumes with the last host's limits, so the order can cost time but never an update.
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
use velopack::sources::{FileSource, UpdateSource};
use velopack::{Error, UpdateCheck, UpdateInfo, UpdateManager, VelopackAsset, VelopackAssetFeed};

/// Where installed copies look, without the platform's folder. The bucket's public address
/// (docs/v2-beta-release.md, "Hosting").
pub const FEED_BASE: &str = "https://updates-v2.frameplayer.app";

/// Where each version's packages are attached as release assets, by tag (`v<version>`).
pub const RELEASES_BASE: &str = "https://github.com/frameplayer/frame-player/releases/download";

/// The site's answer to "which host first": `{"first":"github"}` or `{"first":"bucket"}`, decided
/// by the request's country, `no-store`.
pub const HINT_URL: &str = "https://frameplayer.app/api/update-source";

/// Deliberately not asked by the site's other name: the mirror forwards to the site, which would
/// then answer by the *mirror's* country. A copy that cannot reach the site's own name is most
/// likely on a network that cuts it, where the bucket is cut too — the GitHub release goes first.
/// What one address of the hint may take, connection included: the check waits for it.
const HINT_TIMEOUT: Duration = Duration::from_millis(2500);

/// An answer larger than this is not the hint.
const HINT_LIMIT: u64 = 1024;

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

/// How long the first host's attempt at a package of `size` bytes may take before the other is
/// tried: a minute to connect and start, plus the transfer at 128 KiB/s (about 1 Mbit/s). A valid
/// package finishes well inside it on any connection an update is practical over (50 MB: under eight
/// minutes); one that crawls gives way to the other host, which resumes the bytes that came.
pub fn release_budget_ms(size: u64) -> u64 {
    const START_MS: u64 = 60_000;
    const BYTES_PER_SECOND: u64 = 128 * 1024;
    START_MS.saturating_add(size.saturating_mul(1000) / BYTES_PER_SECOND)
}

/// Exactly the built-in feed (trailing slashes ignored): the only feed whose packages are also on a
/// GitHub release, and the only one a hint is asked for. Another folder under the same host (an
/// `FPUI_UPDATE_FEED` test feed) is not.
pub fn is_built_in(feed: &str) -> bool {
    feed.trim_end_matches('/') == format!("{FEED_BASE}/{PLATFORM}")
}

/// Where a package is downloaded from first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    GitHub,
    Bucket,
}

/// The site's hint, read from its body: `Some` only for a JSON object whose `first` is exactly
/// `"github"` or `"bucket"`; anything else is no hint.
pub fn parse_hint(body: &[u8]) -> Option<Source> {
    let v: Value = serde_json::from_slice(body).ok()?;
    match v.get("first")?.as_str()? {
        "github" => Some(Source::GitHub),
        "bucket" => Some(Source::Bucket),
        _ => None,
    }
}

/// The hosts a package is tried at, in order: the GitHub release (when the package has one) and the
/// feed's folder. The bucket goes first only on an exact bucket hint; no hint, or no release URL,
/// keeps today's order. The hint is unsigned on purpose: whichever host serves the file, it is held
/// to the signed feed's size and SHA-256, so a wrong or forged hint can only cost speed.
pub fn download_order(release: Option<String>, bucket: String, hint: Option<Source>) -> Vec<String> {
    match (release, hint) {
        (Some(r), Some(Source::Bucket)) => vec![bucket, r],
        (Some(r), _) => vec![r, bucket],
        (None, _) => vec![bucket],
    }
}

/// The limits of the first of two hosts, whichever it is: fewer attempts than the last host gets,
/// `total` for a host that keeps ending transfers after a little progress each (the attempt count
/// alone starts over whenever bytes came), and `deadline` for one that keeps sending, just slowly.
/// What it leaves in the `.partial` is resumed by the other host (the marker names the file, not the
/// host); a file that does not match the feed is discarded, and the other host starts over.
pub fn first_limits(size: u64) -> crate::update_fetch::Limits {
    crate::update_fetch::Limits {
        attempts: 2,
        total: 6,
        deadline: Some(Duration::from_millis(release_budget_ms(size))),
        ..Default::default()
    }
}

/// The limits of the last host — and of the first one again, when it was cut while still moving and
/// the other host failed too: still a bound in all, since a host that answers each range with a
/// little and then fails would otherwise hold the only download claim for as long as it trickles.
/// What came stays in the `.partial` for the next attempt.
pub fn last_limits() -> crate::update_fetch::Limits {
    crate::update_fetch::Limits { total: 20, ..Default::default() }
}

/// The hint as this check found it (none until a check of the built-in feed asked).
fn hint() -> &'static Mutex<Option<Source>> {
    static H: OnceLock<Mutex<Option<Source>>> = OnceLock::new();
    H.get_or_init(Default::default)
}

/// Asks the site which host goes first, at [`HINT_URL`] only. None on anything but a hint.
fn ask_hint(log: &dyn Fn(&str)) -> Option<Source> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(HINT_TIMEOUT))
        .user_agent(concat!("FramePlayer2/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let body = agent.get(HINT_URL).call().and_then(|mut r| r.body_mut().with_config().limit(HINT_LIMIT).read_to_vec());
    match body {
        Ok(b) => {
            let h = parse_hint(&b);
            log(&format!("hint {HINT_URL}: {h:?}"));
            h
        }
        Err(e) => {
            log(&format!("hint {HINT_URL}: {e}"));
            None
        }
    }
}

/// An http(s) feed: the feed read and verified here before Velopack sees it, and every package
/// downloaded by [`crate::update_fetch`] (timeouts, retries, resume, progress by the byte) instead of
/// Velopack's `HttpSource`, which has none of these.
pub struct SignedHttpSource {
    base: String,
    keys: Vec<[u8; 32]>,
    /// Try each package's GitHub release as well as the feed's folder: only for the built-in feed,
    /// since a test feed's packages are on no release. Which of the two goes first is the hint's.
    with_releases: bool,
}

impl SignedHttpSource {
    pub fn new(base: &str, keys: Vec<[u8; 32]>) -> Self {
        let with_releases = is_built_in(base);
        Self { base: base.trim_end_matches('/').to_string(), keys, with_releases }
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
        let parsed = parse_feed(&feed, &app.id).map_err(Error::Other)?;
        *last_feed().lock().unwrap() = Some(parsed.Assets.clone());
        Ok(parsed)
    }

    /// Velopack's progress sender is not used: the bytes go into the state directly
    /// ([`file_started`], [`file_bytes`], [`file_done`]), for deltas as well, which Velopack reports
    /// with nothing until 70 %.
    fn download_release_entry(&self, asset: &VelopackAsset, local_file: &Path, _progress: Option<Sender<i16>>) -> Result<(), Error> {
        if !safe_file_name(&asset.FileName) {
            return Err(Error::Other(format!("refused to download {:?}", asset.FileName)));
        }
        if asset.Type.eq_ignore_ascii_case("Delta") {
            // The patcher writes the full package into its `.partial`: whatever this downloader left
            // there for a resume is about to stop being a prefix of it.
            if let (Some(dir), Some(full)) = (local_file.parent(), planned_full()) {
                crate::update_fetch::discard(&dir.join(full).with_extension("partial"));
            }
        }
        file_started(asset);
        let expect = crate::update_fetch::Expect { size: asset.Size, sha256: asset.SHA256.clone() };
        let release = if self.with_releases { release_url(&asset.Version, &asset.FileName) } else { None };
        let hosts = download_order(release, format!("{}/{}", self.base, asset.FileName), *hint().lock().unwrap());
        let fetch = |url: &str, limits| crate::update_fetch::fetch_or_ran_out(url, local_file, &expect, &limits, &|n| file_bytes(n));
        let last = hosts.len() - 1;
        // Whether the first host only ran out of its share (the deadline, the attempts, the failures
        // in all) — bytes or none, a few 503s included — rather than answering with something final:
        // a refusal, or a file that does not match, which discards the `.partial`.
        let mut first_was_moving = false;
        for (i, url) in hosts.iter().enumerate() {
            let limits = if i < last { first_limits(asset.Size) } else { last_limits() };
            match fetch(url, limits) {
                Ok(()) => break,
                Err((e, ran_out)) if i < last => {
                    first_was_moving = ran_out;
                    eprintln!("[update] {e}; trying {}", hosts[i + 1]);
                }
                // The other host failed too: the first one, which only ran out of its share, gets
                // the last host's limits and resumes what both left, so a host order can only cost
                // time, never an update the other order delivers.
                Err((e, _)) if first_was_moving => {
                    eprintln!("[update] {e}; resuming {}", hosts[0]);
                    fetch(&hosts[0], last_limits()).map_err(|(e, _)| Error::Other(e))?;
                }
                Err((e, _)) => return Err(Error::Other(e)),
            }
        }
        file_done(asset);
        Ok(())
    }
}

/// The assets of the last feed [`SignedHttpSource`] verified: what [`check`] judges a delta chain by.
fn last_feed() -> &'static Mutex<Option<Vec<VelopackAsset>>> {
    static F: OnceLock<Mutex<Option<Vec<VelopackAsset>>>> = OnceLock::new();
    F.get_or_init(Default::default)
}

/// Whether Velopack's delta plan can work: its deltas, in order, are every release of the feed after
/// the installed version up to the target, and the installed version is a release of the feed and the
/// local base package. Velopack checks none of this (manager.rs, `create_delta_update_strategy`): it
/// takes every delta newer than the local package, so a copy two versions behind a feed that keeps
/// one delta downloads that delta, fails the patch and then downloads the full package anyway.
/// A delta's base is not in the feed; it is the release before it, which is how `vpk pack` makes it.
pub fn delta_chain_ok(feed: &[VelopackAsset], installed: &str, info: &UpdateInfo) -> bool {
    let Some(base) = &info.BaseRelease else { return false };
    let (Ok(installed), Ok(base_v), Ok(target)) = (
        semver::Version::parse(installed),
        semver::Version::parse(&base.Version),
        semver::Version::parse(&info.TargetFullRelease.Version),
    ) else {
        return false;
    };
    if base_v != installed || info.DeltasToTarget.is_empty() {
        return false;
    }
    let mut releases: Vec<semver::Version> = feed
        .iter()
        .filter(|a| a.Type.eq_ignore_ascii_case("Full"))
        .filter_map(|a| semver::Version::parse(&a.Version).ok())
        .collect();
    releases.sort();
    releases.dedup();
    if !releases.contains(&installed) {
        return false;
    }
    let wanted: Vec<&semver::Version> = releases.iter().filter(|v| **v > installed && **v <= target).collect();
    let deltas: Vec<semver::Version> = info.DeltasToTarget.iter().filter_map(|d| semver::Version::parse(&d.Version).ok()).collect();
    deltas.len() == info.DeltasToTarget.len() && deltas.iter().eq(wanted)
}

/// `info` with its deltas when [`delta_chain_ok`], else the full package alone.
pub fn usable_plan(info: UpdateInfo, feed: &[VelopackAsset], installed: &str) -> UpdateInfo {
    if info.DeltasToTarget.is_empty() || delta_chain_ok(feed, installed, &info) {
        info
    } else {
        UpdateInfo { BaseRelease: None, DeltasToTarget: Vec::new(), ..info }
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
    /// Being downloaded; whole percent, never less than it was in this download.
    Downloading(u8),
    /// Every byte is here; Velopack is patching the deltas into the package or checking it. No
    /// percent: the patch reports none, and takes a while on a slow disk.
    Preparing,
    /// Downloaded and verified; applied when the player restarts for it.
    Ready,
    /// The last step failed; the text is for the console.
    Failed(String),
}

#[derive(Default)]
struct State {
    phase: Phase,
    info: Option<UpdateInfo>,
    plan: Plan,
    /// Velopack's updater has been started for the download (the restart, or the quit).
    applied: bool,
    /// Windows: a portable copy (Velopack's `Portable.zip`), which the page does not update in the
    /// background. Velopack calls every macOS copy portable, so there it is always false.
    portable: bool,
    /// The version whose deltas failed in this run of the player: its downloads take the full package.
    full_only: Option<String>,
}

/// The bytes of the download under way, across its files: the deltas, then the full package if
/// Velopack falls back to it.
#[derive(Default)]
struct Plan {
    /// The files expected, by name, with their sizes; a file Velopack asks for beyond them (the full
    /// package after a failed patch) is added when it starts.
    files: Vec<(String, u64)>,
    /// Bytes of the files finished.
    finished: u64,
    /// The files finished, by name.
    done: Vec<String>,
    /// The full package's name, whose `.partial` the patcher writes.
    full: Option<String>,
    /// The highest percent shown: the percent never goes back, not even when a fallback adds a file.
    shown: u8,
}

impl Plan {
    fn new(info: &UpdateInfo) -> Self {
        let files = if info.DeltasToTarget.is_empty() {
            vec![(info.TargetFullRelease.FileName.clone(), info.TargetFullRelease.Size)]
        } else {
            info.DeltasToTarget.iter().map(|d| (d.FileName.clone(), d.Size)).collect()
        };
        Self { files, finished: 0, done: Vec::new(), full: Some(info.TargetFullRelease.FileName.clone()), shown: 0 }
    }

    fn total(&self) -> u64 {
        self.files.iter().map(|f| f.1).sum()
    }

    /// The percent for `current` bytes of the file under way: at most 99, never below the last.
    /// A file starts. One outside the plan is the full package after a delta failed (to download or
    /// to patch): the deltas not finished leave the plan, so the total is what is still to come
    /// besides what came; the percent shown does not drop (`shown`).
    fn start(&mut self, name: &str, size: u64) {
        if self.files.iter().any(|f| f.0 == name) {
            return;
        }
        let done = &self.done;
        self.files.retain(|f| done.contains(&f.0));
        self.files.push((name.to_string(), size));
    }

    fn finish(&mut self, name: &str, size: u64) {
        if !self.done.iter().any(|d| d == name) {
            self.done.push(name.to_string());
            self.finished += size;
        }
    }

    fn percent(&mut self, current: u64) -> u8 {
        let total = self.total();
        let p = ((self.finished + current) * 100).checked_div(total).unwrap_or(0).min(99) as u8;
        self.shown = self.shown.max(p);
        self.shown
    }
}

fn planned_full() -> Option<String> {
    state().lock().unwrap().plan.full.clone()
}

/// A file starts: a file outside the plan joins it, and the phase is downloading again (after a
/// failed patch, the fallback to the full package).
fn file_started(asset: &VelopackAsset) {
    let mut s = state().lock().unwrap();
    if asset.Type.eq_ignore_ascii_case("Full") && !s.plan.files.iter().any(|f| f.0 == asset.FileName) {
        // The deltas failed: a retry of this release goes to the full package directly, so it
        // resumes the `.partial` this attempt leaves instead of running the deltas again (and their
        // patcher clearing that `.partial`). Kept for this run of the player only: after a restart
        // the deltas are tried again and a full-package `.partial` from before is dropped, which
        // costs the bytes of that one interrupted fallback and nothing else.
        s.full_only = Some(asset.Version.clone());
    }
    s.plan.start(&asset.FileName, asset.Size);
    let p = s.plan.percent(0);
    s.phase = Phase::Downloading(p);
}

/// Bytes of the file under way. Once the plan's last byte is in, the phase is preparing: the file's
/// SHA-256 is read next (a few hundred milliseconds on a slow disk), then the patch. A check that
/// fails starts the file over, and the phase goes back to downloading at the percent it had.
fn file_bytes(n: u64) {
    let mut s = state().lock().unwrap();
    if matches!(s.phase, Phase::Downloading(_) | Phase::Preparing) {
        let total = s.plan.total();
        s.phase = if total > 0 && s.plan.finished + n >= total {
            Phase::Preparing
        } else {
            Phase::Downloading(s.plan.percent(n))
        };
    }
}

/// A file is whole. After the last one Velopack patches and checks: [`Phase::Preparing`].
fn file_done(asset: &VelopackAsset) {
    let mut s = state().lock().unwrap();
    s.plan.finish(&asset.FileName, asset.Size);
    if s.plan.finished >= s.plan.total() {
        s.phase = Phase::Preparing;
    }
}

fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn set_phase(phase: Phase) {
    state().lock().unwrap().phase = phase;
}

/// The state as the page reads it: `{ phase, version, notes, percent, error, portable }`.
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
        Phase::Preparing => ("preparing", None, None),
        Phase::Ready => ("ready", Some(100), None),
        Phase::Failed(e) => ("failed", None, Some(e.clone())),
    };
    json!({ "phase": phase, "version": version, "notes": notes, "percent": percent, "error": error, "portable": s.portable })
}

/// One check of the feed. A copy that has an update downloaded already reports it ready rather than
/// downloading it twice. Returns [`snapshot`].
pub fn check(log: &dyn Fn(&str)) -> Value {
    let Some(feed) = this_feed() else {
        return snapshot();
    };
    {
        // The test and the claim in one lock: a download claimed between them would be overwritten.
        let mut s = state().lock().unwrap();
        if matches!(s.phase, Phase::Downloading(_) | Phase::Preparing | Phase::Ready | Phase::Checking) {
            return drop_then_snapshot(s);
        }
        s.phase = Phase::Checking;
    }
    // Once per check, for the downloads this check's answer leads to; never for another feed.
    let h = if is_built_in(&feed) { ask_hint(log) } else { None };
    *hint().lock().unwrap() = h;
    let result = (|| -> Result<Option<UpdateInfo>, String> {
        let um = manager(&feed)?;
        let current = um.get_current_version_as_string();
        log(&format!("check {feed}: current {current}"));
        state().lock().unwrap().portable = cfg!(windows) && um.get_is_portable();
        *last_feed().lock().unwrap() = None;
        match um.check_for_updates().map_err(|e| e.to_string())? {
            UpdateCheck::UpdateAvailable(info) => {
                // The feed the check just read (a local folder's is read again: it is a file).
                let assets = match last_feed().lock().unwrap().take() {
                    Some(a) => a,
                    None => um.get_release_feed().map(|f| f.Assets).unwrap_or_default(),
                };
                let deltas = info.DeltasToTarget.len();
                let plan = usable_plan(*info, &assets, &current);
                if deltas > 0 && plan.DeltasToTarget.is_empty() {
                    log(&format!("check: {deltas} deltas do not lead from {current}; the full package instead"));
                }
                Ok(Some(plan))
            }
            UpdateCheck::NoUpdateAvailable | UpdateCheck::RemoteIsEmpty => Ok(None),
        }
    })();
    let mut s = state().lock().unwrap();
    if s.phase != Phase::Checking {
        // Something else took the state meanwhile; this check's answer is not news to it.
        return drop_then_snapshot(s);
    }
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

/// Starts [`download`] on a thread of its own and returns the state at once (`downloading`): the
/// page polls [`snapshot`] until it is `ready` or `failed`. A download takes minutes, and a Skathi
/// worker held that long is one the storyboard does not have.
pub fn start_download(log: Arc<dyn Fn(&str) + Send + Sync>) -> Value {
    let Some(info) = claim_download() else {
        return snapshot();
    };
    let spawned = std::thread::Builder::new().name("fp-update".into()).spawn(move || {
        // A panic in the download would leave the state downloading for good, and no new download
        // could claim it: it ends as a failure instead.
        let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_download(&*log, info)));
        if run.is_err() {
            log("download panicked");
            set_phase(Phase::Failed("the download stopped unexpectedly".into()));
        }
    });
    if let Err(e) = spawned {
        set_phase(Phase::Failed(format!("no thread for the download: {e}")));
    }
    snapshot()
}

/// Moves `available` (or a failed download) to `downloading`, and hands over the release claimed;
/// None when there is nothing to start. The download works on this release whatever a later check
/// finds.
fn claim_download() -> Option<UpdateInfo> {
    let mut s = state().lock().unwrap();
    match (&s.phase, &s.info) {
        (Phase::Available | Phase::Failed(_), Some(info)) => {
            let mut info = info.clone();
            if s.full_only.as_deref() == Some(info.TargetFullRelease.Version.as_str()) {
                info = UpdateInfo { BaseRelease: None, DeltasToTarget: Vec::new(), ..info };
            }
            s.plan = Plan::new(&info);
            s.phase = Phase::Downloading(0);
            Some(info)
        }
        _ => None,
    }
}

/// Downloads the release [`check`] found (its deltas when they lead from this version, else the full
/// package), with the percent in the state as it goes. Returns [`snapshot`] at the end.
pub fn download(log: &dyn Fn(&str)) -> Value {
    match claim_download() {
        Some(info) => run_download(log, info),
        None => snapshot(),
    }
}

fn run_download(log: &dyn Fn(&str), info: UpdateInfo) -> Value {
    let Some(feed) = this_feed() else {
        set_phase(Phase::Failed("no feed".into()));
        return snapshot();
    };
    let t = std::time::Instant::now();
    let result = (|| -> Result<(), String> {
        let um = manager(&feed)?;
        if feed.contains("://") {
            // Progress comes from the source itself (SignedHttpSource); Velopack's own is in steps of
            // 5 %, says nothing while deltas download, and then jumps to 70.
            return um.download_updates(&info, None).map_err(|e| e.to_string());
        }
        // A folder feed (a test copy): FileSource reports only through Velopack's sender. Its
        // percent goes into the state as it comes, never backwards; the sender is dropped when the
        // download returns, which ends the thread.
        let (tx, rx) = std::sync::mpsc::channel::<i16>();
        let relay = std::thread::spawn(move || {
            for p in rx {
                let mut s = state().lock().unwrap();
                if let Phase::Downloading(shown) = s.phase {
                    let p = u8::try_from(p.clamp(0, 99)).unwrap_or(0);
                    s.phase = Phase::Downloading(shown.max(p));
                }
            }
        });
        let r = um.download_updates(&info, Some(tx)).map_err(|e| e.to_string());
        let _ = relay.join();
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
    state().lock().unwrap().applied = true;
    log(&format!("updater started for {} (silent, restart)", info.TargetFullRelease.Version));
    Ok(())
}

/// The quit of a player with an update downloaded and not applied: Velopack's updater waits for this
/// process to end and swaps the new version in without starting it, so the next start is the new
/// version with nothing to wait for. Called from the quit paths (`{macos,windows}/app.rs`), after the
/// windows are gone. `blocked` is why this copy cannot replace itself (macOS: the disk image), when it
/// cannot; then nothing is applied. Without this, Velopack would apply the package at the next start
/// instead, a restart the viewer sees.
pub fn apply_on_quit(log: &dyn Fn(&str), blocked: Option<String>) {
    let info = {
        let s = state().lock().unwrap();
        match (&s.phase, &s.info, s.applied) {
            (Phase::Ready, Some(info), false) => info.clone(),
            _ => return,
        }
    };
    if let Some(why) = blocked {
        log(&format!("update {} not applied at quit: {why}", info.TargetFullRelease.Version));
        return;
    }
    // The test scripts' download-only run (`headless`): the package stays for them to look at.
    if std::env::var("FPUI_UPDATE_APPLY").is_ok_and(|v| v == "0") {
        log(&format!("update {} not applied at quit (FPUI_UPDATE_APPLY=0)", info.TargetFullRelease.Version));
        return;
    }
    let result = this_feed()
        .ok_or_else(|| "no feed".to_string())
        .and_then(|feed| manager(&feed))
        .and_then(|um| um.wait_exit_then_apply_updates(&info.TargetFullRelease, true, false, Vec::<String>::new()).map_err(|e| e.to_string()));
    match result {
        Ok(()) => {
            state().lock().unwrap().applied = true;
            log(&format!("updater started for {} at quit (silent, no restart)", info.TargetFullRelease.Version));
        }
        Err(e) => log(&format!("apply at quit failed: {e}")),
    }
}

/// The version Velopack says this process was restarted into after an update (its `on_restarted`
/// hook, `{macos,windows}/velo.rs`), for the page's "what's new" on a start that has no version of
/// its own remembered yet.
fn restarted_into() -> &'static OnceLock<String> {
    static R: OnceLock<String> = OnceLock::new();
    &R
}

/// Called from Velopack's `on_restarted` hook.
pub fn note_restarted(version: &str) {
    let _ = restarted_into().set(version.to_string());
}

/// What this copy is and what its package says changed: `{ version, notes, restarted }`. The notes are
/// the installed package's own (`releaseNotes` of its Velopack manifest, which `vpk pack --releaseNotes`
/// wrote), so they are there without a network; null for a development build or a package packed
/// without them. `restarted` is true when Velopack restarted the player into this version.
pub fn installed_notes() -> Value {
    let manifest = velopack::locator::auto_locate_app_manifest(velopack::locator::LocationContext::FromCurrentExe)
        .ok()
        .map(|l| l.get_manifest());
    let version = manifest.as_ref().map(|m| m.version.to_string());
    let notes = manifest.map(|m| m.release_notes).filter(|n| !n.trim().is_empty());
    json!({ "version": version, "notes": notes, "restarted": restarted_into().get().is_some() })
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
            Some("https://github.com/frameplayer/frame-player/releases/download/v2.0.0-beta.82/FramePlayer2-2.0.0-beta.82-win-x64-stable-full.nupkg")
        );
        assert_eq!(release_url("", "a.nupkg"), None);
        assert_eq!(release_url("2.0/../x", "a.nupkg"), None);
        assert_eq!(release_url("2.0.0", "../a.nupkg"), None);
    }

    #[test]
    fn the_release_attempt_is_bounded_by_the_package_size() {
        assert_eq!(release_budget_ms(0), 60_000);
        // 50 MiB: a minute plus 400 s at 128 KiB/s.
        assert_eq!(release_budget_ms(50 << 20), 460_000);
        assert!(release_budget_ms(u64::MAX) > 0);
    }

    #[test]
    fn only_the_built_in_feed_asks_for_a_hint() {
        assert!(is_built_in(&format!("{FEED_BASE}/{PLATFORM}")));
        assert!(is_built_in(&format!("{FEED_BASE}/{PLATFORM}//")));
        assert!(!is_built_in(&format!("{FEED_BASE}/{PLATFORM}-test")));
        assert!(!is_built_in(&format!("{FEED_BASE}/other/{PLATFORM}")));
        assert!(!is_built_in("http://127.0.0.1:8000/x"));
        assert!(!is_built_in("/tmp/feed"));
        assert!(HINT_URL.starts_with("https://frameplayer.app/"));
    }

    #[test]
    fn the_hint_is_read_exactly() {
        assert_eq!(parse_hint(br#"{"first":"bucket"}"#), Some(Source::Bucket));
        assert_eq!(parse_hint(b" {\"first\": \"github\"}\n"), Some(Source::GitHub));
        // Another field beside it is not a reason to drop the answer.
        assert_eq!(parse_hint(br#"{"first":"bucket","country":"XX"}"#), Some(Source::Bucket));
        for bad in [
            &br#"{"first":"Bucket"}"#[..],
            br#"{"first":"bucket "}"#,
            br#"{"first":"r2"}"#,
            br#"{"first":1}"#,
            br#"{"first":null}"#,
            br#"{"second":"bucket"}"#,
            br#"["bucket"]"#,
            br#""bucket""#,
            br#"{"first":"bucket""#,
            b"bucket",
            b"",
            b"<html>not found</html>",
        ] {
            assert_eq!(parse_hint(bad), None, "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn the_bucket_goes_first_only_on_a_bucket_hint() {
        let r = || Some("https://github.example/v1/a.nupkg".to_string());
        let b = || "https://bucket.example/osx-arm64/a.nupkg".to_string();
        assert_eq!(download_order(r(), b(), Some(Source::Bucket)), vec![b(), r().unwrap()]);
        assert_eq!(download_order(r(), b(), Some(Source::GitHub)), vec![r().unwrap(), b()]);
        assert_eq!(download_order(r(), b(), None), vec![r().unwrap(), b()]);
        // No release URL (a test feed, or a version that cannot be a tag): the folder alone.
        assert_eq!(download_order(None, b(), Some(Source::Bucket)), vec![b()]);
        assert_eq!(download_order(None, b(), None), vec![b()]);
        // The first host is bounded whichever it is, the last one only in failures.
        let f = first_limits(50 << 20);
        assert_eq!((f.attempts, f.total, f.deadline), (2, 6, Some(Duration::from_millis(460_000))));
        let l = last_limits();
        assert_eq!((l.total, l.deadline), (20, None));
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

    fn asset(version: &str, kind: &str, size: u64) -> VelopackAsset {
        VelopackAsset {
            PackageId: "FramePlayer2".into(),
            Version: version.into(),
            Type: kind.into(),
            FileName: format!("FramePlayer2-{version}-osx-arm64-stable-{}.nupkg", kind.to_ascii_lowercase()),
            Size: size,
            ..Default::default()
        }
    }

    fn plan(base: &str, target: &str, deltas: &[&str]) -> UpdateInfo {
        UpdateInfo {
            TargetFullRelease: asset(target, "Full", 70),
            BaseRelease: Some(asset(base, "Full", 70)),
            DeltasToTarget: deltas.iter().map(|v| asset(v, "Delta", 5)).collect(),
            IsDowngrade: false,
        }
    }

    /// A feed as the release keeps it: the full packages of 84, 85 and 86, and the deltas of 85 and 86.
    fn feed(deltas: &[&str]) -> Vec<VelopackAsset> {
        let mut f: Vec<_> = ["2.0.0-beta.84", "2.0.0-beta.85", "2.0.0-beta.86"].iter().map(|v| asset(v, "Full", 70)).collect();
        f.extend(deltas.iter().map(|v| asset(v, "Delta", 5)));
        f
    }

    #[test]
    fn a_delta_chain_is_kept_only_when_it_leads_from_the_installed_version() {
        let (b84, b85, b86) = ("2.0.0-beta.84", "2.0.0-beta.85", "2.0.0-beta.86");
        // One version behind: the one delta.
        assert!(delta_chain_ok(&feed(&[b85, b86]), b85, &plan(b85, b86, &[b86])));
        // Two behind, both deltas in the feed: the chain.
        assert!(delta_chain_ok(&feed(&[b85, b86]), b84, &plan(b84, b86, &[b85, b86])));
        // Two behind, the feed kept only the last delta: Velopack's plan is 86's delta over 84's
        // package, which the patch cannot apply.
        assert!(!delta_chain_ok(&feed(&[b86]), b84, &plan(b84, b86, &[b86])));
        // The local package is not the installed version (a package left by an earlier update).
        assert!(!delta_chain_ok(&feed(&[b85, b86]), b85, &plan(b84, b86, &[b85, b86])));
        // The installed version is no longer in the feed: what a delta is built over is unknown.
        let pruned: Vec<_> = feed(&[b85, b86]).into_iter().filter(|a| a.Version != b84).collect();
        assert!(!delta_chain_ok(&pruned, b84, &plan(b84, b86, &[b85, b86])));
        // No base at all (a macOS copy installed from the pkg or the disk image).
        assert!(!delta_chain_ok(&feed(&[b86]), b85, &UpdateInfo { BaseRelease: None, ..plan(b85, b86, &[b86]) }));

        let full = usable_plan(plan(b84, b86, &[b86]), &feed(&[b86]), b84);
        assert!(full.BaseRelease.is_none() && full.DeltasToTarget.is_empty());
        assert_eq!(full.TargetFullRelease.Version, b86);
        assert_eq!(usable_plan(plan(b85, b86, &[b86]), &feed(&[b86]), b85).DeltasToTarget.len(), 1);
    }

    #[test]
    fn the_percent_counts_every_file_and_never_goes_back() {
        let mut p = Plan::new(&plan("2.0.0-beta.84", "2.0.0-beta.86", &["2.0.0-beta.85", "2.0.0-beta.86"]));
        assert_eq!(p.total(), 10);
        assert_eq!(p.percent(0), 0);
        assert_eq!(p.percent(5), 50);
        p.finished = 5;
        assert_eq!(p.percent(4), 90);
        p.finished = 10;
        assert_eq!(p.percent(0), 99, "never 100 before it is ready");
        // The patch failed and the full package (70) joins: the share drops, the percent does not.
        p.files.push(("full".into(), 70));
        assert_eq!(p.percent(0), 99);
        assert_eq!(p.percent(60), 99);
        // Two deltas, the first fails: the full package replaces both, and its end is the plan's end.
        let mut fb = Plan::new(&plan("2.0.0-beta.84", "2.0.0-beta.86", &["2.0.0-beta.85", "2.0.0-beta.86"]));
        fb.start("full", 70);
        assert_eq!(fb.total(), 70);
        fb.finish("full", 70);
        assert!(fb.finished >= fb.total(), "the last byte in is the plan's end: preparing");
        // One delta finished, the patch failed: that delta stays counted.
        let mut fb = Plan::new(&plan("2.0.0-beta.84", "2.0.0-beta.86", &["2.0.0-beta.85", "2.0.0-beta.86"]));
        let first = fb.files[0].0.clone();
        fb.finish(&first, 5);
        assert_eq!(fb.percent(0), 50);
        fb.start("full", 70);
        assert_eq!(fb.total(), 75);
        assert_eq!(fb.percent(0), 50, "the percent does not drop");
        let mut full = Plan::new(&UpdateInfo { BaseRelease: None, DeltasToTarget: vec![], ..plan("2.0.0-beta.85", "2.0.0-beta.86", &[]) });
        assert_eq!(full.total(), 70);
        assert_eq!(full.percent(35), 50);
    }

    #[test]
    fn the_snapshot_says_idle_before_anything() {
        let s = snapshot();
        assert!(s["phase"] == "idle" || s["phase"] == "failed");
    }
}
