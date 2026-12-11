//! `native:importv1`: what a copy of version 1 left on this computer, found and read for the import
//! (`docs/v2-beta-release.md`, "Migration"). This file is the one place version 2 touches anything
//! of `app.frameplayer`, and it only ever reads:
//!
//! - **The web view's store** (every `frameplayer.*` key of version 1's page): WebKit's SQLite file
//!   on macOS, WebView2's LevelDB on Windows. **Never opened in place.** Opening a WAL database can
//!   create `-wal`/`-shm` beside it, and a LevelDB folder replays its log into new files; so the
//!   store's folder is copied into version 2's own `import/<time>/`, the copy is opened, and the copy
//!   is deleted again (it holds a watch history). A store version 1 has open is not copied at all:
//!   the page says "quit Frame Player" and waits.
//! - **Files**: the subtitle fonts, `mpv.conf`'s active lines, the viewer's own OpenSubtitles key.
//!
//! What is done with the values is the page's (`lib/import-v1/`): which keys are taken, how they
//! merge with what version 2 already has, the privacy filter. The host hands over the
//! `frameplayer.*` entries as they are and nothing else of the store.
//!
//! Not here yet: the torrents (moved, not copied: the plan's "Torrents") and the OpenSubtitles
//! sign-in (the page says to sign in again).
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

/// Every key of version 1's page begins with this.
const KEY_PREFIX: &str = "frameplayer.";

/// One copy of version 1: where its store and its files are.
#[derive(Debug, Clone, PartialEq)]
struct Source {
    /// What the page names it by, and gives back to `import_read` / `import_files`.
    id: String,
    kind: &'static str,
    /// The folder shown for a portable copy.
    folder: PathBuf,
    /// The web view's store as version 1 left it: one or more folders, of which the one holding
    /// the page's keys is found by reading.
    stores: Vec<PathBuf>,
    /// Where `mpv.conf` is.
    config: PathBuf,
    /// Where `subtitle-fonts/` and `opensubtitles.key` may be.
    data: Vec<PathBuf>,
}

/// The installed copy, if its store is there.
#[cfg(target_os = "macos")]
fn installed() -> Option<Source> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    installed_under(&home)
}

/// `~/Library/WebKit/app.frameplayer/WebsiteData/Default/<salt>/<salt>/LocalStorage`: one folder per
/// origin, so a development build's (`http://localhost`) stands beside the installed player's.
#[cfg(target_os = "macos")]
fn installed_under(home: &Path) -> Option<Source> {
    let sites = home.join("Library/WebKit/app.frameplayer/WebsiteData/Default");
    let mut stores = Vec::new();
    for outer in fs::read_dir(&sites).ok()?.flatten() {
        let Ok(inner) = fs::read_dir(outer.path()) else { continue };
        for origin in inner.flatten() {
            let store = origin.path().join("LocalStorage");
            if store.join(SQLITE_FILE).is_file() {
                stores.push(store);
            }
        }
    }
    if stores.is_empty() {
        return None;
    }
    stores.sort();
    // The installed player's page is `tauri://localhost`, and WebKit writes the origin beside each
    // store: a development build's (`http://localhost`) is not the player's, however much it holds.
    let ours: Vec<PathBuf> = stores.iter().filter(|store| is_the_players(store)).cloned().collect();
    if !ours.is_empty() {
        stores = ours;
    }
    let support = home.join("Library/Application Support/app.frameplayer");
    Some(Source { id: "installed".into(), kind: "installed", folder: support.clone(), stores, config: support.clone(), data: vec![support] })
}

/// Whether the `origin` file beside a WebKit store names the installed player's scheme.
#[cfg(target_os = "macos")]
fn is_the_players(store: &Path) -> bool {
    let Some(origin) = store.parent().and_then(|folder| fs::read(folder.join("origin")).ok()) else { return false };
    origin.windows(5).any(|bytes| bytes == b"tauri")
}

#[cfg(windows)]
fn installed() -> Option<Source> {
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("app.frameplayer");
    let roaming = PathBuf::from(std::env::var_os("APPDATA")?).join("app.frameplayer");
    let store = local.join("EBWebView").join(LEVELDB_UNDER_PROFILE);
    // The folder alone is not version 1 (a portable copy's hidden window makes it too, issue #81):
    // whether it holds the page's keys is found by reading, and the page drops a source without any.
    store.is_dir().then(|| Source {
        id: "installed".into(),
        kind: "installed",
        folder: roaming.clone(),
        stores: vec![store],
        config: roaming.clone(),
        data: vec![roaming, local],
    })
}

/// A portable copy (Windows only): the folder with `.portable` and `.data/`, or the `.data` folder.
fn portable_at(folder: &Path) -> Option<Source> {
    let data = if folder.file_name().is_some_and(|n| n == ".data") { folder.to_path_buf() } else { folder.join(".data") };
    let root = data.parent()?.to_path_buf();
    let webview = data.join("webview");
    let stores: Vec<PathBuf> = [webview.join("EBWebView").join(LEVELDB_UNDER_PROFILE), webview.join(LEVELDB_UNDER_PROFILE)]
        .into_iter()
        .filter(|p| p.is_dir())
        .collect();
    if stores.is_empty() {
        return None;
    }
    Some(Source {
        id: format!("portable:{}", root.to_string_lossy()),
        kind: "portable",
        folder: root,
        stores,
        config: data.join("config"),
        data: vec![data.join("data")],
    })
}

