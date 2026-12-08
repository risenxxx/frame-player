use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{Emitter, Manager};

#[cfg(target_os = "macos")]
mod macos_chrome;
#[cfg(target_os = "macos")]
mod macos_menu;
mod airplay;
mod airplay_hls;
mod announce;
mod audio_meta;
mod audio_output;
mod cast;
mod color;
mod crop;
mod catalog;
mod dlna;
mod external_dirs;
mod feed;
mod frame_step;
mod install_count;
mod lan_sweep;
mod libmpv_load;
mod logs;
mod mirror;
mod net_route;
mod now_playing;
mod opensubtitles;
mod portable;
mod power;
mod screenshot;
mod shell_handler;
mod subtitle_fonts;
mod step_engine;
mod thumb_service;
mod torrent;
mod torrent_storage;
mod trash;
mod update;
mod upnp;
mod webview2;
mod window_guard;
mod window_shape;

/// The scheme the player answers to, as `tauri.conf.json` declares it for the
/// deep-link plugin. Named here because a portable copy registers it itself —
/// see shell_handler.rs — and two spellings of it would be a link that opens
/// nothing.
pub const DEEP_LINK_SCHEME: &str = "frameplayer";

const OPEN_FILE_EVENT: &str = "frameplayer://open-file";

/// CLI arguments to open — video paths from "Open with" (Windows/Linux;
/// several selected files arrive as several arguments and become a playlist),
/// and `http(s)` stream links from a program that starts the player as its
/// external one (a media centre handing over a TorrServer stream, say). A link
/// is opened rather than offered, unlike a `magnet:`: no scheme of ours routes
/// `http` here, so only a local program can have put it in argv.
///
/// A file comes back **absolute and in its short form**, whatever the launcher
/// wrote. Explorer always passes a full path, but a program starting the player
/// itself may pass one relative to *its* working directory, or Windows' long
/// `\\?\` form. Kept as given, a relative name was looked up against the wrong
/// directory when a second launch handed it to the running copy (whose working
/// directory is its own), and either spelling went into the watch history as a
/// path no excluded folder could match (issue #66). `cwd` is the launching
/// process's: this one's for its own argv, the second instance's as
/// single-instance reports it; without one a relative name is dropped.
fn pick_file_args(args: &[String], cwd: Option<&std::path::Path>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter_map(|a| {
            if is_stream_arg(a) {
                return Some(a.clone());
            }
            if a.starts_with('-') {
                return None;
            }
            let path = std::path::Path::new(a.as_str());
            let full = if path.is_absolute() {
                path.to_path_buf()
            } else {
                cwd?.join(path)
            };
            full.exists().then(|| short_form(&full))
        })
        .collect()
}

/// A path as the rest of the player spells it: on Windows without the `\\?\`
/// prefix (`dunce` drops it only where the short form means the same file).
fn short_form(path: &std::path::Path) -> String {
    #[cfg(windows)]
    let path = dunce::simplified(path);
    path.to_string_lossy().into_owned()
}

/// Whether an argument is an `http://` or `https://` link.
fn is_stream_arg(arg: &str) -> bool {
    ["http://", "https://"].iter().any(|scheme| {
        arg.get(..scheme.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(scheme))
    })
}

/// Whether the command line asks for fullscreen: `-f`, `--fullscreen`, or mpv's
/// own `--fs`. A request to *be* fullscreen, never a toggle — see
/// `request_fullscreen`.
fn wants_fullscreen(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .any(|a| matches!(a.as_str(), "-f" | "--fullscreen" | "--fs"))
}

/// Buffer for files that arrive before the frontend subscribes to
/// `OPEN_FILE_EVENT`. Needed because of macOS: Finder does not put the path in
/// argv, it sends an Apple Event (`RunEvent::Opened`), and that arrives before
/// the webview gets to run `onMount` — without the buffer the event went
/// nowhere and the player stayed on the start screen.
#[derive(Default)]
struct PendingOpen {
    paths: Mutex<Vec<String>>,
    ready: AtomicBool,
    /// argv files are handed out exactly once — otherwise a second drain (on
    /// window focus, say) would reopen the startup file on Windows.
    argv_taken: AtomicBool,
    /// Fullscreen was asked for and the frontend has not taken the request yet:
    /// this process's own argv to begin with, a second launch's after that.
    fullscreen: AtomicBool,
}

impl PendingOpen {
    fn from_args(args: &[String]) -> Self {
        Self {
            fullscreen: AtomicBool::new(wants_fullscreen(args)),
            ..Self::default()
        }
    }

    fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.paths.lock().unwrap_or_else(|p| p.into_inner()))
    }
}

/// Deliver files to the frontend.
///
/// The path always goes into the buffer first and is only then announced by an
/// event — the event is a "look in the buffer" signal, not a transport. That
/// way a lost event (frontend not subscribed yet, webview asleep, window
/// inactive) no longer means a lost file: the next drain picks it up, including
/// the one triggered by window focus. The event used to carry the path itself,
/// and a single missed emit left the player silently sitting on the old video.
fn deliver_files(app: &tauri::AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<PendingOpen>();
    state
        .paths
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .extend(paths);
    if state.ready.load(Ordering::SeqCst) {
        let _ = app.emit(OPEN_FILE_EVENT, ());
    }
}

/// A second launch asked for fullscreen. The same buffer-then-signal road as
/// the files: the window may still be starting when the second process runs.
/// Called *before* `deliver_files`, so the drain its event causes finds both.
fn request_fullscreen(app: &tauri::AppHandle) {
    let state = app.state::<PendingOpen>();
    state.fullscreen.store(true, Ordering::SeqCst);
    if state.ready.load(Ordering::SeqCst) {
        let _ = app.emit(OPEN_FILE_EVENT, ());
    }
}

/// Take the fullscreen request, once: a later drain must not put a viewer back
/// into the fullscreen they left.
#[tauri::command]
fn take_fullscreen_request(state: tauri::State<'_, PendingOpen>) -> bool {
    state.fullscreen.swap(false, Ordering::SeqCst)
}

/// Take whatever accumulated. Called at startup, on the signal and on window focus.
#[tauri::command]
fn take_pending_files(state: tauri::State<'_, PendingOpen>) -> Vec<String> {
    // Windows/Linux: an "Open with" file arrives in the argv of the first
    // launch. macOS puts nothing here — everything comes via the Apple Event.
    let mut out = if state.argv_taken.swap(true, Ordering::SeqCst) {
        Vec::new()
    } else {
        pick_file_args(
            &std::env::args().collect::<Vec<_>>(),
            std::env::current_dir().ok().as_deref(),
        )
    };
    out.extend(state.take());
    out
}

/// The frontend has subscribed to `OPEN_FILE_EVENT`, so files can be signaled
/// from now on. Anything buffered while mpv was starting is announced at once.
#[tauri::command]
fn open_file_ready(app: tauri::AppHandle, state: tauri::State<'_, PendingOpen>) {
    state.ready.store(true, Ordering::SeqCst);
    let empty = state
        .paths
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .is_empty();
    if !empty || state.fullscreen.load(Ordering::SeqCst) {
        let _ = app.emit(OPEN_FILE_EVENT, ());
    }
}

#[derive(serde::Serialize)]
struct UserConf {
    path: String,
    options: Vec<(String, String)>,
}

const MPV_CONF_TEMPLATE: &str = r#"# Frame Player — low-level mpv options.
# Applied at player startup ON TOP of its defaults; mpv.conf syntax:
#   option=value
# lines starting with # are comments. Full list: https://mpv.io/manual/stable/#options
#
# You may override vo/hwdec and other options the player sets itself,
# but at your own risk — some of them are critical for video embedding.
#
# ---- Examples ----
#
# True HDR output on an HDR display (Windows HDR must be enabled):
#target-colorspace-hint=auto
#
# HDR -> SDR tone-mapping curve (default: spline):
#tone-mapping=bt.2446a
#
# Bitstream Dolby/DTS to an AV receiver (the AVR decodes; player volume control stops working):
#audio-spdif=ac3,eac3,truehd
#
# Software decoding instead of hardware:
#hwdec=no
"#;

