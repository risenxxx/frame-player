//! The announcement feed: one signed file on the update host that tells the
//! player what to announce (shared/announce/README.md is the contract).
//!
//! This side does what must not be left to a web page: it fetches the file,
//! verifies the Ed25519 signature over its exact bytes **before** parsing it,
//! refuses a serial lower than the highest it has verified, keeps the verified
//! copy on disk, and decides which entries are for this player — the player,
//! the platform, the version, the dates, the rollout share drawn on this
//! device, and whether Frame Player 2 is already here. The frontend gets only
//! the entries that apply and decides *when* to draw them.
//!
//! **Privacy.** One GET, with the same `FramePlayer/<version>` user agent the
//! catalog's request carries and nothing else: no cookie, no identifier, no
//! query. The rollout number is drawn here and never leaves. With the setting
//! "News and invitations" off the frontend never calls `announce_fetch`, so no
//! request is made at all (the tenth enforcement point in
//! docs/rules/sources-and-privacy.md).
//!
//! **With no feed on the host** (every release before the first publish) the
//! answer is a 404: nothing is drawn, nothing is cached, and one line goes to
//! stderr in a debug build or with the verbose log on.

use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::Digest;
use tauri::AppHandle;

use crate::{logs, portable};

/// Beside `catalog.json` on the update host.
const FEED_URL: &str = "https://updates.frameplayer.app/announce/feed.json";
/// The public keys, live and test — one file both players and the tools read.
const KEYS_JSON: &str = include_str!("../../shared/announce/keys.json");
/// A feed is a few kilobytes; anything near this is not one.
const MAX_FEED: usize = 256 * 1024;
/// An image, a poster or a subtitle file. Video is not fetched here: the page
/// plays it by range requests straight from the host.
const MAX_MEDIA: usize = 16 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(10);
const STATE_DIR: &str = "announce";

/// What the frontend receives: the entries for this player, and what it needs
/// to resolve their relative media paths.
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Announcements {
    pub serial: u64,
    /// The address the feed was read from; relative media resolve against it.
    pub base: String,
    pub entries: Vec<Value>,
    /// Debug builds pointed at a local server: that origin is allowed for media
    /// too. Always `None` in a release build.
    pub dev_origin: Option<String>,
    /// The pair was read and refused. Publishing writes the signature and the
    /// feed one after the other, so a read between the two is refused for a
    /// few seconds; the frontend asks once more a few minutes later rather
    /// than drawing nothing for six hours.
    pub refused: bool,
}

// ---- Keys and signatures ----------------------------------------------------

#[derive(Deserialize)]
struct KeyFile {
    live: Vec<String>,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    test: String,
}

fn decode_key(b64: &str) -> Option<[u8; 32]> {
    base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .ok()?
        .try_into()
        .ok()
}

/// The keys this build accepts: the live ones always, the test key only in a
/// debug build — a release can never be talked into trusting it.
fn trusted_keys() -> Vec<[u8; 32]> {
    let Ok(file) = serde_json::from_str::<KeyFile>(KEYS_JSON) else {
        return Vec::new();
    };
    #[allow(unused_mut)]
    let mut keys: Vec<[u8; 32]> = file.live.iter().filter_map(|k| decode_key(k)).collect();
    #[cfg(debug_assertions)]
    keys.extend(decode_key(&file.test));
    keys
}

/// Ed25519 over the exact bytes served. `sig` is the `.sig` file: base64, one
/// line, surrounding whitespace ignored.
pub fn verify(body: &[u8], sig: &str, keys: &[[u8; 32]]) -> bool {
    let Ok(sig) = base64::engine::general_purpose::STANDARD.decode(sig.trim()) else {
        return false;
    };
    if sig.len() != 64 {
        return false;
    }
    keys.iter().any(|key| {
        ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key)
            .verify(body, &sig)
            .is_ok()
    })
}

/// What a fetched or cached pair of files amounts to.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    /// Verified, format 1, not older than what was seen: use it.
    Accept { serial: u64, feed: Value },
    /// Verified, but older than a feed already verified from this address.
    Rollback { serial: u64, highest: u64 },
    /// A bad signature, an unknown format, a body that is not a feed.
    Refuse(&'static str),
}