/// The portable copy that last registered itself: every copy writes the magnet candidacy, and its
/// command names the executable.
#[cfg(windows)]
fn registered_portable() -> Option<Source> {
    let key = windows_registry::CURRENT_USER.open(r"Software\Classes\FramePlayer.Magnet\shell\open\command").ok()?;
    let command = key.get_string("").ok()?;
    let exe = PathBuf::from(command_executable(&command)?);
    let root = exe.parent()?;
    root.join(".portable").exists().then(|| portable_at(root)).flatten()
}

/// The executable of a shell command: its first argument, quoted or not.
#[cfg(any(windows, test))]
fn command_executable(command: &str) -> Option<&str> {
    let command = command.trim_start();
    let exe = match command.strip_prefix('"') {
        Some(rest) => rest.split('"').next()?,
        None => command.split(' ').next()?,
    };
    (!exe.is_empty()).then_some(exe)
}

fn sources() -> Vec<Source> {
    // A run with a data folder of its own (`FPUI_DATA_DIR`: a test, a measurement) does not look at
    // the viewer's version 1 unless it asks to (`FPUI_IMPORT_V1=1`); a folder shown by hand is still read.
    let asked = std::env::var("FPUI_IMPORT_V1").ok();
    if asked.as_deref() == Some("0") || (std::env::var_os("FPUI_DATA_DIR").is_some() && asked.as_deref() != Some("1")) {
        return Vec::new();
    }
    #[allow(unused_mut)]
    let mut found: Vec<Source> = installed().into_iter().collect();
    #[cfg(windows)]
    found.extend(registered_portable());
    found
}

/// The source the page named: one of those found, or a portable copy's folder it was shown.
fn source(id: &str) -> Result<Source, String> {
    if let Some(found) = sources().into_iter().find(|s| s.id == id) {
        return Ok(found);
    }
    id.strip_prefix("portable:")
        .and_then(|folder| portable_at(Path::new(folder)))
        .ok_or_else(|| "not_found".to_string())
}

// ---- Is version 1 running

/// Version 1 has this store open, or is running at all where the store cannot say.
#[cfg(target_os = "macos")]
fn in_use(_source: &Source) -> bool {
    // A test's source is a folder of its own: the player running on this machine is not its.
    if cfg!(test) {
        return false;
    }
    use objc2::rc::autoreleasepool;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    autoreleasepool(|_| unsafe {
        let id = NSString::from_str("app.frameplayer");
        let apps: *mut AnyObject = msg_send![class!(NSRunningApplication), runningApplicationsWithBundleIdentifier: &*id];
        if apps.is_null() {
            return false;
        }
        let count: usize = msg_send![apps, count];
        count > 0
    })
}

/// LevelDB keeps `LOCK` open for as long as the web view lives, so an open that shares nothing
/// fails exactly while this store is in use: by the installed player, or by a portable copy.
#[cfg(windows)]
fn in_use(source: &Source) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    /// `ERROR_SHARING_VIOLATION`, `ERROR_LOCK_VIOLATION`.
    const BUSY: [i32; 2] = [32, 33];
    source.stores.iter().any(|store| {
        match fs::OpenOptions::new().read(true).share_mode(0).open(store.join("LOCK")) {
            Ok(_) => false,
            Err(e) => e.raw_os_error().is_some_and(|code| BUSY.contains(&code)),
        }
    })
}

// ---- The store, from a copy

#[cfg(target_os = "macos")]
const SQLITE_FILE: &str = "localstorage.sqlite3";
/// Under a WebView2 user data folder.
const LEVELDB_UNDER_PROFILE: &str = "Default/Local Storage/leveldb";

/// A folder of version 2's own for one read, gone when the read is over: what is copied into it is
/// somebody's watch history.
struct Scratch(PathBuf);