/// Files sitting next to `path`, so opening one episode can queue the rest of
/// the folder.
///
/// Returns every plain file, unfiltered and unsorted. Deciding what counts as a
/// video belongs to the frontend, which already owns that list (`VIDEO_EXTENSIONS`)
/// — a second copy here would be the kind that drifts. Ordering belongs there
/// too: natural order is `Intl.Collator({numeric: true})`, which knows that
/// "ep2" comes before "ep10" and how the user's locale sorts letters, and Rust
/// has no comparable batteries included.
#[tauri::command]
fn folder_entries(path: String) -> Result<Vec<String>, String> {
    let parent = std::path::Path::new(&path)
        .parent()
        .ok_or_else(|| "the file has no parent directory".to_string())?;
    let dir = std::fs::read_dir(parent).map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for entry in dir.flatten() {
        // `is_dir` on the entry rather than a metadata call per file: this runs
        // while a file is opening, and a folder on a network share can make
        // stat-per-entry take visibly long.
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(true) {
            continue;
        }
        if let Some(name) = entry.file_name().to_str() {
            // Hidden files are never episodes, and macOS scatters `._` AppleDouble
            // siblings next to real ones on non-native filesystems.
            if name.starts_with('.') {
                continue;
            }
        }
        if let Some(full) = entry.path().to_str() {
            files.push(full.to_string());
        }
    }
    Ok(files)
}

/// Which of these paths still exist, in the order given.
///
/// One round trip for the whole start screen rather than one per card, and it
/// exists so the "continue watching" list can be **filtered before it is
/// published**: it used to appear in full and then shed its dead entries one at
/// a time as their posters failed to decode, which read as the player showing
/// files that then vanished. A `stat` is microseconds where decoding a poster
/// is not, so this can happen before the first paint.
#[tauri::command]
fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths
        .iter()
        .map(|p| std::path::Path::new(p).exists())
        .collect()
}

/// The bundle identifier, mirroring `identifier` in tauri.conf.json — there is
/// no way to read that at runtime without an AppHandle, and two places derive
/// paths from it. Changed together with the config, and changing it moves the
/// app data directory and the keychain entry: every stored setting, position
/// and token is left behind under the old name.
const APP_IDENTIFIER: &str = "app.frameplayer";

/// The app data directory, without an AppHandle. `ytdlp_path` is called from
/// `initPlayer` before anything else and from `ytdlp_status`, and threading a
/// handle through only to join two strings is not worth it. Mirrors what Tauri
/// derives from the bundle identifier.
fn dirs_app_data() -> Option<std::path::PathBuf> {
    let id = APP_IDENTIFIER;
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")?;
        Some(std::path::PathBuf::from(home).join("Library/Application Support").join(id))
    }
    #[cfg(windows)]
    {
        let base = std::env::var_os("APPDATA")?;
        Some(std::path::PathBuf::from(base).join(id))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let home = std::env::var_os("HOME")?;
        Some(std::path::PathBuf::from(home).join(".local/share").join(id))
    }
}

/// Absolute path to a working yt-dlp, or None.
///
/// mpv's ytdl hook looks for `yt-dlp` in `PATH` — which is exactly what a GUI
/// application does not have. Launched from Finder or Explorer a process
/// inherits the session's minimal environment, not the shell's, so a perfectly
/// good `~/bin/yt-dlp` or `/opt/homebrew/bin/yt-dlp` is invisible to it. Hence
/// probing the places people actually install it and handing mpv an absolute
/// path through `ytdl_hook-ytdl_path`.
///
/// Checked by looking, NOT by running. Executing it would be the surer test,
/// but measured on a macOS universal build `yt-dlp --version` takes **11
/// seconds** — the binary is a 36 MB PyInstaller bundle that unpacks itself and
/// is re-verified by the system on every exec. Doing that at startup, twice,
/// delayed everything behind it by twenty seconds and made the player look
/// dead. A broken binary is caught where it matters instead: the link fails and
/// the dialog offers to install or update it, which is the recovery path
/// anyway. Downloaded copies ARE run once, in `ytdlp_install`, where the wait
/// is both expected and worth it.
#[tauri::command]
fn ytdlp_path() -> Option<String> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();

    // Our own copy first: it is the one we can keep current, and a stale
    // yt-dlp is the failure people actually hit.
    if let Some(dir) = dirs_app_data() {
        candidates.push(dir.join("bin").join(YTDLP_BIN));
    }

    // Then whatever PATH we did get — a user who set it up deliberately wins
    // over the rest of the guesses below.
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            candidates.push(dir.join(YTDLP_BIN));
        }
    }

    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = std::path::PathBuf::from(home);
        for dir in ["bin", ".local/bin"] {
            candidates.push(home.join(dir).join(YTDLP_BIN));
        }
    }

    #[cfg(target_os = "macos")]
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"] {
        candidates.push(std::path::PathBuf::from(dir).join(YTDLP_BIN));
    }

    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = std::path::PathBuf::from(local);
        // winget shims and the usual manual drop-in spot.
        candidates.push(local.join("Microsoft\\WinGet\\Links").join(YTDLP_BIN));
        candidates.push(local.join("Programs").join(YTDLP_BIN));
    }

    for path in candidates {
        if !path.is_file() {
            continue;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let executable = path
                .metadata()
                .map(|m| m.permissions().mode() & 0o111 != 0)
                .unwrap_or(false);
            if !executable {
                continue;
            }
        }
        // Belt and braces: mpv's hook is handed this absolute path and does run
        // it (measured — it logs "No youtube-dl found … in config directories",
        // which is only about mpv's own config dir, and then spawns exactly this
        // path). Putting the directory on PATH as well means the hook finds it
        // through its ordinary lookup too, so the feature does not depend on
        // which way a future version of the script resolves the option.
        if let Some(dir) = path.parent().and_then(|d| d.to_str()) {
            let current = std::env::var("PATH").unwrap_or_default();
            if !current.split(':').any(|entry| entry == dir) {
                std::env::set_var("PATH", format!("{dir}:{current}"));
            }
        }
        return path.to_str().map(|s| s.to_string());
    }
    None
}

/// The title of a video behind a link, from the site's own oEmbed endpoint.
///
/// **The site's own, deliberately not a third-party aggregator.** YouTube
/// already knows you are watching this video — you are streaming it from them —
/// so asking them its name reveals nothing new. A middleman service learns it
/// for the first time, which is the same objection that keeps subtitle search
/// talking straight to OpenSubtitles (see ROADMAP 16). The cost is coverage:
/// only providers listed here get a name this way. Everything actually played
/// gets one for free from mpv anyway.
#[tauri::command]
async fn oembed_title(url: String) -> Option<String> {
    let parsed = reqwest::Url::parse(&url).ok()?;
    let host = parsed.host_str()?.trim_start_matches("www.").to_lowercase();
    let endpoint = match host.as_str() {
        "youtube.com" | "youtu.be" | "m.youtube.com" | "music.youtube.com" => {
            "https://www.youtube.com/oembed"
        }
        "vimeo.com" | "player.vimeo.com" => "https://vimeo.com/api/oembed.json",
        _ => return None,
    };
    let request =
        reqwest::Url::parse_with_params(endpoint, &[("url", url.as_str()), ("format", "json")])
            .ok()?;
    let body: serde_json::Value = reqwest::Client::new()
        .get(request)
        .header("User-Agent", "FramePlayer")
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    let title = body.get("title")?.as_str()?.trim();
    (!title.is_empty()).then(|| title.to_string())
}

/// Percentage of the yt-dlp download, 0..100.
const YTDLP_PROGRESS_EVENT: &str = "frameplayer://ytdlp-progress";

#[cfg(windows)]
const YTDLP_BIN: &str = "yt-dlp.exe";
#[cfg(not(windows))]
const YTDLP_BIN: &str = "yt-dlp";

/// Release asset for this platform. macOS gets one universal binary; Windows
/// has a build per architecture.
#[cfg(target_os = "macos")]
const YTDLP_ASSET: &str = "yt-dlp_macos";
#[cfg(all(windows, target_arch = "aarch64"))]
const YTDLP_ASSET: &str = "yt-dlp_arm64.exe";
#[cfg(all(windows, not(target_arch = "aarch64")))]
const YTDLP_ASSET: &str = "yt-dlp.exe";
#[cfg(not(any(target_os = "macos", windows)))]
const YTDLP_ASSET: &str = "yt-dlp";

