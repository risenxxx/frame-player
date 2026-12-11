//! The player's small Rust commands, as plain functions the `native:mpv` module exports. Each one
//! mirrors the command of the same name in version 1's `src-tauri/src` (cited per function), minus
//! Tauri. Paths come from version 2's own data and resource directories (`data_dir`,
//! `resource_dir`), so nothing here reads or writes version 1's settings.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{json, Value};

use crate::sys;

const MPV_CONF_TEMPLATE: &str = include_str!("mpv.conf.template");

/// An argument that asks for fullscreen: `-f`, `--fullscreen`, or mpv's own `--fs`. It is never a file,
/// even where one of that name lies in the working directory.
pub fn is_fullscreen_flag(arg: &str) -> bool {
    matches!(arg, "-f" | "--fullscreen" | "--fs")
}

/// Whether the command line (the executable's own name first) asks for fullscreen.
pub fn wants_fullscreen(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| is_fullscreen_flag(a))
}

/// What the player opens for a URL the system hands it (macOS: Finder, Open With, the Dock): the
/// path of a `file:` URL, percent-decoded, and any other URL as it is, as a link on the command line
/// would be. `None` for a `file:` URL that names no absolute path.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub fn opened_path(url: &str) -> Option<String> {
    let Some(rest) = url.strip_prefix("file://") else {
        return Some(url.to_string());
    };
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    if !rest.starts_with('/') {
        return None;
    }
    let rest = rest.split(['?', '#']).next().unwrap_or(rest);
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(h << 4 | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let path = String::from_utf8_lossy(&out).into_owned();
    // A folder's URL ends in a slash; the player's paths do not.
    Some(if path.len() > 1 { path.trim_end_matches('/').to_string() } else { path })
}

/// The scheme of a link to the player itself (`frameplayer2://join/<code>`, a room's invitation).
/// Version 1's `frameplayer://` is not ours and is never declared here.
pub const LINK_SCHEME: &str = "frameplayer2";

/// Whether a URL the system hands the player is a link to the player itself, for the page to offer,
/// and not something to play.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub fn is_player_link(url: &str) -> bool {
    url.split_once(':').is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case(LINK_SCHEME))
}

/// Frame Player 2's identifier, which names its data folder: version 1's is `app.frameplayer`, and the
/// two must never share one. It is permanent: "beta" is a state of a version (`2.0.0-beta.N`), never part
/// of a name, an identifier, a folder or a feed.
pub const APP_ID: &str = "app.frameplayer2";

/// The folder a portable copy keeps everything in, at its root beside `current/` (which an update
/// replaces whole). Its own name, never version 1's `.data`: a version 2 zip unpacked into a version 1
/// portable folder finds that one there and must not write it (ROADMAP-v2, V2-29).
pub const PORTABLE_DATA: &str = "FramePlayer2-data";

/// Windows: the root of a portable copy, the folder Velopack's `Portable.zip` unpacks: this executable
/// runs from its `current\`, and the root holds `Update.exe` and Velopack's `.portable` marker (the
/// test Velopack's own locator makes, `locator.rs` in the 1.2.161 crate). Read once, before any path
/// is resolved. `None` for an installed copy, a development build, and on macOS, where Velopack calls
/// every bundle portable and the state stays in the user's Library.
pub fn portable_root() -> Option<&'static Path> {
    static ROOT: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    ROOT.get_or_init(|| {
        if !cfg!(windows) {
            return None;
        }
        let exe = std::env::current_exe().ok()?;
        portable_root_of(&exe, |p| p.exists()).map(Path::to_path_buf)
    })
    .as_deref()
}

/// [`portable_root`] for a given executable, `exists` answering for the file system (the tests).
fn portable_root_of(exe: &Path, exists: impl Fn(&Path) -> bool) -> Option<&Path> {
    let current = exe.parent()?;
    if !current.file_name()?.to_string_lossy().eq_ignore_ascii_case("current") {
        return None;
    }
    let root = current.parent()?;
    (exists(&root.join(".portable")) && exists(&root.join("Update.exe"))).then_some(root)
}