impl Scratch {
    fn new(root: &Path) -> Result<Self, String> {
        static READS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        static SWEPT: std::sync::Once = std::sync::Once::new();
        // What an interrupted read left: swept by the first read of this process, when no folder
        // there can be a read's of its own. Later reads may run beside one another (a folder
        // chosen while a copy is read), each in its own folder.
        SWEPT.call_once(|| {
            let _ = fs::remove_dir_all(root);
        });
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let read = READS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = root.join(format!("{stamp}-{read}"));
        fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
        Ok(Self(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
        if let Some(root) = self.0.parent() {
            let _ = fs::remove_dir(root);
        }
    }
}

/// A start of the player: what a read that was cut short (the player ended under it) left is
/// removed, since it is a copy of version 1's history. Only folders older than any read lasts, so
/// a read that another process is in the middle of keeps its own.
pub fn sweep_leftovers() {
    const OLD: u128 = 10 * 60 * 1000;
    let root = scratch_root();
    let Ok(dir) = fs::read_dir(&root) else { return };
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    for entry in dir.flatten() {
        let name = entry.file_name();
        let stamp = name.to_str().and_then(|n| n.split('-').next()).and_then(|s| s.parse::<u128>().ok());
        // A folder not named as a read names its own is not this module's to remove.
        if stamp.is_some_and(|stamp| now.saturating_sub(stamp) > OLD) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    let _ = fs::remove_dir(&root);
}

/// The plain files of `from`, copied into `to` (a store is one flat folder).
fn copy_flat(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| format!("cannot create {}: {e}", to.display()))?;
    for entry in fs::read_dir(from).map_err(|e| format!("cannot read {}: {e}", from.display()))?.flatten() {
        if !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        // `LOCK` is empty and means nothing in a copy; on Windows it cannot be read while held.
        if entry.file_name() == "LOCK" {
            continue;
        }
        fs::copy(entry.path(), to.join(entry.file_name())).map_err(|e| format!("cannot copy {}: {e}", entry.path().display()))?;
    }
    Ok(())
}

/// The page's entries of one store folder, read from a copy of it.
fn entries_of_copy(store: &Path, scratch: &Path) -> Result<Vec<(String, String)>, String> {
    copy_flat(store, scratch)?;
    #[cfg(target_os = "macos")]
    return sqlite::entries(&scratch.join(SQLITE_FILE));
    #[cfg(windows)]
    return leveldb::entries(scratch);
}

/// Every `frameplayer.*` entry of the source. Of several stores (an installed player's and a
/// development build's, on a Mac) the one with the most of them is the player's.
fn read_entries(source: &Source, scratch_root: &Path) -> Result<Vec<(String, String)>, String> {
    if in_use(source) {
        return Err("running".into());
    }
    let scratch = Scratch::new(scratch_root)?;
    let mut best: Vec<(String, String)> = Vec::new();
    let mut failure = None;
    for (i, store) in source.stores.iter().enumerate() {
        match entries_of_copy(store, &scratch.0.join(i.to_string())) {
            Ok(found) if found.len() > best.len() => best = found,
            Ok(_) => {}
            Err(e) => failure = Some(e),
        }
    }
    // Version 1 started while its store was being copied: the copy may mix two moments.
    if in_use(source) {
        return Err("running".into());
    }
    match failure {
        Some(e) if best.is_empty() => Err(e),
        _ => Ok(best),
    }
}

/// UTF-16LE, as both web views keep a string.
fn utf16le(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
    String::from_utf16_lossy(&units)
}

/// WebKit's store: `ItemTable(key TEXT, value BLOB)`, a value in UTF-16LE. Read with the system's
/// own SQLite, so no crate joins the build.
#[cfg(target_os = "macos")]
mod sqlite {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::path::Path;

    #[link(name = "sqlite3")]
    extern "C" {
        fn sqlite3_open_v2(filename: *const c_char, db: *mut *mut c_void, flags: c_int, vfs: *const c_char) -> c_int;
        fn sqlite3_close(db: *mut c_void) -> c_int;
        fn sqlite3_prepare_v2(db: *mut c_void, sql: *const c_char, bytes: c_int, statement: *mut *mut c_void, tail: *mut *const c_char) -> c_int;
        fn sqlite3_step(statement: *mut c_void) -> c_int;
        fn sqlite3_column_text(statement: *mut c_void, column: c_int) -> *const u8;
        fn sqlite3_column_blob(statement: *mut c_void, column: c_int) -> *const c_void;
        fn sqlite3_column_bytes(statement: *mut c_void, column: c_int) -> c_int;
        fn sqlite3_finalize(statement: *mut c_void) -> c_int;
        fn sqlite3_errmsg(db: *mut c_void) -> *const c_char;
        #[cfg(test)]
        fn sqlite3_exec(db: *mut c_void, sql: *const c_char, callback: *const c_void, arg: *mut c_void, error: *mut *mut c_char) -> c_int;
    }

    const OK: c_int = 0;
    const ROW: c_int = 100;
    const DONE: c_int = 101;
    /// Read and write: the copy's `-wal` is replayed into it, which a read-only open may not do.
    const OPEN_READWRITE: c_int = 0x2;
    #[cfg(test)]
    const OPEN_CREATE: c_int = 0x4;

    struct Db(*mut c_void);

    impl Db {
        fn open(path: &Path, flags: c_int) -> Result<Self, String> {
            let name = CString::new(path.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
            let mut db = std::ptr::null_mut();
            // SAFETY: `name` outlives the call; a handle is returned even on failure and is closed by `Drop`.
            let code = unsafe { sqlite3_open_v2(name.as_ptr(), &mut db, flags, std::ptr::null()) };
            let opened = Self(db);
            if code == OK { Ok(opened) } else { Err(opened.error()) }
        }

        fn error(&self) -> String {
            if self.0.is_null() {
                return "sqlite: out of memory".into();
            }
            // SAFETY: the handle is open; the message is copied before any other call on it.
            unsafe { CStr::from_ptr(sqlite3_errmsg(self.0)) }.to_string_lossy().into_owned()
        }

        #[cfg(test)]
        pub fn exec(&self, sql: &str) -> Result<(), String> {
            let sql = CString::new(sql).map_err(|e| e.to_string())?;
            // SAFETY: no callback, no error pointer.
            let code = unsafe { sqlite3_exec(self.0, sql.as_ptr(), std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut()) };
            if code == OK { Ok(()) } else { Err(self.error()) }
        }
    }

    impl Drop for Db {
        fn drop(&mut self) {
            // SAFETY: closing a null handle is a no-op; every statement is finalized before this.
            unsafe { sqlite3_close(self.0) };
        }
    }

    pub fn entries(file: &Path) -> Result<Vec<(String, String)>, String> {
        let db = Db::open(file, OPEN_READWRITE)?;
        let sql = c"SELECT key, value FROM ItemTable";
        let mut statement = std::ptr::null_mut();
        // SAFETY: `sql` is NUL-terminated (-1); the statement is finalized below on every path.
        if unsafe { sqlite3_prepare_v2(db.0, sql.as_ptr(), -1, &mut statement, std::ptr::null_mut()) } != OK {
            return Err(db.error());
        }
        let mut found = Vec::new();
        let result = loop {
            // SAFETY: `statement` is a prepared statement of `db`.
            match unsafe { sqlite3_step(statement) } {
                ROW => {
                    // SAFETY: a column's pointer is valid until the next step, for the length asked
                    // right after it; both are copied here.
                    let (key, value) = unsafe {
                        let key = sqlite3_column_text(statement, 0);
                        let key_len = sqlite3_column_bytes(statement, 0);
                        let value = sqlite3_column_blob(statement, 1).cast::<u8>();
                        let value_len = sqlite3_column_bytes(statement, 1);
                        (bytes(key, key_len), bytes(value, value_len))
                    };
                    let key = String::from_utf8_lossy(&key).into_owned();
                    if key.starts_with(super::KEY_PREFIX) {
                        found.push((key, super::utf16le(&value)));
                    }
                }
                DONE => break Ok(found),
                _ => break Err(db.error()),
            }
        };
        // SAFETY: finalized once.
        unsafe { sqlite3_finalize(statement) };
        result
    }

    /// SAFETY: `at` is null or valid for `len` bytes.
    unsafe fn bytes(at: *const u8, len: c_int) -> Vec<u8> {
        if at.is_null() || len <= 0 {
            return Vec::new();
        }
        std::slice::from_raw_parts(at, len as usize).to_vec()
    }

    /// A store as WebKit writes one, for the tests.
    #[cfg(test)]
    pub fn write_store(file: &Path, rows: &[(&str, &str)]) {
        let db = Db::open(file, OPEN_READWRITE | OPEN_CREATE).unwrap();
        db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL)").unwrap();
        for (key, value) in rows {
            let hex: String = value.encode_utf16().flat_map(u16::to_le_bytes).map(|b| format!("{b:02X}")).collect();
            db.exec(&format!("INSERT INTO ItemTable VALUES ('{}', X'{hex}')", key.replace('\'', "''"))).unwrap();
        }
    }
}

/// Chromium's Local Storage: one LevelDB for every origin, a row `_<origin>\0<key>` → value, both
/// strings led by a byte that says how they are kept (0: UTF-16LE, 1: Latin-1).
#[cfg(any(windows, test))]
mod leveldb {
    use std::collections::BTreeMap;
    use std::path::Path;

    use rusty_leveldb::{LdbIterator, Options, DB};

    fn text(bytes: &[u8]) -> Option<String> {
        match bytes.split_first()? {
            (0, rest) => Some(super::utf16le(rest)),
            (1, rest) => Some(rest.iter().map(|b| char::from(*b)).collect()),
            _ => None,
        }
    }

    /// A row of the page's: its origin, its key and its value. Chromium's own rows (`META:`,
    /// `VERSION`) and other pages' keys are nothing.
    pub fn row(key: &[u8], value: &[u8]) -> Option<(String, String, String)> {
        let rest = key.strip_prefix(b"_")?;
        let split = rest.iter().position(|b| *b == 0)?;
        let name = text(&rest[split + 1..])?;
        if !name.starts_with(super::KEY_PREFIX) {
            return None;
        }
        Some((String::from_utf8_lossy(&rest[..split]).into_owned(), name, text(value)?))
    }

    /// `folder` is a copy: opening it replays the log and may write.
    pub fn entries(folder: &Path) -> Result<Vec<(String, String)>, String> {
        let options = Options { create_if_missing: false, ..Options::default() };
        let mut db = DB::open(folder, options).map_err(|e| format!("leveldb: {e}"))?;
        let mut rows = db.new_iter().map_err(|e| format!("leveldb: {e}"))?;
        // One origin is the player's; a development build's page would be another.
        let mut by_origin: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
        while let Some((key, value)) = rows.next() {
            if let Some((origin, name, value)) = row(&key, &value) {
                by_origin.entry(origin).or_default().push((name, value));
            }
        }
        // The installed player's page is `tauri.localhost`; without one, the origin holding most.
        if let Some(origin) = by_origin.keys().find(|origin| origin.contains("tauri.localhost")).cloned() {
            return Ok(by_origin.remove(&origin).unwrap_or_default());
        }
        Ok(by_origin.into_values().max_by_key(Vec::len).unwrap_or_default())
    }
}

// ---- The files

const FONT_EXTENSIONS: [&str; 4] = ["otc", "otf", "ttc", "ttf"];
/// Options that are about version 1's window or its folders, never the viewer's taste: `wid` and
/// the output it was embedded with, a log file inside version 1's folders, another file pulled in.
const MPV_CONF_SKIPPED: [&str; 7] = ["wid", "vo", "gpu-api", "gpu-context", "log-file", "include", "input-conf"];
/// Options that make mpv run something, take commands from outside or write a file of its
/// choosing: a script, commands given at the start (`run` is one), a program for links, a control
/// socket, an output file — a filter chain too, whose filters can be told to write one
/// (`vf=lavfi=[…metadata=…:file=…]`), and an output driver that is a file. A copy of version 1 the viewer pointed at is somebody's folder, and
/// bringing its settings over must not be a way to run its code here. Checked without the list
/// suffix (`scripts-append`).
const MPV_CONF_RUNS: [&str; 27] = [
    "script",
    "scripts",
    "load-scripts",
    "script-opts",
    "input-commands",
    "input-ipc-server",
    "input-ipc-client",
    "ytdl",
    "ytdl-raw-options",
    "config-dir",
    "config",
    "o",
    "stream-record",
    "stream-dump",
    "record-file",
    "dump-stats",
    "vf",
    "af",
    "lavfi-complex",
    "ao",
    "ao-pcm-file",
    "vo-image-outdir",
    // A record of what is played that is not this player's history and does not ask its switch,
    // and a configuration read from beside whatever film is opened.
    "save-watch-history",
    "watch-history-path",
    "watch-later-dir",
    "watch-later-directory",
    "use-filedir-conf",
];
const LIST_SUFFIXES: [&str; 7] = ["-append", "-add", "-pre", "-set", "-clr", "-remove", "-toggle"];

/// An option's name without a list action's suffix.
fn conf_base(key: &str) -> &str {
    LIST_SUFFIXES.iter().find_map(|suffix| key.strip_suffix(suffix)).unwrap_or(key)
}

fn conf_key_taken(key: &str) -> bool {
    // An option's name and nothing else: `--stream-dump` is not one mpv takes from this file, it
    // would not be found in the lists below, and one refused option costs the viewer every other.
    let named = key.starts_with(|c: char| c.is_ascii_alphanumeric()) && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    let base = conf_base(key);
    // A list action (`sub-file-paths-append`) is not an option mpv takes at its start, where this
    // player hands it the file's lines: refused there ("option not found", measured), it costs the
    // viewer every other option too.
    named && base == key && !MPV_CONF_SKIPPED.contains(&base) && !MPV_CONF_RUNS.contains(&base)
}

fn fonts_of(source: &Source) -> Vec<PathBuf> {
    let mut fonts = Vec::new();
    for data in &source.data {
        let Ok(dir) = fs::read_dir(data.join("subtitle-fonts")) else { continue };
        for entry in dir.flatten() {
            let path = entry.path();
            let known = path.extension().and_then(|e| e.to_str()).is_some_and(|e| FONT_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()));
            // Of a size the fonts' folder takes: an empty file is no font, and is not offered as one.
            let fits = fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= crate::subtitle_fonts::MAX_FONT_BYTES);
            if known && fits {
                fonts.push(path);
            }
        }
    }
    fonts.sort();
    fonts
}