/// Where our own copy goes: the app data directory, because that is the only
/// place we may write to afterwards. Program Files needs administrator rights
/// to overwrite, and a binary inside a macOS `.app` cannot be replaced without
/// invalidating the bundle's signature — and being able to overwrite it is the
/// entire point, since yt-dlp updates itself in place.
fn ytdlp_managed_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let dir = portable::data_dir(app).ok()?.join("bin");
    Some(dir.join(YTDLP_BIN))
}

#[derive(serde::Serialize)]
struct YtdlpStatus {
    path: Option<String>,
    /// The copy we installed, and therefore the only one we may update: a
    /// Homebrew or pip install belongs to its package manager, and `-U` there
    /// either refuses or fights it.
    managed: bool,
    version: Option<String>,
}

fn ytdlp_version(path: &std::path::Path) -> Option<String> {
    let out = std::process::Command::new(path)
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!v.is_empty()).then_some(v)
}

#[tauri::command]
async fn ytdlp_status(app: tauri::AppHandle) -> YtdlpStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let managed = ytdlp_managed_path(&app);
        let found = ytdlp_path();
        let is_managed = match (&managed, &found) {
            (Some(m), Some(f)) => std::path::Path::new(f) == m.as_path(),
            _ => false,
        };
        // No version here either: reading it means running it, and that is the
        // 11-second call this whole path exists to avoid. It is reported after
        // an install or update, where the process has just been run anyway.
        YtdlpStatus { path: found, managed: is_managed, version: None }
    })
    .await
    .unwrap_or(YtdlpStatus { path: None, managed: false, version: None })
}

