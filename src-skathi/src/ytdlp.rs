//! `native:ytdlp`: yt-dlp, which mpv's ytdl hook runs to open a web page's video — where it is,
//! whether it is the player's own copy, installing that copy and updating it.
//!
//! **Began as version 1's yt-dlp commands** (`ytdlp_path`, `ytdlp_status`, `ytdlp_install`,
//! `ytdlp_update` in `src-tauri/src/lib.rs`). What differs: no Tauri (the calls are this module's,
//! the download runs on `net_runtime.rs`); the copy is in version 2's data folder
//! (`commands::data_dir`, `bin/`), so version 1's copy is never used or updated from here; the path is
//! not prepended to `PATH` (mpv and Skathi read the environment from threads of their own, and
//! changing it under them is not safe; the hook runs the absolute path it is given, which version 1
//! measured); and on Windows yt-dlp runs with no console window of its own.
//!
//! The page hands the path to mpv itself (`ytdl_hook-ytdl_path` in `script-opts`,
//! `lib/player/ytdlp.svelte.ts`), at the creation of mpv and after an install, so nothing here talks
//! to mpv.
//!
//! How each call is answered: `ytdlp_status` only looks at a few paths, a moment of the disk, and is a
//! `#[task]`; installing waits on the network and on running the download, updating on yt-dlp's own
//! updater, so both are started with a number and answered by the `done` event `{id, ok, value |
//! error}`, with the download's percent as the `progress` event between.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{json, Value};

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

fn emit(event: &str, data: &Value) {
    if let Some(ui) = UI.get() {
        let _ = ui.emit_to("ytdlp", event, data);
    }
}

#[cfg(windows)]
const BIN: &str = "yt-dlp.exe";
#[cfg(not(windows))]
const BIN: &str = "yt-dlp";

/// The release asset for this system. macOS gets one universal binary; Windows has a build per
/// architecture.
#[cfg(target_os = "macos")]
const ASSET: &str = "yt-dlp_macos";
#[cfg(all(windows, target_arch = "aarch64"))]
const ASSET: &str = "yt-dlp_arm64.exe";
#[cfg(all(windows, not(target_arch = "aarch64")))]
const ASSET: &str = "yt-dlp.exe";
#[cfg(not(any(target_os = "macos", windows)))]
const ASSET: &str = "yt-dlp";

const RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";

fn download_url() -> String {
    format!("{RELEASE}/{ASSET}")
}

/// The checksums yt-dlp publishes with each release, the file its own updater checks against.
fn sums_url() -> String {
    format!("{RELEASE}/SHA2-256SUMS")
}

/// The SHA-256 `SHA2-256SUMS` gives for `asset` (lines of `<hex>  <name>`, a `*` before a binary
/// name allowed), lower-case.
fn sum_for(sums: &str, asset: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let (hex, name) = line.trim().split_once(char::is_whitespace)?;
        let name = name.trim_start().trim_start_matches('*');
        (name == asset && hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hex.to_ascii_lowercase())
    })
}