pub fn judge(body: &[u8], sig: &str, keys: &[[u8; 32]], highest: Option<u64>) -> Verdict {
    if body.len() > MAX_FEED {
        return Verdict::Refuse("too large");
    }
    if !verify(body, sig, keys) {
        return Verdict::Refuse("signature");
    }
    let Ok(feed) = serde_json::from_slice::<Value>(body) else {
        return Verdict::Refuse("not json");
    };
    if feed.get("format").and_then(Value::as_u64) != Some(1) {
        return Verdict::Refuse("format");
    }
    let Some(serial) = feed.get("serial").and_then(Value::as_u64).filter(|s| *s > 0) else {
        return Verdict::Refuse("serial");
    };
    if !feed.get("entries").is_some_and(Value::is_array) {
        return Verdict::Refuse("entries");
    }
    match highest {
        Some(highest) if serial < highest => Verdict::Rollback { serial, highest },
        _ => Verdict::Accept { serial, feed },
    }
}

// ---- Targeting --------------------------------------------------------------

/// Everything an entry's `for` is compared against.
#[derive(Debug, Clone)]
pub struct Target {
    pub player: &'static str,
    pub platform: &'static str,
    pub version: String,
    /// Unix seconds.
    pub now: i64,
    /// This device's draw, in [0, 100).
    pub draw: f64,
    pub v2_installed: bool,
}

/// Whether an entry is for this player. Anything malformed in `for` means no:
/// an entry a player cannot read is an entry it does not show.
pub fn applies(entry: &Value, t: &Target) -> bool {
    let Some(id) = entry.get("id").and_then(Value::as_str) else {
        return false;
    };
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return false;
    }
    let Some(f) = entry.get("for").and_then(Value::as_object) else {
        return false;
    };
    let listed = |key: &str, want: &str, required: bool| match f.get(key) {
        None => !required,
        Some(Value::Array(items)) => items.iter().any(|v| v.as_str() == Some(want)),
        Some(_) => false,
    };
    if !listed("player", t.player, true) || !listed("platform", t.platform, false) {
        return false;
    }
    let version = |key: &str| f.get(key).map(|v| v.as_str().and_then(parse_version));
    match version("minVersion") {
        Some(None) => return false,
        Some(Some(min)) if cmp_version(&parse_version(&t.version).unwrap_or_default(), &min).is_lt() => return false,
        _ => {}
    }
    match version("maxVersion") {
        Some(None) => return false,
        Some(Some(max)) if cmp_version(&parse_version(&t.version).unwrap_or_default(), &max).is_gt() => return false,
        _ => {}
    }
    let time = |key: &str| f.get(key).map(|v| v.as_str().and_then(parse_time));
    match time("from") {
        Some(None) => return false,
        Some(Some(from)) if t.now < from => return false,
        _ => {}
    }
    match time("until") {
        Some(None) => return false,
        Some(Some(until)) if t.now >= until => return false,
        _ => {}
    }
    match f.get("rollout") {
        None => {}
        Some(v) => match v.as_f64() {
            Some(share) if (0.0..=100.0).contains(&share) => {
                if t.draw >= share {
                    return false;
                }
            }
            _ => return false,
        },
    }
    match f.get("notIfInstalled") {
        None => {}
        Some(v) if v.as_str() == Some("frameplayer2") => {
            if t.v2_installed {
                return false;
            }
        }
        // A product this build does not know how to look for: better silent
        // than an invitation to install something already installed.
        Some(_) => return false,
    }
    true
}

/// `x.y.z` with an optional pre-release; build metadata ignored.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Version {
    core: [u64; 3],
    pre: Vec<String>,
}

pub fn parse_version(s: &str) -> Option<Version> {
    let s = s.split('+').next()?;
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, p.split('.').map(str::to_owned).collect()),
        None => (s, Vec::new()),
    };
    let mut parts = core.split('.');
    let mut out = [0u64; 3];
    for slot in &mut out {
        *slot = parts.next()?.parse().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(Version { core: out, pre })
}