/// Where version 2 keeps its state: Skathi's storage, settings files, caches, fonts, screenshots.
/// `FPUI_DATA_DIR` overrides it (tests, isolated runs); a portable copy keeps it in
/// [`PORTABLE_DATA`] at its root; otherwise the per-user application data folder under [`APP_ID`].
/// On Windows that is the roaming one (`%APPDATA%`), where version 1 keeps its own.
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FPUI_DATA_DIR") {
        return PathBuf::from(dir);
    }
    if let Some(root) = portable_root() {
        return root.join(PORTABLE_DATA);
    }
    #[cfg(target_os = "macos")]
    let base = PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support");
    #[cfg(windows)]
    let base = PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default());
    base.join(APP_ID)
}

/// Where the player's caches go (torrent data, thumbnails and posters, prepared cast copies): a
/// place the system treats as disposable and never backs up or roams. macOS: `~/Library/Caches`
/// under [`APP_ID`] (Time Machine skips it; Application Support would put a season of partial
/// downloads into every backup). Windows: `%LOCALAPPDATA%` under [`APP_ID`], not the roaming
/// `%APPDATA%` a domain logon copies to a server. `FPUI_DATA_DIR` and a portable copy keep
/// everything in one folder.
pub fn cache_dir() -> PathBuf {
    // A test run never touches the installed player's caches: every purge a
    // test reaches (a torrent's folder deleted, a file forgotten) works on a
    // folder of its own.
    #[cfg(test)]
    return std::env::temp_dir().join(format!("fp-test-cache-{}", std::process::id()));
    #[cfg_attr(test, allow(unreachable_code))]
    if std::env::var_os("FPUI_DATA_DIR").is_some() || portable_root().is_some() {
        return data_dir().join("cache");
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join("Library/Caches").join(APP_ID);
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(local).join(APP_ID).join("cache");
    }
    data_dir().join("cache")
}

/// Betas before [`cache_dir`] kept the thumbnails, the posters and the cast copies in the data
/// folder's `cache/`. Moved once, at start, by a rename (the same volume on both systems); a folder
/// that cannot be moved stays where it is and is simply not read again. mpv's compiled shaders
/// (`cache/shaders`) moved later and go the same way; Skathi's own `cache/http` stays: it is its.
pub fn move_old_caches() {
    if std::env::var_os("FPUI_DATA_DIR").is_some() || portable_root().is_some() {
        return;
    }
    let (old, new) = (data_dir().join("cache"), cache_dir());
    if old == new {
        return;
    }
    for name in ["thumbs", "posters", "cast", "shaders"] {
        let from = old.join(name);
        let to = new.join(name);
        if from.is_dir() && !to.exists() && std::fs::create_dir_all(&new).is_ok() {
            if let Err(e) = std::fs::rename(&from, &to) {
                eprintln!("[cache] {name} stays in the data folder: {e}");
            }
        }
    }
}

/// The page's `portableState`: `{ portable, installed, location }`. `installed` is version 1's
/// question (did an installer put this copy here, and so own its registration); a Velopack portable
/// copy never ran one, so it is the opposite of `portable`. `location` is the data folder either way.
#[cfg(windows)]
pub fn portable_state() -> Value {
    let portable = portable_root().is_some();
    json!({ "portable": portable, "installed": !portable, "location": data_dir().to_string_lossy() })
}

/// A copy laid out as a release lays it out: the payload lies beside the executable on Windows (a
/// Velopack install, a portable copy, or a folder laid out like one), in `Contents/Resources` of an
/// app bundle on macOS; not in the source tree. A portable copy is one too: it logs to a file and
/// updates itself; what it must not do unasked is register itself ([`portable_root`], shell.rs).
pub fn installed() -> bool {
    installed_payload().is_some()
}