/// Download yt-dlp into our data directory.
///
/// Only the first copy is fetched here; keeping it current is yt-dlp's own job
/// (`ytdlp_update`), which also verifies what it downloads against the signed
/// checksums in the release. Writing the bytes ourselves means the file never
/// gets macOS's `com.apple.quarantine` — that is applied by downloading
/// applications through LaunchServices, not by a plain write.
#[tauri::command]
async fn ytdlp_install(app: tauri::AppHandle) -> Result<String, String> {
    let target = ytdlp_managed_path(&app).ok_or_else(|| "no app data directory".to_string())?;
    let url = format!(
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/{YTDLP_ASSET}"
    );
    let response = reqwest::Client::new()
        .get(&url)
        .header("User-Agent", "FramePlayer")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;

    // Streamed rather than collected in one call, purely so the button can show
    // a figure: this is a 36 MB download over a link that may be slow, and a
    // button that says "downloading…" for a minute is indistinguishable from
    // one that has hung.
    let total = response.content_length().unwrap_or(0);
    let mut bytes: Vec<u8> = Vec::with_capacity(total as usize);
    let mut stream = response.bytes_stream();
    let mut last_emit = 0u64;
    while let Some(chunk) = futures_util::StreamExt::next(&mut stream).await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        bytes.extend_from_slice(&chunk);
        // Every whole percent, not every chunk: chunks arrive in the thousands
        // and each emit crosses into the webview.
        if let Some(pct) = (bytes.len() as u64 * 100).checked_div(total) {
            if pct != last_emit {
                last_emit = pct;
                let _ = app.emit(YTDLP_PROGRESS_EVENT, pct);
            }
        }
    }

    tauri::async_runtime::spawn_blocking(move || {
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        // Written beside the target and renamed, so an interrupted download
        // cannot leave a half-file that later looks like a working install.
        let tmp = target.with_extension("part");
        std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755))
                .map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
        // Proven by running it: a downloaded file of the right size can still be
        // an error page or a build for the wrong architecture.
        ytdlp_version(&target).ok_or_else(|| {
            let _ = std::fs::remove_file(&target);
            "the downloaded file does not run".to_string()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Update our own copy, using yt-dlp's own updater.
///
/// Deliberately not a download: `-U` fetches the release, checks it against the
/// signed checksums published with it and replaces the binary in place. Writing
/// that ourselves would mean reimplementing verification that already exists and
/// is maintained by people who ship it every few weeks.
#[tauri::command]
async fn ytdlp_update(app: tauri::AppHandle) -> Result<String, String> {
    let path = ytdlp_managed_path(&app).ok_or_else(|| "no app data directory".to_string())?;
    if !path.is_file() {
        return Err("not our copy".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let out = std::process::Command::new(&path)
            .arg("-U")
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(err.lines().last().unwrap_or("update failed").to_string());
        }
        ytdlp_version(&path).ok_or_else(|| "yt-dlp stopped running after the update".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The bundled third-party notices, read from the resource directory.
///
/// It goes through a command rather than the frontend reading the file, because
/// there is no filesystem plugin here and adding one to read a single read-only
/// document we ship ourselves would be a far wider permission than the job needs.
#[tauri::command]
fn third_party_notices(app: tauri::AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .resolve("THIRD-PARTY-NOTICES.md", tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Where mpv keeps the shaders it has compiled (`gpu-shader-cache-dir`, set by
/// the frontend before `init`). The mpv CLI has this cache on by default;
/// libmpv has no directory to put it in and so compiles every shader afresh in
/// every session — which for the upscaler is seconds of a frozen picture on
/// Windows (see the upscaler line in docs/rules/mpv-playback.md).
#[tauri::command]
fn mpv_shader_cache_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = portable::cache_dir(&app)?.join("shaders");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    Ok(dir.to_string_lossy().into_owned())
}

/// The window mpv draws into, as the `wid` it must be given on Windows: the
/// HWND's 32 bits as an unsigned number. The plugin passes the handle as a
/// pointer-sized signed integer, and a 64-bit process holds window handles
/// sign-extended — so a handle with bit 31 set reached mpv as a negative `wid`,
/// which mpv reads as "no window" and answers with a top-level window of its
/// own: the picture in a second window titled "<file> - mpv" and the player's
/// own window empty (issue 67). Which handle a window gets is the system's
/// choice, which is why it came and went, and came more often the longer the
/// machine had been up. Window handles are 32-bit by design, so nothing is
/// lost; mpv's manual asks for exactly this cast. `None` elsewhere, where the
/// plugin's own value (an `NSView` pointer) is already right.
#[tauri::command]
#[cfg_attr(not(windows), allow(unused_variables))]
fn mpv_wid(window: tauri::WebviewWindow) -> Option<i64> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().ok()?;
        Some(i64::from(hwnd.0 as usize as u32))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// mpv.conf in the app config directory: created from the template on first
/// run, parsed as `key=value` (comments and blank lines are skipped).
#[tauri::command]
fn user_mpv_conf(app: tauri::AppHandle) -> Result<UserConf, String> {
    let dir = portable::config_dir(&app)?;
    let path = dir.join("mpv.conf");
    if !path.exists() {
        std::fs::write(&path, MPV_CONF_TEMPLATE).map_err(|e| e.to_string())?;
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut options = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            let v = v.trim().trim_matches('"').trim_matches('\'');
            // wid is critical for embedding — not up for overriding
            if k.is_empty() || k == "wid" {
                continue;
            }
            options.push((k.to_string(), v.to_string()));
        }
    }
    Ok(UserConf {
        path: path.to_string_lossy().into_owned(),
        options,
    })
}

/// Surgical mpv.conf edit for the interactive settings editor: only the last
/// uncommented line with this key changes (or a new one is appended, or the
/// line is commented out) — manual edits, comments and options the editor does
/// not know about are left untouched.
#[tauri::command]
fn mpv_conf_set(app: tauri::AppHandle, key: String, value: Option<String>) -> Result<(), String> {
    let dir = portable::config_dir(&app)?;
    let path = dir.join("mpv.conf");
    let text = if path.exists() {
        std::fs::read_to_string(&path).map_err(|e| e.to_string())?
    } else {
        MPV_CONF_TEMPLATE.to_string()
    };
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let mut target: Option<usize> = None;
    for (i, line) in lines.iter().enumerate() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if let Some((k, _)) = t.split_once('=') {
            if k.trim() == key {
                target = Some(i);
            }
        }
    }
    match (target, value) {
        (Some(i), Some(v)) => lines[i] = format!("{key}={v}"),
        (Some(i), None) => lines[i] = format!("#{}", lines[i]),
        (None, Some(v)) => lines.push(format!("{key}={v}")),
        (None, None) => {}
    }
    let mut out = lines.join("\n");
    out.push('\n');
    std::fs::write(&path, out).map_err(|e| e.to_string())
}

/// Zoom and pan applied atomically enough for the eye: three mpv properties set
/// back to back on one thread, microseconds apart, so no redraw fits in between
/// (three separate IPC calls did produce an intermediate frame — the picture
/// jerked, most visibly near the corners).
#[tauri::command]
fn zoom_pan(
    app: tauri::AppHandle,
    window: tauri::Window,
    z: f64,
    x: f64,
    y: f64,
) -> Result<(), String> {
    use tauri_plugin_libmpv::MpvExt;
    let label = window.label();
    let mpv = app.mpv();
    mpv.set_property("video-zoom", &serde_json::json!(z), label)
        .map_err(|e| e.to_string())?;
    mpv.set_property("video-pan-x", &serde_json::json!(x), label)
        .map_err(|e| e.to_string())?;
    mpv.set_property("video-pan-y", &serde_json::json!(y), label)
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(serde::Serialize, Clone, Copy, Default)]
struct HdrStatus {
    /// The display is HDR-capable (regardless of whether it is switched on in
    /// Windows, or whether there is EDR headroom right now on macOS).
    supported: bool,
    /// HDR is active for this display at this moment.
    enabled: bool,
}

/// HDR state of the display the window is on. While the display is in SDR the
/// app cannot output HDR — target-colorspace-hint becomes a no-op and mpv
/// always tone-maps; the frontend surfaces this in the settings editor.
#[tauri::command]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(unused_variables))]
fn hdr_status(window: tauri::WebviewWindow) -> HdrStatus {
    #[cfg(windows)]
    {
        hdr_status_impl(&window).unwrap_or_default()
    }
    #[cfg(target_os = "macos")]
    {
        // AppKit is main-thread only, and the command arrives on a worker. The
        // answer comes back over a channel; the timeout covers a busy main
        // thread (a fullscreen transition animation, say) — the settings editor
        // then simply keeps showing the previous value.
        let (tx, rx) = std::sync::mpsc::channel();
        let win = window.clone();
        if window
            .run_on_main_thread(move || {
                let _ = tx.send(macos_chrome::edr_headroom(&win));
            })
            .is_err()
        {
            return HdrStatus::default();
        }
        match rx.recv_timeout(std::time::Duration::from_millis(200)) {
            Ok(Some((supported, enabled))) => HdrStatus { supported, enabled },
            _ => HdrStatus::default(),
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        HdrStatus::default()
    }
}

#[cfg(windows)]
fn hdr_status_impl(window: &tauri::WebviewWindow) -> Option<HdrStatus> {
    use windows_sys::Win32::Devices::Display::{
        DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
        DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
        DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_HEADER,
        DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
        DISPLAYCONFIG_SOURCE_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
    };

    // Win11 24H2+: the exact display mode (SDR/WCG/HDR). On 24H2 the older
    // GET_ADVANCED_COLOR_INFO also reports auto color management (ACM) on SDR
    // panels, which is not HDR. windows-sys 0.61 has no struct for it yet, so
    // it is declared here after SDK 10.0.26100 (wingdi.h).
    const GET_ADVANCED_COLOR_INFO_2: i32 = 15;
    const COLOR_MODE_HDR: i32 = 2;
    #[repr(C)]
    struct GetAdvancedColorInfo2 {
        header: DISPLAYCONFIG_DEVICE_INFO_HEADER,
        value: u32, // bit 4 = highDynamicRangeSupported
        color_encoding: i32,
        bits_per_color_channel: u32,
        active_color_mode: i32,
    }

    let hwnd = window.hwnd().ok()?;
    // SAFETY: every struct here is integers, integer arrays and unions of
    // integers, for which all zeroes is a valid value, and the declared one is
    // `repr(C)` after the SDK's layout. Every out-parameter is a local, or a
    // Vec sized to the count the system just returned and truncated to the
    // count it then wrote. Each DISPLAYCONFIG request carries its own
    // struct's size in its header, which is as far as the system writes; the
    // monitor handle only goes back to GetMonitorInfoW.
    unsafe {
        let hmon = MonitorFromWindow(hwnd.0 as _, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return None;
        }
        let mut mi: MONITORINFOEXW = std::mem::zeroed();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut mi as *mut _ as *mut _) == 0 {
            return None;
        }

        let (mut n_paths, mut n_modes) = (0u32, 0u32);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut n_paths, &mut n_modes) != 0 {
            return None;
        }
        let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> = vec![std::mem::zeroed(); n_paths as usize];
        let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> = vec![std::mem::zeroed(); n_modes as usize];
        if QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut n_paths,
            paths.as_mut_ptr(),
            &mut n_modes,
            modes.as_mut_ptr(),
            std::ptr::null_mut(),
        ) != 0
        {
            return None;
        }
        paths.truncate(n_paths as usize);

        for p in &paths {
            // Match the path to the window's display by GDI source name.
            let mut src: DISPLAYCONFIG_SOURCE_DEVICE_NAME = std::mem::zeroed();
            src.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            src.header.size = std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
            src.header.adapterId = p.sourceInfo.adapterId;
            src.header.id = p.sourceInfo.id;
            if DisplayConfigGetDeviceInfo(&mut src.header) != 0
                || src.viewGdiDeviceName != mi.szDevice
            {
                continue;
            }

            let mut info2: GetAdvancedColorInfo2 = std::mem::zeroed();
            info2.header.r#type = GET_ADVANCED_COLOR_INFO_2;
            info2.header.size = std::mem::size_of::<GetAdvancedColorInfo2>() as u32;
            info2.header.adapterId = p.targetInfo.adapterId;
            info2.header.id = p.targetInfo.id;
            if DisplayConfigGetDeviceInfo(&mut info2.header) == 0 {
                return Some(HdrStatus {
                    supported: info2.value & (1 << 4) != 0,
                    enabled: info2.active_color_mode == COLOR_MODE_HDR,
                });
            }

            // Before 24H2, "advanced color" *is* HDR.
            let mut info: DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO = std::mem::zeroed();
            info.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO;
            info.header.size = std::mem::size_of::<DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO>() as u32;
            info.header.adapterId = p.targetInfo.adapterId;
            info.header.id = p.targetInfo.id;
            if DisplayConfigGetDeviceInfo(&mut info.header) != 0 {
                return None;
            }
            let v = info.Anonymous.value; // bit 0 = supported, bit 1 = enabled
            return Some(HdrStatus {
                supported: v & 1 != 0,
                enabled: v & 2 != 0,
            });
        }
    }
    None
}

/// Undecorated windows get an invisible helper child (TAURI_DRAG_RESIZE_BORDERS)
/// that implements edge resizing. When maximized it is collapsed, but
/// tauri-runtime-wry forgot about fullscreen: a strip SM_CYFRAME tall across
/// the entire top of the screen keeps answering HTTOP and eats the mouse — the
/// topmost pixels, including the close button in the corner, stop hovering and
/// clicking (see external-issues-backlog/). Hide the helper while fullscreen.
#[cfg(windows)]
fn sync_drag_resize_borders(window: &tauri::Window) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let class: Vec<u16> = "TAURI_DRAG_RESIZE_BORDERS\0".encode_utf16().collect();
    let name: Vec<u16> = "TAURI_DRAG_RESIZE_WINDOW\0".encode_utf16().collect();
    // SAFETY: handles only (a stale one fails the call) and two
    // NUL-terminated UTF-16 strings alive for it.
    unsafe {
        let child = FindWindowExW(
            hwnd.0 as _,
            std::ptr::null_mut(),
            class.as_ptr(),
            name.as_ptr(),
        );
        if !child.is_null() {
            ShowWindow(child, if fullscreen { SW_HIDE } else { SW_SHOWNOACTIVATE });
        }
    }
}

/// Show/hide the system window buttons (macOS), so the traffic lights fade out
/// together with the rest of the UI when idle. A no-op elsewhere: on other
/// platforms the frontend draws the window buttons itself.
///
/// Answers `true` if the pointer is on the traffic lights. Two things ride on
/// the reply, and neither can be had from a call that only queues work:
/// hiding the buttons asks AppKit for a title-bar relayout, which resets the
/// window's cursor rectangles and undoes the frontend's `cursor: none` — so the
/// frontend must know when that relayout has *happened* rather than guess at a
/// margin — and the pointer's position against the buttons' real frames is the
/// one thing that says whether the cursor may be hidden at all (see
/// `set_buttons_visible`). Hence the channel: `run_on_main_thread` returns as
/// soon as the closure is queued.
#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
async fn window_buttons(window: tauri::WebviewWindow, visible: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        // AppKit is main-thread only, and commands arrive on a worker.
        let (tx, mut rx) = tauri::async_runtime::channel::<bool>(1);
        let win = window.clone();
        if window
            .run_on_main_thread(move || {
                let on_buttons = macos_chrome::set_buttons_visible(&win, visible);
                // Capacity 1 and a fresh channel: this cannot block the main
                // thread, and a receiver already gone is not an error here.
                let _ = tx.try_send(on_buttons);
            })
            .is_err()
        {
            return false;
        }
        rx.recv().await.unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Enter fullscreen through `macos_chrome::enter_fullscreen`, which takes the
/// toolbar off before AppKit's transition starts rather than in the middle of
/// it (where it once crashed the player). Answers `false` when it did not start
/// the transition — always, outside macOS — and the frontend then goes through
/// `setFullscreen` as before. Waits for the main thread for the same reason
/// `window_buttons` does: the answer is only known once the closure has run.
#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
async fn window_enter_fullscreen(window: tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "macos")]
    {
        let (tx, mut rx) = tauri::async_runtime::channel::<bool>(1);
        let win = window.clone();
        if window
            .run_on_main_thread(move || {
                let _ = tx.try_send(macos_chrome::enter_fullscreen(&win));
            })
            .is_err()
        {
            return false;
        }
        rx.recv().await.unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// The player's own window, built here rather than declared in
/// tauri.conf.json — and the reason is one line of it, `data_directory`.
///
/// A portable copy keeps localStorage beside its executable, which means the
/// webview's data store has to be an absolute path under the installation. The
/// configuration cannot express that: its `dataDirectory` is documented as
/// relative to `appDataDir()/<label>` and an absolute value is refused with
/// "is not a relative path, ignoring config". So the window moves into code,
/// and with it every property the configuration used to carry.
///
/// **An ordinary installation passes nothing**, which is what keeps every
/// viewer's positions, track choices, hotkeys and window geometry exactly where
/// they already are: with no data directory set, Tauri's manager forces
/// `LocalData/<identifier>` — downstream of the configuration, so the default
/// does not depend on this function reproducing it. Computing a "same" path by
/// hand would be one typo away from losing all of it.
fn create_main_window(app: &tauri::App) {
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
            .title("Frame Player")
            .inner_size(1100.0, 660.0)
            .min_inner_size(480.0, 320.0)
            .center()
            // The transparency the whole embedding model rests on: mpv draws
            // behind the webview, so anything the page does not paint is a hole
            // through the window. Needs `macOSPrivateApi` on macOS, which stays
            // in the configuration.
            .transparent(true)
            .decorations(false)
            // Or an inactive window cannot be dragged and a double click on it
            // lands as a pause — see the ActivationGate rule in window.md.
            .accept_first_mouse(true)
            // A minimized or hidden window keeps its timers. WebKit otherwise
            // throttles a page it cannot see and suspends it after a few
            // minutes, and in a shared room that page is the reconciler, the
            // readiness report and the clock loop: the room would go on
            // waiting for — or drifting away from — a viewer who merely
            // minimized the window. mpv plays on regardless; what stops is
            // everything that keeps it in step. macOS 14+ (WebKit's policy);
            // a no-op on Windows, where WebView2 is not told the window was
            // minimized (wry never sets `IsVisible`).
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            // Shown from the frontend once it has a black background, with the
            // three-second safety net in `setup` behind it.
            .visible(false);
    if let Some(dir) = portable::webview_dir() {
        builder = builder.data_directory(dir);
    }
    if let Err(e) = builder.build() {
        eprintln!("[startup] could not create the window: {e}");
    }
}

/// The shutter window for fullscreen transitions (`showShutter` in
/// chrome.svelte.ts): a black, monitor-sized, always-on-top window that covers
/// the last DWM composition frames the main window cannot hide from inside.
///
/// Built here rather than declared in tauri.conf.json, because only Windows
/// has a use for it — macOS masks the transition natively
/// (`window_fullscreen_mask`) and never shows it — and a declared window is
/// created on every platform. Hidden or not, it is a web view, so on macOS it
/// cost a WebKit content process of its own (14–19 MB measured) for nothing.
#[cfg(not(target_os = "macos"))]
fn create_veil(app: &tauri::App) {
    let built = tauri::WebviewWindowBuilder::new(app, "veil", tauri::WebviewUrl::App("veil".into()))
        .title("")
        .inner_size(320.0, 200.0)
        .visible(false)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .resizable(false)
        .build();
    if let Err(e) = built {
        eprintln!("[veil] could not create the shutter window: {e}");
    }
}

/// Take the window's content off the screen ahead of a fullscreen transition
/// the caller is about to start, and answer once the black is on screen — see
/// "Masking the fullscreen transition" in macos_chrome.rs. It lifts itself when
/// the transition ends. A no-op elsewhere: Windows has the veil and shutter.
#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
async fn window_fullscreen_mask(window: tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let (tx, mut rx) = tauri::async_runtime::channel::<bool>(1);
        let win = window.clone();
        if window
            .run_on_main_thread(move || {
                let _ = tx.try_send(macos_chrome::mask_fullscreen_transition(&win));
            })
            .is_err()
        {
            return;
        }
        if rx.recv().await.unwrap_or(false) {
            tokio::time::sleep(macos_chrome::MASK_LEAD).await;
        }
    }
}

/// Let the window float over *other applications'* fullscreen spaces, for the
/// mini player (macOS). A no-op elsewhere: on Windows an always-on-top window is
/// already as high as a Win32 window goes, and there is no system compact-overlay
/// mode outside UWP.
#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn window_float_over_fullscreen(window: tauri::WebviewWindow, on: bool) {
    #[cfg(target_os = "macos")]
    {
        // AppKit is main-thread only, and commands arrive on a worker.
        let win = window.clone();
        let _ = window.run_on_main_thread(move || {
            macos_chrome::set_float_over_fullscreen(&win, on);
        });
    }
}

/// What a trackpad pinch does from now on: the window's size, or nothing of
/// ours — the gesture then reaches the web view as the ctrl+wheel that zooms
/// the picture (macOS; see `macos_chrome::watch_pinch`). The frontend decides,
/// because half of the answer is the shell's: the setting, and whether the
/// window is the picture's right now. A no-op elsewhere: on Windows a precision
/// touchpad's pinch arrives as ctrl+wheel and nothing native tells it from a
/// mouse.
#[tauri::command]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn window_pinch_mode(resize: bool) {
    #[cfg(target_os = "macos")]
    macos_chrome::set_pinch_mode(resize);
}