/// Semver precedence: a pre-release is lower than its release, numeric
/// identifiers compare as numbers and below alphanumeric ones.
pub fn cmp_version(a: &Version, b: &Version) -> std::cmp::Ordering {
    use std::cmp::Ordering::*;
    match a.core.cmp(&b.core) {
        Equal => {}
        o => return o,
    }
    match (a.pre.is_empty(), b.pre.is_empty()) {
        (true, true) => return Equal,
        (true, false) => return Greater,
        (false, true) => return Less,
        _ => {}
    }
    for (x, y) in a.pre.iter().zip(&b.pre) {
        let o = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(x), Ok(y)) => x.cmp(&y),
            (Ok(_), Err(_)) => Less,
            (Err(_), Ok(_)) => Greater,
            _ => x.cmp(y),
        };
        if o != Equal {
            return o;
        }
    }
    a.pre.len().cmp(&b.pre.len())
}

/// RFC 3339 / ISO 8601 with a zone (`Z` or `±hh:mm`), to Unix seconds.
/// Fractions are accepted and dropped. A time without a zone is refused: an
/// announcement that starts "at nine" starts at nine *somewhere*.
pub fn parse_time(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> { s.get(r)?.parse().ok() };
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, se) = (num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        rest = &frac[digits..];
    }
    let offset = match rest {
        "Z" | "z" => 0,
        _ => {
            let sign = match rest.as_bytes().first()? {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let r = &rest[1..];
            if r.len() != 5 || r.as_bytes()[2] != b':' {
                return None;
            }
            let oh: i64 = r[0..2].parse().ok()?;
            let om: i64 = r[3..5].parse().ok()?;
            sign * (oh * 3600 + om * 60)
        }
    };
    // Howard Hinnant's days-from-civil.
    let (yy, m) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * m + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + se - offset)
}

// ---- Hosts ------------------------------------------------------------------

/// Media (images, posters, subtitles) come only from the product's own domain,
/// over https. Compiled in; a feed cannot widen it.
pub fn media_allowed(url: &str, dev_origin: Option<&str>) -> bool {
    if let Some(origin) = dev_origin {
        if url.starts_with(&format!("{origin}/")) {
            return true;
        }
    }
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    // No userinfo, no port: neither has a reason to be in a link of ours.
    if host.contains('@') || host.contains(':') {
        return false;
    }
    let host = host.to_ascii_lowercase();
    host == "frameplayer.app" || host.ends_with(".frameplayer.app")
}

// ---- State on disk ----------------------------------------------------------

#[derive(Serialize, Deserialize, Default)]
struct State {
    /// The highest serial verified, per feed address — a developer build read
    /// from a test address must not lock out the live one, or the other way.
    #[serde(default)]
    serials: std::collections::BTreeMap<String, u64>,
    /// This device's rollout draw, in [0, 100). Drawn once, never sent.
    #[serde(default)]
    draw: Option<f64>,
    /// Which address the cached pair came from.
    #[serde(default)]
    cached_from: Option<String>,
}

fn state_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = portable::data_dir(app).ok()?.join(STATE_DIR);
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn load_state(dir: &std::path::Path) -> State {
    std::fs::read(dir.join("state.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_state(dir: &std::path::Path, state: &State) {
    if let Ok(bytes) = serde_json::to_vec(state) {
        let tmp = dir.join("state.json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, dir.join("state.json"));
        }
    }
}

fn draw(dir: &std::path::Path, state: &mut State) -> f64 {
    if let Some(d) = state.draw.filter(|d| (0.0..100.0).contains(d)) {
        return d;
    }
    let d = rand::random::<f64>() * 100.0;
    state.draw = Some(d);
    save_state(dir, state);
    d
}

fn drop_cache(dir: &std::path::Path, state: &mut State) {
    let _ = std::fs::remove_file(dir.join("feed.json"));
    let _ = std::fs::remove_file(dir.join("feed.json.sig"));
    state.cached_from = None;
    save_state(dir, state);
}

// ---- The address ------------------------------------------------------------

/// The feed's address. `FP_ANNOUNCE_URL` points a debug build at a test feed
/// (or a local server); a release build has no override, exactly like the
/// update endpoint.
fn feed_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("FP_ANNOUNCE_URL") {
        if url.starts_with("https://") || url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost") {
            return url;
        }
    }
    FEED_URL.to_owned()
}

/// The loopback origin a debug build was pointed at, which media may also come
/// from. `None` for the real host and always in a release build.
fn dev_origin(url: &str) -> Option<String> {
    if !cfg!(debug_assertions) || !url.starts_with("http://") {
        return None;
    }
    let rest = &url["http://".len()..];
    let host = rest.split('/').next()?;
    Some(format!("http://{host}"))
}