/// `…/X.app/Contents` when this executable runs from `X.app/Contents/MacOS`.
#[cfg(target_os = "macos")]
pub fn bundle_contents() -> Option<&'static Path> {
    static CONTENTS: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    CONTENTS
        .get_or_init(|| {
            let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
            let macos = exe.parent()?;
            let contents = macos.parent()?;
            (macos.file_name()? == "MacOS" && contents.file_name()? == "Contents").then(|| contents.to_path_buf())
        })
        .as_deref()
}

/// Where an installed copy keeps its read-only files: `Contents/Resources` of the bundle (macOS),
/// the executable's folder (Windows).
fn installed_root() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    return bundle_contents().map(|c| c.join("Resources"));
    #[cfg(windows)]
    return std::env::current_exe().ok()?.parent().map(Path::to_path_buf);
}

fn installed_payload() -> Option<PathBuf> {
    let path = installed_root()?.join("app.skpk");
    path.exists().then_some(path)
}

/// What Tauri calls the resource directory: `lua/`, `shaders/` and the notices. `FPUI_RESOURCES`,
/// else an installed copy's (the bundle's `Contents/Resources` on macOS, `resources/` beside the
/// executable on Windows), else the one `scripts/stage.mjs` fills in the source tree (a development
/// build).
pub fn resource_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("FPUI_RESOURCES") {
        return PathBuf::from(dir);
    }
    #[cfg(target_os = "macos")]
    if let Some(res) = installed_root().filter(|r| r.join("lua").is_dir()) {
        return res;
    }
    beside_exe("resources").unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"))
}

/// The interface's payload: `FPUI_PAYLOAD`, else an installed copy's `app.skpk`, else the one
/// `sk publish --payload-only` writes in the source tree.
pub fn payload_file() -> PathBuf {
    if let Some(file) = std::env::var_os("FPUI_PAYLOAD") {
        return PathBuf::from(file);
    }
    installed_payload()
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("app/dist/release/.sk/app.skpk"))
}

fn beside_exe(name: &str) -> Option<PathBuf> {
    let path = std::env::current_exe().ok()?.parent()?.join(name);
    path.exists().then_some(path)
}

/// Version 2's mpv.conf directory (version 1's is `app.frameplayer`'s config folder).
fn config_dir() -> Result<PathBuf, String> {
    let dir = data_dir().join("config");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// lib.rs `folder_entries`: every plain, non-hidden file next to `path`, unsorted.
pub fn folder_entries(path: &str) -> Result<Vec<String>, String> {
    let parent = Path::new(path).parent().ok_or_else(|| "the file has no parent directory".to_string())?;
    let dir = std::fs::read_dir(parent).map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for entry in dir.flatten() {
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(true) {
            continue;
        }
        if entry.file_name().to_str().is_some_and(|n| n.starts_with('.')) {
            continue;
        }
        if let Some(full) = entry.path().to_str() {
            files.push(full.to_string());
        }
    }
    Ok(files)
}

/// lib.rs `paths_exist`: which of these paths still exist, in order.
pub fn paths_exist(paths: &[String]) -> Vec<bool> {
    paths.iter().map(|p| Path::new(p).exists()).collect()
}

// ---- opensubtitles.rs `release_hash`: what a room compares two copies of a local file by.

const HASH_CHUNK: u64 = 64 * 1024;

/// The OpenSubtitles hash: the file's size plus every little-endian 64-bit word of its first and last
/// 64 KiB, wrapping. Version 1's, word for word: the two versions meet in one room.
pub(crate) fn movie_hash(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    if size < HASH_CHUNK * 2 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "file shorter than 128 KiB"));
    }
    let mut hash = size;
    let mut buf = vec![0u8; HASH_CHUNK as usize];
    for from in [0, size - HASH_CHUNK] {
        file.seek(SeekFrom::Start(from))?;
        file.read_exact(&mut buf)?;
        for word in buf.as_chunks::<8>().0 {
            hash = hash.wrapping_add(u64::from_le_bytes(*word));
        }
    }
    Ok((hash, size))
}