/// The engine under the UI: the WebView2 runtime on Windows (Evergreen, so
/// Microsoft updates it on its own schedule, and a preview channel shows up as
/// a suffix such as "beta"), the system WebKit build on macOS. Shown in the
/// settings footer because the whole interface composites over mpv's view, and
/// a runtime update that changes that is the one breakage no release of ours
/// caused — the version is the first thing to ask for.
#[tauri::command]
fn webview_version() -> Option<String> {
    tauri::webview_version().ok()
}

/// Whether the primary mouse button is held right now, anywhere on screen.
///
/// The one thing that says a native window drag is over. `startDragging` hands
/// the gesture to the system's own loop, which swallows the pointerup and moves
/// the window without telling the webview when it lets go — so the mini player
/// used to snap after the window had sat still for a moment, and a pause in the
/// middle of a drag pulled it to an edge under a hand that was still moving it.
/// Asked while move events are arriving, and until the answer is no.
#[tauri::command]
fn primary_button_down() -> bool {
    #[cfg(windows)]
    // SAFETY: two queries that take and return plain values.
    unsafe {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};
        // Virtual key codes are physical buttons; "primary" is the right one
        // when the buttons are swapped for the left hand.
        let key = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
        (GetAsyncKeyState(key as i32) as u16 & 0x8000) != 0
    }
    #[cfg(target_os = "macos")]
    {
        // Bit 0 is the primary button, already mapped for a left-handed setup;
        // a trackpad's tap-and-drag and three-finger drag report it too.
        objc2_app_kit::NSEvent::pressedMouseButtons() & 1 != 0
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        false
    }
}