fn sha256_hex(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// Where our own copy goes: the data folder, because that is the only place we may write to
/// afterwards. A binary inside a macOS `.app` cannot be replaced without invalidating the bundle's
/// signature, and Velopack replaces the Windows install folder at every update; being able to
/// overwrite it is the entire point, since yt-dlp updates itself in place.
fn managed_path() -> PathBuf {
    crate::commands::data_dir().join("bin").join(BIN)
}

/// Every place yt-dlp may be, in the order they are believed: our own copy first (the one we can keep
/// current, and a stale yt-dlp is the failure people actually hit), then the `PATH` this process
/// got (a viewer who set it up deliberately wins over the guesses), then where people install it.
///
/// mpv's ytdl hook looks for `yt-dlp` in `PATH`, which is exactly what a GUI application does not
/// have: launched from Finder or Explorer a process inherits the session's minimal environment, not
/// the shell's, so a perfectly good `~/bin/yt-dlp` or `/opt/homebrew/bin/yt-dlp` is invisible to it.
/// Hence probing these and handing mpv an absolute path.
fn candidates(managed: PathBuf, path_var: Option<&std::ffi::OsStr>, home: Option<&Path>, local_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut list = vec![managed];
    if let Some(path) = path_var {
        list.extend(std::env::split_paths(path).map(|dir| dir.join(BIN)));
    }
    if let Some(home) = home {
        list.extend(["bin", ".local/bin"].iter().map(|dir| home.join(dir).join(BIN)));
    }
    if cfg!(target_os = "macos") {
        list.extend(["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"].iter().map(|dir| Path::new(dir).join(BIN)));
    }
    if let Some(local) = local_app_data {
        // winget's links and the usual drop-in folder.
        list.push(local.join("Microsoft").join("WinGet").join("Links").join(BIN));
        list.push(local.join("Programs").join(BIN));
    }
    list
}

/// A file that can be run: on macOS one with an execute bit.
fn runnable(path: &Path) -> bool {
    path.metadata().is_ok_and(|m| m.is_file() && executable(&m))
}

#[cfg(unix)]
fn executable(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn executable(_meta: &std::fs::Metadata) -> bool {
    true
}

/// The yt-dlp to use, or `None`.
///
/// Checked by looking, **not** by running. Running it would be the surer test, but measured on a
/// macOS universal build `yt-dlp --version` takes **11 seconds**: the binary is a 36 MB PyInstaller
/// bundle that unpacks itself and is checked by the system at every start. A broken binary is
/// caught where it matters instead: the link fails and the dialog offers to install or update it.
/// A downloaded copy IS run once, in `install`, where the wait is expected and worth it.
fn find() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    let local = if cfg!(windows) { std::env::var_os("LOCALAPPDATA").map(PathBuf::from) } else { None };
    let path = std::env::var_os("PATH");
    candidates(managed_path(), path.as_deref(), home.as_deref(), local.as_deref())
        .into_iter()
        .find(|p| runnable(p))
}

/// `{path, managed, version}` as version 1 answers it. `managed`: the copy is ours, and therefore the
/// only one we may update (a Homebrew or pip install belongs to its package manager, and `-U` there
/// either refuses or fights it). `version` is always null here: reading it means running yt-dlp,
/// the 11-second call this path exists to avoid; it is said after an install or an update.
fn status() -> Value {
    let found = find();
    let managed = found.as_deref() == Some(managed_path().as_path());
    json!({ "path": found.map(|p| p.to_string_lossy().into_owned()), "managed": managed, "version": Value::Null })
}

/// A yt-dlp run with no input, and on Windows without a console window of its own.
fn command(path: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new(path);
    cmd.stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// The version a copy says it is, or `None` when it does not run.
fn version_of(path: &Path) -> Option<String> {
    let out = command(path).arg("--version").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!v.is_empty()).then_some(v)
}

/// The whole percent `received` is of `total`, when the size is known.
fn percent(received: u64, total: u64) -> Option<u64> {
    (received.saturating_mul(100)).checked_div(total).map(|p| p.min(100))
}

/// Puts the downloaded bytes at `target`: written beside it and renamed, so an interrupted write
/// cannot leave a half-file that later looks like a working install, and made executable.
fn put(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension("part");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// One install or update at a time: both write the same file.
static BUSY: AtomicBool = AtomicBool::new(false);

struct Busy;
impl Busy {
    fn take() -> Result<Busy, String> {
        BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).map(|_| Busy).map_err(|_| "busy".to_string())
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

/// Downloads yt-dlp into the data folder; the version it says it is.
///
/// Only the first copy is fetched here; keeping it current is yt-dlp's own job (`update`). The
/// download is checked against `SHA2-256SUMS` of the latest release before anything runs it, the
/// comparison yt-dlp's own updater makes (both are read from "latest": a release published between
/// the two requests fails the check, and a second try gets a matching pair). It is then written
/// beside our copy, run there once, and only a copy that runs replaces the one in place; a failure
/// leaves an existing copy as it was. Writing the bytes ourselves means the file never gets macOS's
/// `com.apple.quarantine`: that is applied by downloading applications through LaunchServices, not
/// by a plain write.
async fn install() -> Result<String, String> {
    let _busy = Busy::take()?;
    download(managed_path()).await
}

/// `install`'s work, under a `Busy` its caller holds: fetched, checked against the release's
/// checksum and published over `target` — nothing of what is already there is run.
async fn download(target: PathBuf) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("FramePlayer/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        // No limit on the whole: 36 MB over a slow link takes what it takes. A link that stalls does not.
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let sums = client
        .get(sums_url())
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let expected = sum_for(&sums, ASSET).ok_or_else(|| format!("no checksum for {ASSET} in the release"))?;
    let response = client.get(download_url()).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;

    // Streamed rather than collected in one call, so the button can show a figure: a button that
    // says "downloading…" for a minute is indistinguishable from one that has hung.
    let total = response.content_length().unwrap_or(0);
    let mut bytes: Vec<u8> = Vec::with_capacity(total.min(256 << 20) as usize);
    let mut stream = response.bytes_stream();
    let mut last = None;
    while let Some(chunk) = futures_util::StreamExt::next(&mut stream).await {
        bytes.extend_from_slice(&chunk.map_err(|e| e.to_string())?);
        // Every whole percent, not every chunk: chunks arrive in the thousands.
        let now = percent(bytes.len() as u64, total);
        if now.is_some() && now != last {
            last = now;
            emit("progress", &json!(now));
        }
    }

    if sha256_hex(&bytes) != expected {
        return Err("the download does not match the release's checksum".into());
    }

    crate::net_runtime::spawn_blocking(move || publish(&target, &bytes)).await.map_err(|e| e.to_string())?
}

/// Puts `bytes` beside `target` under a name of their own, runs that, and moves it over `target`
/// only once it said its version: a file of the right size can still be a build for the wrong
/// architecture. On a failure the staged file goes and `target` is left as it was.
///
/// The staged name is this operation's own (the process and a counter): another player sharing the
/// data folder can be doing the same at the same moment, and `Busy` only holds within one process.
fn publish(target: &Path, bytes: &[u8]) -> Result<String, String> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let staged = target.with_file_name(format!("yt-dlp-staged-{}-{n}{}", std::process::id(), std::env::consts::EXE_SUFFIX));
    put(&staged, bytes)?;
    let Some(version) = version_of(&staged) else {
        let _ = std::fs::remove_file(&staged);
        return Err("the downloaded file does not run".to_string());
    };
    std::fs::rename(&staged, target).map_err(|e| {
        let _ = std::fs::remove_file(&staged);
        e.to_string()
    })?;
    Ok(version)
}

/// Updates our own copy with yt-dlp's own updater; the version after it.
///
/// Deliberately not a download: `-U` fetches the release, compares it with the SHA-256 in the
/// `SHA2-256SUMS` published with it when that file has an entry for it (a release without one is
/// installed unchecked: the updater only warns), and replaces the binary in place. The version is
/// then read by running the new copy, as `install` does. Writing that ourselves would mean
/// reimplementing what the people who ship it maintain.
///
/// A copy that does not run afterwards — broken by the update, or before it, so that `-U` could
/// not start — is replaced the way `install` puts the first one there: a fresh download checked
/// against the release's checksum, which never runs the broken binary.
async fn update() -> Result<String, String> {
    let _busy = Busy::take()?;
    let path = managed_path();
    if !path.is_file() {
        return Err("not our copy".to_string());
    }
    let ran = path.clone();
    let after = crate::net_runtime::spawn_blocking(move || {
        let failure = match command(&ran).arg("-U").output() {
            Ok(out) if out.status.success() => None,
            Ok(out) => Some(String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("update failed").to_string()),
            Err(e) => Some(e.to_string()),
        };
        match (version_of(&ran), failure) {
            (Some(version), None) => Ok(Some(version)),
            (Some(_), Some(failure)) => Err(failure),
            (None, _) => Ok(None),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    match after {
        Some(version) => Ok(version),
        None => download(path).await,
    }
}

/// Run `work` on the network runtime and answer the page's call `id` with the `done` event.
fn job<F>(id: f64, work: F)
where
    F: std::future::Future<Output = Result<String, String>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        let answer = match crate::net_runtime::spawn(work).await {
            Ok(Ok(version)) => json!({ "id": id, "ok": true, "value": version }),
            Ok(Err(error)) => json!({ "id": id, "ok": false, "error": error }),
            Err(e) => {
                eprintln!("[ytdlp] a call panicked: {e}");
                json!({ "id": id, "ok": false, "error": format!("internal error: {e}") })
            }
        };
        emit("done", &answer);
    });
}

#[derive(Default)]
pub struct YtdlpModule;

#[skathi::module(events(done = Value, progress = Value))]
impl YtdlpModule {
    /// `{path, managed, version}`: where yt-dlp is, whether it is our copy.
    #[task]
    pub fn ytdlp_status(&self) -> Value {
        status()
    }

    /// Downloads our copy; answers the version it says it is. `progress` carries the percent.
    pub fn ytdlp_install(&self, id: f64) {
        job(id, install());
    }

    /// Updates our copy with yt-dlp's own updater; answers the version after it.
    pub fn ytdlp_update(&self, id: f64) {
        job(id, update());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn our_own_copy_is_looked_at_first_then_path_then_the_usual_places() {
        let managed = PathBuf::from("/data/bin").join(BIN);
        let path = std::env::join_paths([Path::new("/one"), Path::new("/two")]).unwrap();
        let list = candidates(managed.clone(), Some(&path), Some(Path::new("/home/u")), Some(Path::new("/local")));
        assert_eq!(list[0], managed);
        assert_eq!(list[1], Path::new("/one").join(BIN));
        assert_eq!(list[2], Path::new("/two").join(BIN));
        assert_eq!(list[3], Path::new("/home/u/bin").join(BIN));
        assert_eq!(list[4], Path::new("/home/u/.local/bin").join(BIN));
        assert!(list.contains(&Path::new("/local/Microsoft/WinGet/Links").join(BIN)));
        assert_eq!(list.last().unwrap(), &Path::new("/local/Programs").join(BIN));
        assert_eq!(list.iter().any(|p| p.starts_with("/opt/homebrew/bin")), cfg!(target_os = "macos"));
        assert_eq!(candidates(managed.clone(), None, None, None)[0], managed);
    }

    #[test]
    fn the_asset_and_the_binary_are_this_systems() {
        assert!(download_url().starts_with("https://github.com/yt-dlp/yt-dlp/releases/latest/download/"));
        if cfg!(target_os = "macos") {
            assert_eq!((ASSET, BIN), ("yt-dlp_macos", "yt-dlp"));
        }
        if cfg!(windows) {
            assert!(ASSET.ends_with(".exe") && BIN == "yt-dlp.exe");
        }
        assert!(managed_path().ends_with(Path::new("bin").join(BIN)));
    }

    #[test]
    fn only_a_runnable_file_counts() {
        let dir = std::env::temp_dir().join(format!("fp-ytdlp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!runnable(&dir), "a folder is not yt-dlp");
        assert!(!runnable(&dir.join(BIN)), "nor is nothing");
        let target = dir.join("bin").join(BIN);
        put(&target, b"#!/bin/sh\necho 2099.01.01\n").unwrap();
        assert!(runnable(&target));
        assert!(!target.with_extension("part").exists(), "the part file is renamed into place");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!runnable(&target), "a file without an execute bit is passed over");
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert_eq!(version_of(&target).as_deref(), Some("2099.01.01"));
            put(&target, b"#!/bin/sh\nexit 1\n").unwrap();
            assert_eq!(version_of(&target), None, "a copy that fails says no version");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_checksum_is_the_releases_line_for_this_asset() {
        let a = "a".repeat(64);
        let b = "B".repeat(64);
        let sums = format!("{a}  yt-dlp\n{b}  yt-dlp_macos\n{}  yt-dlp.exe\nnot a line\n", "c".repeat(64));
        assert_eq!(sum_for(&sums, "yt-dlp_macos"), Some("b".repeat(64)));
        assert_eq!(sum_for(&sums, "yt-dlp"), Some(a.clone()));
        assert_eq!(sum_for(&format!("{a} *yt-dlp_arm64.exe"), "yt-dlp_arm64.exe"), Some(a));
        assert_eq!(sum_for(&sums, "yt-dlp_linux"), None);
        assert_eq!(sum_for("short  yt-dlp_macos", "yt-dlp_macos"), None);
        assert!(sum_for(&sums, ASSET).is_some() || !cfg!(any(target_os = "macos", windows)));
        assert_eq!(sha256_hex(b"s"), "043a718774c572bd8a25adbeb1bfcd5c0256ae11cecf9f9c3f925d0e52beaf89");
    }

    #[cfg(unix)]
    #[test]
    fn a_download_replaces_our_copy_only_once_it_runs() {
        let dir = std::env::temp_dir().join(format!("fp-ytdlp-publish-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let target = dir.join("bin").join(BIN);
        assert_eq!(publish(&target, b"#!/bin/sh\necho 2026.01.01\n").unwrap(), "2026.01.01");
        assert_eq!(publish(&target, b"#!/bin/sh\nexit 3\n"), Err("the downloaded file does not run".into()));
        assert_eq!(version_of(&target).as_deref(), Some("2026.01.01"), "the copy in place is untouched");
        assert_eq!(std::fs::read_dir(dir.join("bin")).unwrap().count(), 1, "nothing staged is left");
        assert_eq!(publish(&target, b"#!/bin/sh\necho 2026.02.01\n").unwrap(), "2026.02.01");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_percent_is_whole_and_only_with_a_size() {
        assert_eq!(percent(0, 0), None);
        assert_eq!(percent(5, 0), None);
        assert_eq!(percent(0, 200), Some(0));
        assert_eq!(percent(199, 200), Some(99));
        assert_eq!(percent(250, 200), Some(100));
    }

    #[test]
    fn one_install_or_update_at_a_time() {
        let first = Busy::take().unwrap();
        assert_eq!(Busy::take().err().as_deref(), Some("busy"));
        drop(first);
        assert!(Busy::take().is_ok());
    }
}