/// `{ hash, size }` of a local file (lower-case hex, 16 characters). A private file refuses here too:
/// the page's `contentOf` has refused it already, and the answer goes to other people.
pub fn release_hash(path: &str) -> Result<serde_json::Value, String> {
    if path.contains("://") {
        return Err("not a local file".into());
    }
    if crate::thumbs::is_private(path) {
        return Err("private".into());
    }
    let (hash, size) = movie_hash(Path::new(path)).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "hash": format!("{hash:016x}"), "size": size }))
}

// ---- external_dirs.rs `external_track_dirs`: folders below the file's own that hold subtitles or
// audio tracks, as relative paths mpv takes in `sub-file-paths` / `audio-file-paths`.

const SUB_EXTS: &[&str] = &[
    "ass", "idx", "lrc", "mks", "pgs", "rt", "sbv", "scc", "smi", "srt", "ssa", "sub", "sup", "utf", "utf-8", "utf8", "vtt",
];
const AUDIO_EXTS: &[&str] = &[
    "3gp", "aac", "ac3", "aif", "aiff", "amr", "ape", "au", "awb", "dts", "eac3", "flac", "m4a", "mka", "mp3", "oga", "ogg",
    "ogm", "opus", "thd", "wav", "wma", "wv",
];
const MAX_DEPTH: usize = 3;
const MAX_ENTRIES: usize = 4000;

fn ext_of(name: &str) -> Option<String> {
    Path::new(name).extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase())
}

fn dir_name(entry: &std::fs::DirEntry) -> Option<String> {
    let ft = entry.file_type().ok()?;
    if !ft.is_dir() || ft.is_symlink() {
        return None;
    }
    let name = entry.file_name().to_str()?.to_string();
    if name.starts_with('.') || name.contains(':') || name.contains(';') {
        return None;
    }
    Some(name)
}

fn scan(root: &Path) -> (Vec<String>, Vec<String>) {
    let (mut subs, mut audio) = (Vec::new(), Vec::new());
    let mut queue: VecDeque<(PathBuf, String, usize)> = VecDeque::new();
    let mut budget = MAX_ENTRIES;
    let Ok(top) = std::fs::read_dir(root) else { return (subs, audio) };
    for entry in top.flatten() {
        if budget == 0 {
            break;
        }
        budget -= 1;
        if let Some(name) = dir_name(&entry) {
            queue.push_back((entry.path(), name, 1));
        }
    }
    while let Some((dir, rel, depth)) = queue.pop_front() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let (mut has_sub, mut has_audio) = (false, false);
        for entry in rd.flatten() {
            if budget == 0 {
                break;
            }
            budget -= 1;
            if let Some(name) = dir_name(&entry) {
                if depth < MAX_DEPTH {
                    queue.push_back((entry.path(), format!("{rel}/{name}"), depth + 1));
                }
                continue;
            }
            let Some(ext) = entry.file_name().to_str().and_then(ext_of) else { continue };
            has_sub |= SUB_EXTS.contains(&ext.as_str());
            has_audio |= AUDIO_EXTS.contains(&ext.as_str());
        }
        if has_sub {
            subs.push(rel.clone());
        }
        if has_audio {
            audio.push(rel);
        }
    }
    (subs, audio)
}

pub fn external_track_dirs(path: &str) -> Value {
    let Some(parent) = Path::new(path).parent() else { return json!({ "subs": [], "audio": [] }) };
    let (subs, audio) = scan(parent);
    json!({ "subs": subs, "audio": audio })
}

// ---- lib.rs `user_mpv_conf` / `mpv_conf_set`

/// mpv.conf, created from the template on first use, parsed as `key=value` (`wid` never passes).
pub fn user_mpv_conf() -> Result<Value, String> {
    let path = config_dir()?.join("mpv.conf");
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
            if k.is_empty() || k == "wid" {
                continue;
            }
            options.push(json!([k, v]));
        }
    }
    Ok(json!({ "path": path.to_string_lossy(), "options": options }))
}