/// The system double-click threshold. The webview detects dblclick by the same
/// value, so any single-click delay must match it exactly: set it lower and the
/// single-click action fires before the system recognizes the double click, so
/// a double click runs both.
#[tauri::command]
fn double_click_time() -> u32 {
    #[cfg(windows)]
    // SAFETY: a query that takes nothing and returns a value.
    unsafe {
        windows_sys::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime()
    }
    #[cfg(target_os = "macos")]
    {
        // NSTimeInterval in seconds; the system default is 0.5 s, and the
        // slider in System Settings → Mouse/Trackpad moves it within 0.15…1.0 s.
        let secs = objc2_app_kit::NSEvent::doubleClickInterval();
        if secs.is_finite() && secs > 0.0 {
            (secs * 1000.0).round() as u32
        } else {
            500
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        400
    }
}

/// mpv draws through vo=gpu-next → Vulkan → MoltenVK, and the Vulkan loader
/// finds the driver by a JSON manifest in system directories (ours comes from
/// Homebrew). A machine without Homebrew has none, so point the loader at the
/// manifest shipped next to our libraries. This has to happen before the first
/// vkCreateInstance, i.e. before mpv is initialized.
#[cfg(target_os = "macos")]
fn point_vulkan_at_bundled_driver() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    // dev: <exe>/lib, bundle: <exe>/../Resources/lib
    let candidates = [
        dir.join("lib").join("MoltenVK_icd.json"),
        dir.join("../Resources/lib").join("MoltenVK_icd.json"),
    ];
    if let Some(icd) = candidates.iter().find(|p| p.exists()) {
        // VK_DRIVER_FILES is the current name, VK_ICD_FILENAMES is for older
        // loaders; set both, the redundant one is simply ignored.
        std::env::set_var("VK_DRIVER_FILES", icd);
        std::env::set_var("VK_ICD_FILENAMES", icd);
    }
}


/// Forward a custom-scheme link that arrived in argv to the running window.
///
/// The deep-link plugin emits `deep-link://new-url` itself for the paths it
/// owns — the macOS Apple Event, and the first launch on Windows — but not for
/// a link that reaches an *already running* instance, because on Windows that
/// is a second process whose argv single-instance forwards. Emitting the same
/// event keeps the frontend with one subscription rather than two code paths
/// for one link.
///
/// A `magnet:` takes the same road, though the plugin knows nothing of it: the
/// scheme is deliberately not in its `schemes` (see shell_handler.rs), so its
/// own check of argv passes over one. What it means is the frontend's to decide
/// (sync/link.svelte.ts) — this only forwards it.
fn deliver_deep_links(app: &tauri::AppHandle, args: &[String]) {
    let urls: Vec<String> = args
        .iter()
        .skip(1)
        .filter(|a| a.starts_with("frameplayer://") || is_magnet_arg(a))
        .cloned()
        .collect();
    if !urls.is_empty() {
        let _ = app.emit("deep-link://new-url", urls);
    }
}

/// Whether an argument is a `magnet:` link — the scheme and nothing more.
fn is_magnet_arg(arg: &str) -> bool {
    arg.get(..8)
        .is_some_and(|head| head.eq_ignore_ascii_case("magnet:?"))
}

/// A `magnet:` the *first* launch was started with, handed out once.
///
/// The second launch is `deliver_deep_links`'s; this is the cold start, where
/// the plugin would have answered `getCurrent` had the scheme been one of its
/// own. It is not, so the frontend asks here as well — once, for the same
/// reason argv files are taken once: a second ask (a remount, say) must not
/// offer the link again. Always empty on macOS, where a magnet is an Apple
/// Event and the plugin's.
#[tauri::command]
fn take_launch_magnet() -> Option<String> {
    static TAKEN: AtomicBool = AtomicBool::new(false);
    if TAKEN.swap(true, Ordering::SeqCst) {
        return None;
    }
    std::env::args().skip(1).find(|a| is_magnet_arg(a))
}