fn say(line: &str) {
    if cfg!(debug_assertions) || logs::verbose() {
        eprintln!("[announce] {line}");
    }
}

// ---- Frame Player 2 ---------------------------------------------------------

/// Whether Frame Player 2 is installed here. Windows: its uninstall entry
/// (Velopack writes it under the package id, per user). macOS: Launch Services
/// knows its bundle id, wherever the bundle is.
pub fn v2_installed() -> bool {
    #[cfg(windows)]
    {
        const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\FramePlayer2";
        windows_registry::CURRENT_USER.open(KEY).is_ok() || windows_registry::LOCAL_MACHINE.open(KEY).is_ok()
    }
    #[cfg(target_os = "macos")]
    {
        use objc2::msg_send;
        use objc2::rc::Retained;
        use objc2::runtime::{AnyClass, AnyObject};
        use objc2_foundation::NSString;
        let Some(class) = AnyClass::get(c"NSWorkspace") else {
            return false;
        };
        let id = NSString::from_str("app.frameplayer2");
        // SAFETY: `+sharedWorkspace` returns the shared instance;
        // `-URLForApplicationWithBundleIdentifier:` takes an NSString and
        // returns an NSURL or nil. Both are documented as usable off the
        // main thread.
        unsafe {
            let ws: Retained<AnyObject> = msg_send![class, sharedWorkspace];
            let url: Option<Retained<AnyObject>> = msg_send![&*ws, URLForApplicationWithBundleIdentifier: &*id];
            url.is_some()
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        false
    }
}

// ---- The very first start ----------------------------------------------------

static FIRST_START: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether this launch is the installation's first: no announcement then. Read
/// before the window exists, so before the frontend writes `mpv.conf` for this
/// launch — the same signal, and the same reason, as install_count.rs. An
/// installation that updates into this version has its `mpv.conf` already and
/// is not mistaken for a new one.
pub fn note_first_start(app: &AppHandle) {
    let first = portable::config_dir(app).is_ok_and(|dir| !dir.join("mpv.conf").exists());
    FIRST_START.store(first, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub fn announce_first_start() -> bool {
    FIRST_START.load(std::sync::atomic::Ordering::Relaxed)
}

// ---- Putting it together ----------------------------------------------------

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else {
        "windows"
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The entries of a verified feed that are for this player, highest priority
/// first (a stable sort: equal priorities keep the feed's order).
pub fn select(feed: &Value, target: &Target) -> Vec<Value> {
    let mut entries: Vec<Value> = feed
        .get("entries")
        .and_then(Value::as_array)
        .map(|a| a.iter().take(16).filter(|e| applies(e, target)).cloned().collect())
        .unwrap_or_default();
    entries.sort_by_key(|e| std::cmp::Reverse(e.get("priority").and_then(Value::as_i64).unwrap_or(0)));
    entries
}

fn answer(app: &AppHandle, feed: &Value, serial: u64, url: &str, draw: f64) -> Announcements {
    let target = Target {
        player: "v1",
        platform: platform(),
        version: app.package_info().version.to_string(),
        now: now(),
        draw,
        v2_installed: v2_installed(),
    };
    Announcements {
        serial,
        base: url.to_owned(),
        entries: select(feed, &target),
        dev_origin: dev_origin(url),
        refused: false,
    }
}

/// The verified copy on disk, re-verified (a file on disk is not trusted more
/// than the host). Empty when there is none or it came from another address.
fn from_cache(app: &AppHandle, dir: &std::path::Path, state: &mut State, url: &str) -> Announcements {
    if state.cached_from.as_deref() != Some(url) {
        return Announcements::default();
    }
    let (Ok(body), Ok(sig)) = (std::fs::read(dir.join("feed.json")), std::fs::read_to_string(dir.join("feed.json.sig"))) else {
        return Announcements::default();
    };
    match judge(&body, &sig, &trusted_keys(), state.serials.get(url).copied()) {
        Verdict::Accept { serial, feed } => {
            let d = draw(dir, state);
            answer(app, &feed, serial, url, d)
        }
        _ => {
            drop_cache(dir, state);
            Announcements::default()
        }
    }
}

/// What the cache holds, without a request. Called before the window is shown,
/// so the start screen is complete in its first frame.
#[tauri::command]
pub async fn announce_cached(app: AppHandle) -> Announcements {
    let url = feed_url();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(dir) = state_dir(&app) else {
            return Announcements::default();
        };
        let mut state = load_state(&dir);
        from_cache(&app, &dir, &mut state, &url)
    })
    .await
    .unwrap_or_default()
}

enum Fetched {
    Pair(Vec<u8>, String),
    Missing,
    Offline(String),
}

async fn fetch(url: &str) -> Fetched {
    let client = match reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .build()
    {
        Ok(c) => c,
        Err(e) => return Fetched::Offline(e.to_string()),
    };
    let get = |u: String| {
        let client = client.clone();
        async move {
            let r = client.get(&u).send().await.map_err(|e| e.to_string())?;
            let status = r.status();
            if status == reqwest::StatusCode::NOT_FOUND {
                return Ok(None);
            }
            if !status.is_success() {
                return Err(format!("HTTP {status}"));
            }
            if r.content_length().is_some_and(|n| n as usize > MAX_FEED) {
                return Err("too large".to_owned());
            }
            let bytes = r.bytes().await.map_err(|e| e.to_string())?;
            Ok(Some(bytes.to_vec()))
        }
    };
    let (body, sig) = tokio::join!(get(url.to_owned()), get(format!("{url}.sig")));
    match (body, sig) {
        (Ok(Some(body)), Ok(Some(sig))) => Fetched::Pair(body, String::from_utf8_lossy(&sig).into_owned()),
        // A feed with no signature is as good as a bad one; no feed is no feed.
        (Ok(None), _) => Fetched::Missing,
        (Ok(Some(_)), Ok(None)) => Fetched::Pair(Vec::new(), String::new()),
        (Err(e), _) | (_, Err(e)) => Fetched::Offline(e),
    }
}

/// Read the feed from the host, verify it, keep it, and answer with what is
/// for this player. Only ever called while "News and invitations" is on.
#[tauri::command]
pub async fn announce_fetch(app: AppHandle) -> Announcements {
    let url = feed_url();
    let fetched = fetch(&url).await;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(dir) = state_dir(&app) else {
            return Announcements::default();
        };
        let mut state = load_state(&dir);
        match fetched {
            Fetched::Offline(e) => {
                say(&format!("not reached ({e}); using what was verified before"));
                from_cache(&app, &dir, &mut state, &url)
            }
            Fetched::Missing => {
                say("no feed published");
                drop_cache(&dir, &mut state);
                Announcements::default()
            }
            Fetched::Pair(body, sig) => match judge(&body, &sig, &trusted_keys(), state.serials.get(&url).copied()) {
                Verdict::Accept { serial, feed } => {
                    let written = std::fs::write(dir.join("feed.json"), &body).is_ok()
                        && std::fs::write(dir.join("feed.json.sig"), sig.trim()).is_ok();
                    state.serials.insert(url.clone(), serial);
                    state.cached_from = written.then(|| url.clone());
                    save_state(&dir, &state);
                    let d = draw(&dir, &mut state);
                    answer(&app, &feed, serial, &url, d)
                }
                Verdict::Rollback { serial, highest } => {
                    say(&format!("refused serial {serial}: {highest} was verified before"));
                    from_cache(&app, &dir, &mut state, &url)
                }
                Verdict::Refuse(why) => {
                    say(&format!("refused ({why}); nothing is drawn"));
                    drop_cache(&dir, &mut state);
                    Announcements { refused: true, ..Default::default() }
                }
            },
        }
    })
    .await
    .unwrap_or_default()
}