/// Changes only the last uncommented line with `key` (or appends one, or comments it out for `None`).
pub fn mpv_conf_set(key: &str, value: Option<&str>) -> Result<(), String> {
    let path = config_dir()?.join("mpv.conf");
    let text = if path.exists() {
        std::fs::read_to_string(&path).map_err(|e| e.to_string())?
    } else {
        MPV_CONF_TEMPLATE.to_string()
    };
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let mut target = None;
    for (i, line) in lines.iter().enumerate() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if t.split_once('=').is_some_and(|(k, _)| k.trim() == key) {
            target = Some(i);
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

/// lib.rs `third_party_notices`: the notices from the resource directory.
pub fn third_party_notices() -> Result<String, String> {
    let path = resource_dir().join("THIRD-PARTY-NOTICES.md");
    std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
}

// ---- screenshot.rs

/// Where screenshots go. Version 1's is `~/Pictures/Frame Player`; version 2 keeps its own until
/// the settings move (V2-3).
pub fn screenshot_dir() -> Result<String, String> {
    let dir = data_dir().join("screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// The scratch PNG on its way to the clipboard: one fixed name in the temp directory.
pub fn screenshot_clip_path() -> String {
    std::env::temp_dir().join("fpui-clipboard.png").to_string_lossy().into_owned()
}

/// Puts the PNG mpv wrote on the clipboard and deletes it. The player decodes it to RGBA for
/// arboard; NSPasteboard takes the PNG bytes as they are.
pub fn screenshot_to_clipboard(path: &str) -> Result<(), String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    sys::clipboard_png(bytes)?;
    let _ = std::fs::remove_file(path);
    Ok(())
}

/// trash.rs `trash_file`: an existing regular file at an absolute path, to the Trash and nowhere
/// else. (The player also lets its storyboard decoder go of the file first; there is none here.)
pub fn trash_file(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("not an absolute path".into());
    }
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    sys::trash(path)
}

// ---- lib.rs `debug_log_state` / `debug_log_set`: the verbose switch, live and forgotten at
// restart. Libraries' debug lines (`logs::install_logger`), the protocol logs of casting and
// the size of the report's log tails read it.

static VERBOSE: AtomicBool = AtomicBool::new(false);
static SINCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// `{ verbose, since, from_env }`, `since` in milliseconds since the epoch and null while off.
pub fn debug_log_state() -> Value {
    let on = VERBOSE.load(Ordering::Relaxed);
    let since = SINCE.load(Ordering::Relaxed);
    json!({ "verbose": on, "since": if on { json!(since) } else { Value::Null }, "from_env": false })
}

pub fn debug_log_set(on: bool) -> Value {
    if on && !VERBOSE.load(Ordering::Relaxed) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        SINCE.store(now, Ordering::Relaxed);
    }
    VERBOSE.store(on, Ordering::Relaxed);
    debug_log_state()
}

/// lib.rs `mpv_shader_cache_dir`: where mpv keeps compiled shaders (libmpv has none by default).
/// With the other caches ([`cache_dir`]): a compiled pass is rebuilt when it is missing, so it
/// belongs where the system may clear it and nothing backs it up or roams it.
pub fn mpv_shader_cache_dir() -> Result<String, String> {
    let dir = cache_dir().join("shaders");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    Ok(dir.to_string_lossy().into_owned())
}

/// The verbose switch, for what logs more when it is on (`logs::verbose`, the cast discovery).
pub fn verbose() -> bool {
    VERBOSE.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fullscreen_flag_is_read_anywhere_after_the_executable() {
        let argv = |rest: &[&str]| std::iter::once("frameplayer").chain(rest.iter().copied()).map(String::from).collect::<Vec<_>>();
        for flag in ["-f", "--fullscreen", "--fs"] {
            assert!(wants_fullscreen(&argv(&[flag])), "{flag}");
            assert!(wants_fullscreen(&argv(&["film.mkv", flag])), "{flag}");
        }
        for other in ["f", "-F", "-fs", "/f", "film.mkv"] {
            assert!(!wants_fullscreen(&argv(&[other])), "{other}");
        }
        // The executable's own name is not an argument.
        assert!(!wants_fullscreen(&["-f".to_string()]));
    }

    #[test]
    fn an_opened_url_is_a_path_or_stays_a_link() {
        assert_eq!(opened_path("file:///Users/x/Movies/a%20film%20%E2%84%961.mkv").as_deref(), Some("/Users/x/Movies/a film \u{2116}1.mkv"));
        assert_eq!(opened_path("file://localhost/tmp/b.mp4").as_deref(), Some("/tmp/b.mp4"));
        assert_eq!(opened_path("file:///Volumes/Disk/Season%201/").as_deref(), Some("/Volumes/Disk/Season 1"));
        assert_eq!(opened_path("file:///a%2").as_deref(), Some("/a%2"));
        assert_eq!(opened_path("file://server/share/c.mkv"), None);
        assert_eq!(opened_path("https://example.com/v.mp4").as_deref(), Some("https://example.com/v.mp4"));
        assert!(is_player_link("frameplayer2://join/ABC123"));
        assert!(is_player_link("FramePlayer2://join/ABC123"));
        assert!(!is_player_link("frameplayer://join/ABC123"));
        assert!(!is_player_link("file:///Users/x/frameplayer2:/a.mkv"));
        assert!(!is_player_link("/Users/x/a.mkv"));
    }

    /// A portable copy is Velopack's zip as unpacked: the executable in `current`, the marker and
    /// `Update.exe` at the root. Anything less is an installation or a build, which keep their state
    /// in the profile.
    #[test]
    fn a_portable_copy_is_velopacks_layout() {
        let root = PathBuf::from("stick").join("Frame Player 2");
        let exe = |dir: &str| root.join(dir).join("FramePlayer2.exe");
        let with = |files: &'static [&'static str]| {
            let root = root.clone();
            move |p: &Path| files.iter().any(|f| p == root.join(f))
        };
        let both = with(&[".portable", "Update.exe"]);
        assert_eq!(portable_root_of(&exe("current"), &both), Some(root.as_path()));
        assert_eq!(portable_root_of(&exe("Current"), &both), Some(root.as_path()));
        // An installation: Velopack's layout without the marker.
        assert_eq!(portable_root_of(&exe("current"), with(&["Update.exe"])), None);
        // A marker without Velopack beside it: version 1's portable folder, say.
        assert_eq!(portable_root_of(&exe("current"), with(&[".portable"])), None);
        // The executable not in `current`: a build, or version 1's own executable at the root.
        assert_eq!(portable_root_of(&exe("release"), &both), None);
        assert_eq!(portable_root_of(&root.join("FramePlayer2.exe"), &both), None);
    }

    /// Version 1's test, with its sample: the two versions compare hashes in one room.
    #[test]
    fn the_release_hash_is_version_1s() {
        let path = std::env::temp_dir().join(format!("fp2-hash-{}.bin", std::process::id()));
        let bytes: Vec<u8> = (0..200 * 1024).map(|i| (i * 31 % 251) as u8).collect();
        std::fs::write(&path, &bytes).unwrap();
        let mut want = bytes.len() as u64;
        for chunk in [&bytes[..HASH_CHUNK as usize], &bytes[bytes.len() - HASH_CHUNK as usize..]] {
            for word in chunk.as_chunks::<8>().0 {
                want = want.wrapping_add(u64::from_le_bytes(*word));
            }
        }
        let got = release_hash(&path.to_string_lossy()).unwrap();
        assert_eq!(got["hash"], format!("{want:016x}"));
        assert_eq!(got["size"], bytes.len() as u64);
        std::fs::write(&path, [0u8; 16]).unwrap();
        assert!(release_hash(&path.to_string_lossy()).is_err());
        let _ = std::fs::remove_file(&path);
        assert!(release_hash("https://a.example/v").is_err());
    }
}