/// More options than anybody's mpv.conf has: past this a file is not read further, since each
/// option brought over is a rewrite of this player's file.
const MPV_CONF_LINES: usize = 512;

/// The active lines of an mpv.conf, as `commands::user_mpv_conf` reads them.
fn conf_options(text: &str) -> Vec<(String, String)> {
    let mut options: Vec<(String, String)> = Vec::new();
    for line in text.lines().take(MPV_CONF_LINES) {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim(), value.trim());
        if key.is_empty() {
            continue;
        }
        // The last line with a key is the one mpv keeps.
        options.retain(|(k, _)| k != key);
        options.push((key.to_string(), value.to_string()));
    }
    options
}

/// What of version 1's mpv.conf comes over: its active options, less those about version 1 itself
/// and those version 2's file already sets (the viewer's choice here stands).
fn conf_to_take(theirs: &str, ours: &[String]) -> Vec<(String, String)> {
    conf_options(theirs)
        .into_iter()
        // By the option, not the line's spelling: `af-clr` would undo an `af-add` set here.
        .filter(|(key, _)| conf_key_taken(key) && !ours.iter().any(|k| conf_base(k) == conf_base(key)))
        .collect()
}

/// The keys version 2's mpv.conf sets.
fn our_conf_keys() -> Vec<String> {
    let conf = crate::commands::user_mpv_conf().unwrap_or(Value::Null);
    conf["options"].as_array().into_iter().flatten().filter_map(|pair| pair[0].as_str().map(str::to_string)).collect()
}