/// An image, a poster or a subtitle file named by a verified entry, fetched by
/// the host so the page needs no network of its own and no CORS. Only from
/// the allowed hosts; with `sha256` the bytes must match it.
#[tauri::command]
pub async fn announce_media(url: String, sha256: Option<String>) -> Result<tauri::ipc::Response, String> {
    let dev = dev_origin(&feed_url());
    if !media_allowed(&url, dev.as_deref()) {
        return Err("host not allowed".into());
    }
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let r = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status()));
    }
    if r.content_length().is_some_and(|n| n as usize > MAX_MEDIA) {
        return Err("too large".into());
    }
    let bytes = r.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_MEDIA {
        return Err("too large".into());
    }
    if let Some(want) = sha256 {
        let got = hex(&sha2::Sha256::digest(&bytes));
        if !got.eq_ignore_ascii_case(want.trim()) {
            return Err("checksum".into());
        }
    }
    Ok(tauri::ipc::Response::new(bytes.to_vec()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const VECTORS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../shared/announce/vectors");

    fn vector(name: &str) -> (Vec<u8>, String) {
        let body = std::fs::read(format!("{VECTORS}/{name}.json")).unwrap();
        let sig = std::fs::read_to_string(format!("{VECTORS}/{name}.json.sig")).unwrap();
        (body, sig)
    }

    fn expect() -> Value {
        serde_json::from_slice(&std::fs::read(format!("{VECTORS}/expect.json")).unwrap()).unwrap()
    }

    fn test_key() -> Vec<[u8; 32]> {
        let file: KeyFile = serde_json::from_str(KEYS_JSON).unwrap();
        vec![decode_key(&file.test).unwrap()]
    }

    fn target() -> Target {
        let e = expect();
        let t = &e["target"];
        Target {
            player: "v1",
            platform: if t["platform"] == "windows" { "windows" } else { "macos" },
            version: t["version"].as_str().unwrap().to_owned(),
            now: parse_time(t["now"].as_str().unwrap()).unwrap(),
            draw: t["draw"].as_f64().unwrap(),
            v2_installed: false,
        }
    }

    #[test]
    fn valid_feed_verifies_and_selects() {
        let (body, sig) = vector("valid");
        let e = expect();
        let Verdict::Accept { serial, feed } = judge(&body, &sig, &test_key(), None) else {
            panic!("valid feed refused");
        };
        assert_eq!(serial, e["valid"]["serial"].as_u64().unwrap());
        let ids: Vec<String> = select(&feed, &target())
            .iter()
            .map(|x| x["id"].as_str().unwrap().to_owned())
            .collect();
        let want: Vec<String> = serde_json::from_value(e["valid"]["selected"].clone()).unwrap();
        assert_eq!(ids, want);
    }

    #[test]
    fn tampered_feed_is_refused() {
        let (body, sig) = vector("tampered");
        assert_eq!(judge(&body, &sig, &test_key(), None), Verdict::Refuse("signature"));
    }

    #[test]
    fn no_key_no_feed() {
        let (body, sig) = vector("valid");
        assert_eq!(judge(&body, &sig, &[], None), Verdict::Refuse("signature"));
        assert_eq!(judge(&body, "not base64!", &test_key(), None), Verdict::Refuse("signature"));
    }

    #[test]
    fn lower_serial_is_refused_after_a_higher_one() {
        let (body, sig) = vector("valid");
        let Verdict::Accept { serial: high, .. } = judge(&body, &sig, &test_key(), None) else { panic!() };
        let (body, sig) = vector("lower-serial");
        assert!(matches!(judge(&body, &sig, &test_key(), None), Verdict::Accept { .. }));
        assert_eq!(
            judge(&body, &sig, &test_key(), Some(high)),
            Verdict::Rollback { serial: high - 1, highest: high }
        );
        // The same serial again is the same feed read twice, not a rollback.
        let (body, sig) = vector("valid");
        assert!(matches!(judge(&body, &sig, &test_key(), Some(high)), Verdict::Accept { .. }));
    }

    #[test]
    fn unknown_format_draws_nothing() {
        let (body, sig) = vector("unknown-format");
        assert_eq!(judge(&body, &sig, &test_key(), None), Verdict::Refuse("format"));
    }

    #[test]
    fn unknown_block_passes_verification() {
        // Skipping the block is the frontend's (feed.test.ts); here the entry
        // must survive intact.
        let (body, sig) = vector("unknown-block");
        let Verdict::Accept { feed, .. } = judge(&body, &sig, &test_key(), None) else { panic!() };
        assert_eq!(select(&feed, &target()).len(), 1);
    }

    #[test]
    fn release_keys_never_include_the_test_key() {
        let file: KeyFile = serde_json::from_str(KEYS_JSON).unwrap();
        assert!(file.live.len() <= 2, "at most two live keys");
        assert!(!file.live.contains(&file.test), "the test key is never a live key");
    }

    fn entry(f: Value) -> Value {
        serde_json::json!({ "id": "x", "for": f })
    }

    #[test]
    fn targeting() {
        let t = target();
        assert!(applies(&entry(serde_json::json!({ "player": ["v1"] })), &t));
        assert!(!applies(&entry(serde_json::json!({ "player": ["v2"] })), &t));
        assert!(!applies(&entry(serde_json::json!({})), &t), "the player is required");
        assert!(!applies(&entry(serde_json::json!({ "player": ["v1"], "platform": ["linux"] })), &t));
        let v = |min: &str| entry(serde_json::json!({ "player": ["v1"], "minVersion": min }));
        assert!(applies(&v(&t.version), &t));
        assert!(!applies(&v("99.0.0"), &t));
        assert!(!applies(&v("not a version"), &t));
        let max = entry(serde_json::json!({ "player": ["v1"], "maxVersion": "1.0.0" }));
        assert!(!applies(&max, &t));
        let dated = |from: &str, until: &str| entry(serde_json::json!({ "player": ["v1"], "from": from, "until": until }));
        assert!(applies(&dated("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z"), &t));
        assert!(!applies(&dated("2100-01-01T00:00:00Z", "2101-01-01T00:00:00Z"), &t));
        assert!(!applies(&dated("2000-01-01T00:00:00Z", "2001-01-01T00:00:00Z"), &t));
        assert!(!applies(&dated("2000-01-01", "2100-01-01T00:00:00Z"), &t), "a date with no time and zone");
        let share = |r: f64| entry(serde_json::json!({ "player": ["v1"], "rollout": r }));
        assert!(applies(&share(t.draw + 0.1), &t));
        assert!(!applies(&share(t.draw), &t));
        assert!(!applies(&share(0.0), &t));
        assert!(applies(&share(100.0), &t));
        let v2 = entry(serde_json::json!({ "player": ["v1"], "notIfInstalled": "frameplayer2" }));
        assert!(applies(&v2, &t));
        assert!(!applies(&v2, &Target { v2_installed: true, ..t.clone() }));
        let other = entry(serde_json::json!({ "player": ["v1"], "notIfInstalled": "something-else" }));
        assert!(!applies(&other, &t));
        let bad_id = serde_json::json!({ "id": "Bad Id", "for": { "player": ["v1"] } });
        assert!(!applies(&bad_id, &t));
    }

    #[test]
    fn versions() {
        let p = |s| parse_version(s).unwrap();
        assert!(cmp_version(&p("1.51.0"), &p("1.52.0")).is_lt());
        assert!(cmp_version(&p("2.0.0-beta.2"), &p("2.0.0-beta.10")).is_lt());
        assert!(cmp_version(&p("2.0.0-beta.13"), &p("2.0.0")).is_lt());
        assert!(cmp_version(&p("2.0.0-alpha"), &p("2.0.0-alpha.1")).is_lt());
        assert!(cmp_version(&p("1.0.0+build"), &p("1.0.0")).is_eq());
        assert!(parse_version("1.2").is_none());
        assert!(parse_version("1.2.3.4").is_none());
    }

    #[test]
    fn times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-12-10T09:00:00Z"), Some(1_796_893_200));
        assert_eq!(parse_time("2026-12-10T12:00:00+03:00"), Some(1_796_893_200));
        assert_eq!(parse_time("2026-12-10T09:00:00.250Z"), Some(1_796_893_200));
        assert_eq!(parse_time("2026-12-10T09:00:00"), None);
        assert_eq!(parse_time("2026-13-10T09:00:00Z"), None);
    }

    #[test]
    fn hosts() {
        assert!(media_allowed("https://updates.frameplayer.app/announce/media/a.webp", None));
        assert!(media_allowed("https://frameplayer.app/x", None));
        assert!(!media_allowed("http://updates.frameplayer.app/x", None));
        assert!(!media_allowed("https://frameplayer.app.evil.example/x", None));
        assert!(!media_allowed("https://evilframeplayer.app/x", None));
        assert!(!media_allowed("https://user@frameplayer.app/x", None));
        assert!(!media_allowed("https://frameplayer.app:8443/x", None));
        assert!(media_allowed("http://127.0.0.1:8787/media/a.webp", Some("http://127.0.0.1:8787")));
        assert!(!media_allowed("http://127.0.0.1:9999/a", Some("http://127.0.0.1:8787")));
    }
}