/// Raise the open-file limit before anything in this process can spend it.
///
/// **launchd hands a GUI application a soft `RLIMIT_NOFILE` of 256**, and this
/// player is not a program that can live inside it: librqbit holds one open
/// descriptor per file of every torrent in its session — a Blu-ray release is
/// 79 of them by itself — beside the peer sockets, mpv's own connections to the
/// loopback stream server, the webview and Metal's shader caches.
///
/// Running out is not the failure it sounds like, and that is the whole reason
/// this is here. `EMFILE` on a socket is visible and recoverable; what is
/// neither is what macOS does to the media stack when a subsystem is reached
/// for the *first* time while the table is full. Measured: a cold
/// `AudioComponentInstanceNew` answers **-1** (mpv logs it as
/// `unable to open audio component ([255][255][255][255]/-1)` and falls back to
/// an `avfoundation` output that never advances its clock), and
/// `VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC)` answers **0**, which
/// reaches libavcodec as `kVTCouldNotFindVideoDecoderErr` — "VideoToolbox
/// decoder for this format not found" — and drops every hwdec rung into
/// software. **Both verdicts are then cached for the life of the process**:
/// measured, they still fail after every descriptor has been released, so one
/// brief moment at the ceiling costs the session its hardware decoding and its
/// audio clock, and with mpv syncing video to audio the picture simply stops.
/// On screen that is a player whose pause button toggles while the position
/// never moves, with nothing anywhere to connect it to a file limit.
///
/// librqbit ships the helper for this and its own CLI calls it; embedding the
/// library means inheriting the obligation. The hard limit under launchd is
/// unlimited, and the crate knows the stricter ceiling macOS keeps in
/// `kern.maxfilesperproc`, so this is one call and not a negotiation.
///
/// Returns the line to log rather than logging it: stderr is captured only
/// after this has run, and the limit is exactly what a report has to say.
fn raise_fd_limit() -> String {
    match librqbit::try_increase_nofile_limit() {
        Ok(limit) => format!("[startup] open-file limit: {limit}"),
        // Not fatal: the player still runs, it is the torrent session that will
        // be living dangerously — so say which of the two this is.
        Err(e) => format!("[startup] could not raise the open-file limit: {e:#}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before everything: the installer and the uninstaller start the executable
    // only to write or remove its shell registration (shell_handler.rs), and
    // that run must not raise a window or meet the single-instance guard.
    if shell_handler::handle_install_flag() {
        return;
    }
    // First, and before any of it: a descriptor spent before this runs is spent
    // against 256.
    let fd_limit = raise_fd_limit();
    // Second, so every line after it reaches the report: stderr into a ring
    // (logs.rs), and the verbose flag from `FP_CAST_DEBUG`.
    logs::install();
    eprintln!("{fd_limit}");

    // Before the builder, because the single-instance guard is set up inside
    // it: a copy relaunched by an in-place update has to let its predecessor
    // exit first, or it finds the guard, hands over its argv and disappears.
    update::wait_for_predecessor();

    // Before the builder, because the window needs an engine to be drawn with
    // and there is no lesser version of that: the whole interface is HTML over
    // mpv's view, so a missing WebView2 runtime is not a degraded window but no
    // window at all — nothing even to put the explanation in. An installation
    // gets the runtime from its installer; a portable copy has none, which is
    // what webview2.rs is for. It gives up only after it has said why.
    if !webview2::ensure() {
        return;
    }
    // And then what the predecessor could not delete, because the files it
    // renamed out of the way were still mapped into it.
    update::sweep_in_background();

    // Before the frontend can ask mpv to start: on Windows, libmpv is loaded
    // here first, so a machine that cannot load it is told why.
    libmpv_load::preload();

    #[cfg(target_os = "macos")]
    point_vulkan_at_bundled_driver();

    // The single-instance guard is keyed on the identifier, which a development
    // build shares with an installed one — so running one while the other is
    // open makes the newcomer hand over its argv and exit **without a word**,
    // which reads as a build that does not start. Debug builds can be told to
    // skip it; a release binary has no such switch and always takes the guard,
    // because forwarding a file from Explorer to the window that is already
    // open is the whole point of it.
    let mut builder = tauri::Builder::default();
    #[cfg(debug_assertions)]
    let skip_guard = std::env::var("FP_NO_SINGLE_INSTANCE").is_ok();
    #[cfg(not(debug_assertions))]
    let skip_guard = false;
    if skip_guard {
        eprintln!("[startup] single-instance guard skipped (FP_NO_SINGLE_INSTANCE)");
    } else {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            // A second launch ("Open with" again, say): focus the existing
            // window and hand the file to it.
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
            if wants_fullscreen(&args) {
                request_fullscreen(app);
            }
            deliver_files(
                app,
                pick_file_args(&args, Some(std::path::Path::new(&cwd))),
            );
            // A `frameplayer://join/<code>` link on Windows arrives as the argv
            // of a *second* launch, which single-instance forwards here. On
            // macOS the same link is an Apple Event and the deep-link plugin
            // picks it up itself, so this half is Windows-shaped by nature —
            // `pick_file_args` above already ignores it, since it keeps only
            // arguments that exist on disk and `http(s)` links.
            deliver_deep_links(app, &args);
        }));
    }

    let app = builder
        // After single-instance, which is what the plugin's own documentation
        // asks for: on Windows a link opens a second process, and that process
        // has to hand over and exit rather than register itself as the handler.
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_libmpv::init())
        .manage(step_engine::StepState::default())
        .manage(thumb_service::ThumbState::default())
        .manage(PendingOpen::from_args(&std::env::args().collect::<Vec<_>>()))
        // An Arc rather than the value: the HTTP server's connection tasks
        // outlive any one command call and need a handle of their own.
        .manage(std::sync::Arc::new(torrent::TorrentService::default()))
        // Same shape for the same reason: the cast session task and the LAN
        // file server's connections outlive any one command call.
        .manage(std::sync::Arc::new(cast::CastService::default()))
        .manage(std::sync::Arc::new(dlna::DlnaService::default()))
        .invoke_handler(tauri::generate_handler![
            take_pending_files,
            take_fullscreen_request,
            take_launch_magnet,
            open_file_ready,
            double_click_time,
            primary_button_down,
            webview_version,
            libmpv_load::libmpv_load_error,
            logs::debug_log_set,
            logs::debug_log_state,
            logs::diag_mpv_log_path,
            logs::diag_collect,
            logs::diag_save,
            subtitle_fonts::subtitle_fonts_dir,
            subtitle_fonts::subtitle_fonts_list,
            subtitle_fonts::subtitle_font_add,
            subtitle_fonts::subtitle_font_remove,
            hdr_status,
            window_buttons,
            window_enter_fullscreen,
            window_fullscreen_mask,
            window_float_over_fullscreen,
            window_pinch_mode,
            audio_output::audio_output_default,
            airplay::airplay_open,
            airplay::airplay_replace,
            airplay::airplay_status,
            airplay::airplay_control,
            airplay::airplay_select,
            airplay::airplay_disconnect,
            airplay_hls::airplay_hls_prepare,
            airplay::airplay_detect,
            airplay::airplay_routes,
            now_playing::now_playing_start,
            now_playing::now_playing_set,
            window_shape::window_shape_lock,
            window_shape::window_frame_glide,
            window_shape::window_video_fade,
            zoom_pan,
            folder_entries,
            paths_exist,
            ytdlp_path,
            oembed_title,
            ytdlp_status,
            ytdlp_install,
            ytdlp_update,
            user_mpv_conf,
            mpv_shader_cache_dir,
            mpv_wid,
            third_party_notices,
            mpv_conf_set,
            frame_step::frame_step_probe,
            step_engine::step_prewarm,
            step_engine::step_enter,
            step_engine::step_move,
            step_engine::step_exit,
            thumb_service::thumb_start,
            thumb_service::thumb_get,
            thumb_service::container_titles,
            audio_meta::cover_art,
            audio_meta::audio_track_numbers,
            audio_meta::audio_durations,
            thumb_service::poster_frame,
            thumb_service::crop_detect,
            thumb_service::set_private_paths,
            thumb_service::forget_thumbs,
            trash::trash_file,
            portable::portable_state,
            shell_handler::shell_handler_state,
            shell_handler::shell_handler_set,
            update::update_check,
            update::update_prepare,
            update::update_commit,
            external_dirs::external_track_dirs,
            thumb_service::forget_thumbs_under,
            thumb_service::clear_thumb_cache,
            torrent::torrent_add,
            torrent::torrent_status,
            torrent::torrent_set_seeding,
            torrent::torrent_set_port_forward,
            torrent::torrent_set_proxy,
            torrent::torrent_set_encryption,
            torrent::torrent_set_route,
            net_route::net_interfaces,
            torrent::torrent_port_status,
            torrent::torrent_prefetch,
            torrent::torrent_local_path,
            torrent::torrent_offline_file,
            thumb_service::poster_capture,
            thumb_service::poster_saved,
            thumb_service::poster_frame_path,
            thumb_service::poster_from_frame,
            thumb_service::forget_poster,
            thumb_service::poster_frame_ready,
            thumb_service::discard_poster_frame,
            thumb_service::purge_link_posters,
            thumb_service::prune_posters,
            torrent::torrent_buffered,
            torrent::torrent_release,
            torrent::torrent_list,
            torrent::torrent_forget,
            torrent::torrent_relocate,
            torrent::torrent_clear_cache,
            torrent::torrent_forget_files,
            torrent::torrent_set_dir,
            torrent::torrent_dir,
            dlna::cast_diagnose,
            dlna::dlna_discover_start,
            dlna::dlna_discover_stop,
            dlna::dlna_devices,
            dlna::dlna_connect,
            dlna::dlna_load,
            dlna::dlna_load_url,
            dlna::dlna_status,
            dlna::dlna_control,
            dlna::dlna_disconnect,
            cast::cast_serve_torrent,
            cast::cast_load_url,
            cast::cast_discover_start,
            cast::cast_discover_stop,
            cast::cast_devices,
            cast::cast_connect,
            cast::cast_load,
            cast::cast_prepare,
            cast::cast_prepare_tracks,
            cast::cast_prepare_cached,
            cast::cast_prepare_cancel,
            cast::cast_hls_prepare,
            cast::cast_cache_size,
            cast::cast_clear_cache,
            cast::cast_forget_prepared,
            cast::cast_control,
            cast::cast_status,
            cast::cast_disconnect,
            catalog::catalog_ready,
            mirror::mirror_preferred,
            catalog::catalog_config,
            announce::announce_cached,
            announce::announce_fetch,
            announce::announce_media,
            announce::announce_first_start,
            catalog::catalog_trending,
            catalog::catalog_search,
            catalog::catalog_details,
            catalog::catalog_releases,
            catalog::catalog_find_update,
            catalog::catalog_torrent,
            feed::feed_read,
            feed::feed_torrent,
            opensubtitles::subs_search,
            opensubtitles::subs_download,
            opensubtitles::subs_login,
            opensubtitles::subs_logout,
            opensubtitles::subs_account,
            opensubtitles::subs_delete_file,
            opensubtitles::release_hash,
            screenshot::screenshot_dir,
            screenshot::screenshot_clip_path,
            screenshot::screenshot_to_clipboard,
            #[cfg(target_os = "macos")]
            macos_menu::sync_window_menu,
            #[cfg(target_os = "macos")]
            macos_menu::set_menu_locale,
        ])
        .on_window_event(|window, event| {
            // The hidden `veil` shutter window (Windows only — `create_veil`)
            // keeps the app alive, so "exit when all windows are closed" never
            // fires on its own: without an explicit exit, closing the player
            // left a zombie process behind (and single-instance forwarded files
            // from Explorer into nowhere).
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::Destroyed => window.app_handle().exit(0),
                    // Every resize (fullscreen enter/exit included) re-checks
                    // the drag-border visibility; the state self-heals.
                    #[cfg(windows)]
                    tauri::WindowEvent::Resized(_) => sync_drag_resize_borders(window),
                    _ => {}
                }
            }
        })
        .setup(|app| {
            let _ = ffmpeg_the_third::init();
            // A link's frame left by a run that ended while mpv wrote it.
            thumb_service::sweep_poster_frames(app.handle());
            // The default output device, for the per-device audio offset.
            audio_output::watch(app.handle().clone());
            // Recon only, off by default: see dlna/headless.rs. It has to run inside the
            // app because macOS drops multicast for a process with no Local
            // Network permission, which makes a CLI probe answer "nothing here"
            // whatever the network holds.
            if std::env::var("FP_DLNA_PROBE").is_ok() {
                tauri::async_runtime::spawn(dlna::probe());
            }
            // `FP_DLNA_PLAY=<file>` drives a whole DLNA session through the
            // same commands the picker calls — how the transport is tested
            // without a hand on the mouse.
            if let Ok(path) = std::env::var("FP_DLNA_PLAY") {
                let handle = app.handle().clone();
                let target = std::env::var("FP_DLNA_TARGET").ok();
                tauri::async_runtime::spawn(async move {
                    dlna::selftest(&handle, target, path).await;
                });
            }
            // `FP_AIRPLAY_PLAY=<file>`: one AirPlay session through the same
            // functions the menu calls, logged — the twin of FP_DLNA_PLAY, and
            // how a new receiver is checked. See airplay.rs.
            #[cfg(target_os = "macos")]
            if let Ok(path) = std::env::var("FP_AIRPLAY_PLAY") {
                tauri::async_runtime::spawn(airplay::selftest(app.handle().clone(), path));
            }
            // A registration an older version wrote — an installation updated
            // in place, which no installer ran for — is brought up to date.
            shell_handler::refresh(app.handle());
            // `FP_SHELL_HANDLER=on|off` takes or gives back the shell
            // registration a portable copy would normally decide from its own
            // settings switch — the undo path is the safety valve on an
            // automatic registry write, so it has to be testable.
            if let Ok(want) = std::env::var("FP_SHELL_HANDLER") {
                let on = want == "on";
                match shell_handler::shell_handler_set(app.handle().clone(), on) {
                    Ok(()) => eprintln!("[shell] handler set to {want} by FP_SHELL_HANDLER"),
                    Err(e) => eprintln!("[shell] FP_SHELL_HANDLER failed: {e}"),
                }
            }
            // `FP_UPDATE_AUTO=<seconds>` runs the whole Windows in-place
            // update through the same commands the update button calls, with
            // the player playing — how the swap is tested without a release and
            // without a hand on the mouse. See scripts/update-test.ps1.
            if std::env::var("FP_UPDATE_AUTO").is_ok() {
                update::selftest(app.handle());
            }
            // Quieten OUR copy of libavcodec. mpv links its own and installs a
            // log callback for it (its lines read `[ffmpeg/video] hevc: …`);
            // ours keeps libavcodec's default, which writes straight to stderr
            // as `[hevc @ 0x…] …` — two independent copies in one process, so
            // mpv's callback never covers this one. The thumbnail service
            // decodes whole files in software, and a chatty stream (Dolby
            // Vision RPU notices, for one) then buries everything else in the
            // dev console. Errors still get through; warnings about a file we
            // are only sampling frames from are not ours to report.
            ffmpeg_the_third::util::log::set_level(ffmpeg_the_third::util::log::Level::Error);
            // Before the window, so before the frontend writes mpv.conf: see
            // install_count.rs for why that order is the whole of it.
            install_count::start(app.handle());
            announce::note_first_start(app.handle());
            create_main_window(app);
            #[cfg(not(target_os = "macos"))]
            create_veil(app);
            if let Some(win) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                {
                    macos_chrome::apply(&win);
                    macos_chrome::watch_scroll_phase(app.handle());
                    macos_chrome::watch_pinch(app.handle());
                    // English first; the frontend owns the language choice and
                    // corrects the menu from `onMount`, before the window is
                    // shown and long before the menu bar is ever drawn.
                    if let Err(e) = macos_menu::build(app.handle(), "en") {
                        eprintln!("[macos_menu] failed to build the menu: {e}");
                    }
                }
                // The resize constraint behind "match video aspect ratio". Here
                // because a window can only be subclassed from the thread that
                // owns it; macOS needs nothing installed.
                #[cfg(windows)]
                window_shape::install(&win);
                window_guard::clamp_to_visible_area(&win);
                // The window is created hidden (visible: false) and shown from
                // JS once it has a black background. Safety net for a broken
                // frontend: force it visible after 3 seconds.
                let fallback = win.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    let _ = fallback.show();
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // `.run(context)` is replaced by `.build()` + `.run(callback)` purely for
    // RunEvent::Opened: on macOS, Finder ("Open with", double-clicking an
    // associated file) does not pass the path in argv — it arrives here as an
    // Apple Event. Without this handler the player started on an empty screen.
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &_event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            deliver_files(_app, paths);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(rest: &[&str]) -> Vec<String> {
        std::iter::once("frame-player.exe")
            .chain(rest.iter().copied())
            .map(String::from)
            .collect()
    }

    #[test]
    fn stream_links_are_picked_beside_files() {
        let picked = pick_file_args(&argv(&[
            "HTTP://127.0.0.1:8090/stream/video.mkv?link=abc&play",
            "https://example.com/a.m3u8",
            "--after-update=1",
            "magnet:?xt=urn:btih:abc",
            "frameplayer://join/abc",
            "ftp://example.com/a.mkv",
            "no-such-file.mkv",
        ]), None);
        assert_eq!(
            picked,
            [
                "HTTP://127.0.0.1:8090/stream/video.mkv?link=abc&play",
                "https://example.com/a.m3u8",
            ]
        );
    }

    #[test]
    fn the_fullscreen_flag_is_read_and_is_not_a_file() {
        for flag in ["-f", "--fullscreen", "--fs"] {
            assert!(wants_fullscreen(&argv(&[flag])), "{flag}");
            assert!(wants_fullscreen(&argv(&["film.mkv", flag])), "{flag}");
            assert!(pick_file_args(&argv(&[flag]), Some(&std::env::temp_dir())).is_empty());
        }
        for other in ["f", "-F", "-fs", "/f", "--after-update=1", "https://example.com/?-f"] {
            assert!(!wants_fullscreen(&argv(&[other])), "{other}");
        }
        // The executable's own name is not an argument.
        assert!(!wants_fullscreen(&["-f".to_string()]));
    }

    /// Issue #66: a name relative to the launcher's directory is resolved
    /// against that directory, not this process's, and comes back absolute —
    /// a relative path in the watch history is under no excluded folder.
    #[test]
    fn a_relative_file_is_resolved_against_the_launchers_directory() {
        let dir = std::env::temp_dir().join(format!("fp-argv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ep 1.mkv"), b"").unwrap();
        let picked = pick_file_args(&argv(&["ep 1.mkv"]), Some(&dir));
        let elsewhere = pick_file_args(&argv(&["ep 1.mkv"]), None);
        let absolute = pick_file_args(&argv(&[dir.join("ep 1.mkv").to_str().unwrap()]), None);
        std::fs::remove_dir_all(&dir).unwrap();
        let want = short_form(&dir.join("ep 1.mkv"));
        assert_eq!(picked, std::slice::from_ref(&want));
        assert!(elsewhere.is_empty());
        assert_eq!(absolute, [want]);
    }

    #[test]
    fn a_scheme_alone_is_not_a_link() {
        assert!(!is_stream_arg("http"));
        assert!(!is_stream_arg("http:/x"));
        assert!(!is_stream_arg("путь"));
        assert!(is_stream_arg("http://x"));
    }
}