/// More bytes than anybody's mpv.conf has: the rest of a longer file is not read.
const MPV_CONF_BYTES: u64 = 256 * 1024;

fn read_conf(source: &Source) -> std::io::Result<String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    // One byte more than is taken, to tell a file of exactly that size from a longer one.
    fs::File::open(source.config.join("mpv.conf"))?.take(MPV_CONF_BYTES + 1).read_to_end(&mut bytes)?;
    cut_to_limit(&mut bytes);
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// A file longer than the limit is taken up to its last whole line within it: the line the limit
/// fell in is not an option, whatever it looks like.
fn cut_to_limit(bytes: &mut Vec<u8>) {
    let limit = MPV_CONF_BYTES as usize;
    if bytes.len() > limit {
        bytes.truncate(limit);
        bytes.truncate(bytes.iter().rposition(|&b| b == b'\n').map_or(0, |end| end + 1));
    }
}

fn their_conf(source: &Source) -> String {
    read_conf(source).unwrap_or_default()
}

/// The same for the copy itself, where a file that is there and cannot be read is a failure and
/// not an empty file.
fn their_conf_now(source: &Source) -> Result<String, String> {
    match read_conf(source) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn their_api_key(source: &Source) -> Option<String> {
    source.data.iter().find_map(|data| {
        let key = fs::read_to_string(data.join("opensubtitles.key")).ok()?;
        let key = key.trim();
        (!key.is_empty()).then(|| key.to_string())
    })
}

fn our_api_key_file() -> PathBuf {
    crate::commands::data_dir().join("opensubtitles.key")
}

/// Whether this player has a key of the viewer's: a file with something in it (an empty one is
/// passed over by the search too). A file that cannot be read is taken for one, and left alone.
fn our_api_key_set() -> bool {
    match fs::read_to_string(our_api_key_file()) {
        Ok(key) => !key.trim().is_empty(),
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}

/// What the files hold, for the screen's counts.
fn files_summary(source: &Source) -> Value {
    // Not the ones already here: the copy would pass them over, and an import of nothing would be offered.
    let fonts: Vec<PathBuf> = fonts_of(source)
        .into_iter()
        .filter(|font| !font.file_name().and_then(|name| name.to_str()).is_some_and(crate::subtitle_fonts::has_font))
        .collect();
    let font_bytes: u64 = fonts.iter().filter_map(|f| fs::metadata(f).ok()).map(|m| m.len()).sum();
    json!({
        "fonts": fonts.len(),
        "fontBytes": font_bytes,
        "options": conf_to_take(&their_conf(source), &our_conf_keys()).len(),
        "apiKey": their_api_key(source).is_some() && !our_api_key_set(),
    })
}

fn copy_files(source: &Source, fonts: bool, options: bool, api_key: bool) -> Value {
    // What could not be written here, as against what was passed over on purpose: the page does
    // not go on with those, and asking again writes only what is still missing.
    let mut failed = 0;
    let mut copied_fonts = 0;
    if fonts {
        for font in fonts_of(source) {
            match crate::subtitle_fonts::subtitle_font_add(&font.to_string_lossy()) {
                Ok(_) => copied_fonts += 1,
                Err(e) => {
                    // A font already here, or a file that is not one, is not a failure of the import.
                    failed += usize::from(!crate::subtitle_fonts::refused_the_file(&e));
                    eprintln!("[import] font {:?} not copied: {e}", font.file_name().unwrap_or_default());
                }
            }
        }
    }
    let mut copied_options = 0;
    if options {
        let theirs = their_conf_now(source).unwrap_or_else(|e| {
            failed += 1;
            eprintln!("[import] mpv.conf not read: {e}");
            String::new()
        });
        for (key, value) in conf_to_take(&theirs, &our_conf_keys()) {
            match crate::commands::mpv_conf_set(&key, Some(&value)) {
                Ok(()) => copied_options += 1,
                Err(e) => {
                    failed += 1;
                    eprintln!("[import] mpv.conf option {key} not copied: {e}");
                }
            }
        }
    }
    let mut copied_key = false;
    if api_key && !our_api_key_set() {
        // Asked for because it was there when the copy was looked at.
        let theirs = their_api_key(source);
        failed += usize::from(theirs.is_none());
        if let Some(key) = theirs {
            // Whole or not at all: a part of a key left behind would be taken for the key, and
            // would stop the next try from writing it.
            let file = our_api_key_file();
            let part = file.with_extension("key.part");
            copied_key = fs::write(&part, key).and_then(|()| fs::rename(&part, &file)).is_ok();
            if !copied_key {
                let _ = fs::remove_file(&part);
            }
            failed += usize::from(!copied_key);
        }
    }
    json!({ "fonts": copied_fonts, "options": copied_options, "apiKey": copied_key, "failed": failed })
}

fn describe(source: &Source) -> Value {
    json!({ "id": source.id, "kind": source.kind, "folder": source.folder.to_string_lossy(), "running": in_use(source) })
}

fn scratch_root() -> PathBuf {
    crate::commands::data_dir().join("import")
}

#[derive(Default)]
pub struct ImportModule;

#[skathi::module]
impl ImportModule {
    /// The copies of version 1 found here: `[{id, kind, folder, running}]`. A store is not read
    /// for this, so a source may still turn out to hold nothing (`import_read`).
    #[task]
    pub fn import_find(&self) -> Value {
        Value::Array(sources().iter().map(describe).collect())
    }

    /// A portable copy at a folder the viewer chose (its own folder or its `.data`), or null.
    #[task]
    pub fn import_at(&self, folder: String) -> Value {
        portable_at(Path::new(&folder)).as_ref().map_or(Value::Null, describe)
    }

    /// The page's stored entries and what the files hold: `{entries: [[key, value]], files: {fonts,
    /// fontBytes, options, apiKey}}`. Refused with `running` while version 1 has the store open.
    #[task]
    pub fn import_read(&self, id: String) -> Result<Value, String> {
        let source = source(&id)?;
        let entries = read_entries(&source, &scratch_root())?;
        Ok(json!({ "entries": entries, "files": files_summary(&source) }))
    }

    /// Copies what was asked for: the subtitle fonts, mpv.conf's options, the OpenSubtitles key.
    /// Answers how many of each: `{fonts, options, apiKey}`.
    #[task]
    pub fn import_files(&self, id: String, fonts: bool, options: bool, api_key: bool) -> Result<Value, String> {
        let source = source(&id)?;
        // It may have started since the store was read.
        if in_use(&source) {
            return Err("running".into());
        }
        Ok(copy_files(&source, fonts, options, api_key))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-import-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_string_is_utf16_little_endian() {
        assert_eq!(utf16le(&[0x65, 0x00, 0x6e, 0x00]), "en");
        assert_eq!(utf16le(&[0x3f, 0x04, 0x40, 0x04]), "пр");
        // A stray last byte is not a character.
        assert_eq!(utf16le(&[0x65, 0x00, 0x6e]), "e");
    }

    #[test]
    fn a_chromium_row_is_the_pages_only_under_its_prefix() {
        let key = |origin: &str, name: &str| [b"_".as_slice(), origin.as_bytes(), &[0, 1], name.as_bytes()].concat();
        assert_eq!(
            leveldb::row(&key("http://tauri.localhost", "frameplayer.volume"), &[1, b'7', b'0']),
            Some(("http://tauri.localhost".into(), "frameplayer.volume".into(), "70".into()))
        );
        // A value kept as UTF-16.
        assert_eq!(
            leveldb::row(&key("http://tauri.localhost", "frameplayer.syncName"), &[0, 0x1c, 0x04, 0x38, 0x04]).map(|r| r.2),
            Some("Ми".into())
        );
        assert_eq!(leveldb::row(&key("http://tauri.localhost", "other.key"), &[1, b'1']), None);
        assert_eq!(leveldb::row(b"META:http://tauri.localhost", &[8, 1]), None);
        assert_eq!(leveldb::row(b"VERSION", b"1"), None);
        // An encoding byte nobody writes.
        assert_eq!(leveldb::row(&key("http://tauri.localhost", "frameplayer.volume"), &[7, b'1']), None);
    }

    /// A store Chromium itself wrote (`import-fixture/`: a page on loopback set three keys, see its
    /// README), read the way a WebView2 store is.
    #[test]
    fn a_store_chromium_wrote_is_read() {
        let copy = temp("leveldb");
        copy_flat(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src/import-fixture/leveldb"), &copy).unwrap();
        let mut entries = leveldb::entries(&copy).unwrap();
        entries.sort();
        assert_eq!(
            entries,
            vec![
                ("frameplayer.history".to_string(), r#"{"enabled":true,"excluded":["/Фильмы/личное"]}"#.to_string()),
                ("frameplayer.syncName".to_string(), "Зритель".to_string()),
                ("frameplayer.volume".to_string(), "70".to_string()),
            ]
        );
        let _ = fs::remove_dir_all(copy);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_webkit_store_is_read_from_a_copy_and_the_copy_goes() {
        let home = temp("webkit");
        let store = home.join("Library/WebKit/app.frameplayer/WebsiteData/Default/salt1/salt1/LocalStorage");
        fs::create_dir_all(&store).unwrap();
        sqlite::write_store(&store.join(SQLITE_FILE), &[("frameplayer.locale", "ru"), ("frameplayer.syncName", "Зритель"), ("elsewhere", "x")]);
        // A development build's origin, with less in it.
        let dev = home.join("Library/WebKit/app.frameplayer/WebsiteData/Default/salt2/salt2/LocalStorage");
        fs::create_dir_all(&dev).unwrap();
        sqlite::write_store(&dev.join(SQLITE_FILE), &[("frameplayer.locale", "en")]);

        let source = installed_under(&home).unwrap();
        assert_eq!(source.stores.len(), 2);
        let before: Vec<_> = fs::read_dir(&store).unwrap().flatten().map(|e| e.file_name()).collect();
        let scratch = home.join("scratch");
        let mut entries = Vec::new();
        for (i, s) in source.stores.iter().enumerate() {
            let found = entries_of_copy(s, &Scratch::new(&scratch).unwrap().0.join(i.to_string())).unwrap();
            if found.len() > entries.len() {
                entries = found;
            }
        }
        entries.sort();
        assert_eq!(entries, vec![("frameplayer.locale".to_string(), "ru".to_string()), ("frameplayer.syncName".to_string(), "Зритель".to_string())]);
        // Nothing appeared beside version 1's file, and nothing of the copy is left.
        let after: Vec<_> = fs::read_dir(&store).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(before, after);
        assert!(!scratch.exists());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_portable_copy_is_its_folder_or_its_data_folder() {
        let root = temp("portable");
        let store = root.join(".data/webview/EBWebView").join(LEVELDB_UNDER_PROFILE);
        fs::create_dir_all(&store).unwrap();
        let by_root = portable_at(&root).unwrap();
        assert_eq!(by_root.stores, vec![store]);
        assert_eq!(by_root.config, root.join(".data/config"));
        assert_eq!(portable_at(&root.join(".data")), Some(by_root));
        assert_eq!(portable_at(&root.join("elsewhere")), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_commands_executable_is_its_first_argument() {
        assert_eq!(command_executable(r#""D:\Frame Player\frameplayer.exe" "%1""#), Some(r"D:\Frame Player\frameplayer.exe"));
        assert_eq!(command_executable(r"D:\fp\frameplayer.exe %1"), Some(r"D:\fp\frameplayer.exe"));
        assert_eq!(command_executable(""), None);
    }

    #[test]
    fn mpv_conf_brings_the_viewers_options_and_not_version_ones_own() {
        let theirs = "# a comment\nalang=ru,en\nsub-pos=95\nwid=123\nlog-file=/somewhere/mpv.log\nvo=gpu\n#hwdec=no\nsub-pos = 90\n";
        assert_eq!(
            conf_to_take(theirs, &["alang".to_string()]),
            vec![("sub-pos".to_string(), "90".to_string())]
        );
        assert_eq!(conf_to_take("", &[]), vec![]);
    }

    #[test]
    fn mpv_conf_brings_no_list_action_and_leaves_an_option_set_here_alone() {
        // Set here with a list action: version 1's plain line does not replace it.
        let ours = ["sub-file-paths-add".to_string()];
        assert_eq!(conf_to_take("sub-file-paths=subs\naudio-file-paths=sound\n", &ours), vec![("audio-file-paths".to_string(), "sound".to_string())]);
        // A list action of version 1's is not a line mpv takes at its start.
        assert_eq!(conf_to_take("sub-file-paths-append=subs\naudio-file-paths-add=sound\nvolume-max=150\n", &[]), vec![("volume-max".to_string(), "150".to_string())]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_installed_players_origin_wins_over_a_development_one_holding_more() {
        let home = temp("origins");
        let sites = home.join("Library/WebKit/app.frameplayer/WebsiteData/Default");
        let dev = sites.join("salt1/salt1");
        fs::create_dir_all(dev.join("LocalStorage")).unwrap();
        fs::write(dev.join("origin"), b"\x04http\x09localhost").unwrap();
        sqlite::write_store(&dev.join("LocalStorage").join(SQLITE_FILE), &[("frameplayer.locale", "en"), ("frameplayer.volume", "10"), ("frameplayer.loop", "all")]);
        let player = sites.join("salt2/salt2");
        fs::create_dir_all(player.join("LocalStorage")).unwrap();
        fs::write(player.join("origin"), b"\x05tauri\x09localhost").unwrap();
        sqlite::write_store(&player.join("LocalStorage").join(SQLITE_FILE), &[("frameplayer.locale", "ru")]);

        let source = installed_under(&home).unwrap();
        let entries = read_entries(&source, &home.join("scratch")).unwrap();
        assert_eq!(entries, vec![("frameplayer.locale".to_string(), "ru".to_string())]);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn mpv_conf_past_the_size_limit_ends_at_a_whole_line() {
        let limit = MPV_CONF_BYTES as usize;
        // Exactly the limit, no newline at the end: whole.
        let mut exact = vec![b'#'; limit - 10];
        exact.extend_from_slice(b"\nsub-pos=9");
        let whole = exact.clone();
        cut_to_limit(&mut exact);
        assert_eq!(exact, whole);
        // One byte longer: the line the limit fell in goes.
        let mut longer = whole.clone();
        longer.push(b'0');
        cut_to_limit(&mut longer);
        assert_eq!(longer.len(), limit - 9);
        assert!(longer.ends_with(b"\n"));
    }

    #[test]
    fn mpv_conf_brings_nothing_that_runs_or_listens() {
        let theirs = "script=/elsewhere/run.lua
scripts-append=/elsewhere/more.lua
script-opts=ytdl_hook-ytdl_path=/elsewhere/tool
input-ipc-server=/tmp/socket
ytdl-raw-options=exec=x
input-commands=run /elsewhere/tool
o=/elsewhere/out.mkv
stream-dump=/elsewhere/dump.bin
--stream-dump=/elsewhere/dump.bin
vf=lavfi=[signalstats,metadata=mode=print:file=/elsewhere/out.txt]
vf-add=lavfi=[metadata=mode=print:file=/elsewhere/out.txt]
af=lavfi=[ametadata=mode=print:file=/elsewhere/out.txt]
lavfi-complex=[vid1]metadata=mode=print:file=/elsewhere/out.txt[vo]
ao=pcm
ao-pcm-file=/elsewhere/out.wav
save-watch-history=yes
watch-history-path=/elsewhere/history.jsonl
watch-later-dir=/elsewhere/later
use-filedir-conf=yes
config=yes
volume-max=150
";
        assert_eq!(conf_to_take(theirs, &[]), vec![("volume-max".to_string(), "150".to_string())]);
    }
}
