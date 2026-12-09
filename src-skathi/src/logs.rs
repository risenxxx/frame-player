//! The host's half of the issue report, and version 1's `logs.rs` as far as version 2 has it.
//!
//! - The verbose switch (Settings → Report a problem, `commands::debug_log_set`) and `remember`,
//!   which keeps a television's own name out of the report: the name is learned where discovery
//!   reads it and handed to the page's redaction as a literal (`native:cast`'s `castSecrets`),
//!   because a name is not a pattern.
//! - mpv's log: a file in the cache folder (`logs/mpv.log`, last session's kept as `mpv.prev.log`),
//!   which the page sets as `log-file` before `init`; a `log-file` in the viewer's mpv.conf wins.
//!   Which file that was is recorded by the host when mpv has started ([`mpv_log_opened`]: mpv's own
//!   `log-file`, expanded by mpv's own `expand-path`, so `~~/` is mpv's config folder as mpv has it),
//!   and the report reads that file and no other: not one named by the page, and not one mpv.conf
//!   names now, after an edit mpv has not seen.
//! - The host's own log: an installed copy writes stderr to `frameplayer.log` in the data folder
//!   (`velo.rs`); its tail is the report's native log. A run whose stderr is a terminal or a pipe
//!   has no file, and the report says so. Version 1 captures stderr into a ring with a passthrough;
//!   version 2 reads the file instead, so nothing here sits between a writer and its stderr.
//! - Libraries' `log` lines: [`install_logger`]. Velopack's go to `velopack.log` in an installed
//!   copy; everything else at warn and above (debug while the verbose switch is on) to stderr,
//!   which puts it in `frameplayer.log`.
//!
//! The redaction stays in the page, over the assembled report (`redact.ts`): nothing here filters.
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

pub fn verbose() -> bool {
    crate::commands::verbose()
}

static SECRETS: Mutex<Vec<(&'static str, String)>> = Mutex::new(Vec::new());
const SECRETS_MAX: usize = 512;

/// Remember something a report has to replace wherever it appears. The one kind here is `device`.
pub fn remember(kind: &'static str, value: &str) {
    let value = value.trim();
    // Too short to replace safely: three letters are part of every other word.
    if value.chars().count() < 3 {
        return;
    }
    let mut all = SECRETS.lock().unwrap_or_else(|p| p.into_inner());
    if all.len() < SECRETS_MAX && !all.iter().any(|(k, v)| *k == kind && v == value) {
        all.push((kind, value.to_string()));
    }
}

/// What has been remembered, as `{kind, value}` for the page's redaction.
pub fn secrets() -> Vec<serde_json::Value> {
    let all = SECRETS.lock().unwrap_or_else(|p| p.into_inner());
    all.iter().map(|(kind, value)| serde_json::json!({ "kind": kind, "value": value })).collect()
}

// ---- Libraries' `log` lines

struct HostLog {
    installed: bool,
}

/// Crates whose debug lines are kept out even with the verbose log on: the style engine's selector
/// matching writes a line for every selector it tries on every element, about 13 000 a second while
/// a window is redrawn (measured: 405 528 lines in a 30 s run). Written to stderr that took the page
/// from 8 ms frames to 44 ms, and they would fill the very log tail the report carries.
const NOT_VERBOSE: &[&str] = &["parcel_selectors", "selectors", "lightningcss", "cssparser"];

fn quiet_at_debug(target: &str) -> bool {
    NOT_VERBOSE.iter().any(|c| target == *c || target.strip_prefix(c).is_some_and(|rest| rest.starts_with("::")))
}

impl log::Log for HostLog {
    fn enabled(&self, m: &log::Metadata) -> bool {
        if self.installed && m.target().starts_with("velopack") {
            return true;
        }
        m.level() <= log::Level::Warn || (verbose() && m.level() <= log::Level::Debug && !quiet_at_debug(m.target()))
    }

    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        if self.installed && r.target().starts_with("velopack") {
            crate::velo::log(&format!("velopack {} {}", r.level(), r.args()));
        } else {
            eprintln!("{} [{}] {} {}", clock(), r.target(), r.level(), r.args());
        }
    }

    fn flush(&self) {}
}

static LOGGER: std::sync::OnceLock<HostLog> = std::sync::OnceLock::new();

/// The process's one `log` logger, installed in every copy (`velo::startup`, before anything logs).
/// The level is let through to Debug and filtered per line, because the verbose switch is live.
pub fn install_logger(installed: bool) {
    let logger = LOGGER.get_or_init(|| HostLog { installed });
    if log::set_logger(logger).is_ok() {
        log::set_max_level(log::LevelFilter::Debug);
    }
}

/// `HH:MM:SS.mmm` in UTC, as the page's console ring stamps its lines.
fn clock() -> String {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let s = t.as_secs() % 86_400;
    format!("{:02}:{:02}:{:02}.{:03}", s / 3600, s / 60 % 60, s % 60, t.subsec_millis())
}

// ---- mpv's log

fn mpv_log_dir() -> PathBuf {
    crate::commands::cache_dir().join("logs")
}

static ROTATED: std::sync::Once = std::sync::Once::new();

/// Where mpv writes its log for this session: `logs/mpv.log` in the cache folder, which is worth
/// nothing after the session. The first call of a process keeps last session's file as
/// `mpv.prev.log` (mpv truncates the file it opens); a later one (the page reloaded) leaves the
/// file mpv may still hold alone.
pub fn mpv_log_path() -> Result<String, String> {
    let dir = mpv_log_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    let path = dir.join("mpv.log");
    ROTATED.call_once(|| {
        if path.exists() {
            let _ = std::fs::rename(&path, dir.join("mpv.prev.log"));
        }
    });
    Ok(path.to_string_lossy().into_owned())
}

/// The file mpv opened as its log at its start, as mpv expanded it; `None` before a start or when
/// mpv writes no file.
static MPV_LOG: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The host, right after `mpv_initialize` succeeded: mpv's `log-file` as mpv itself expanded it
/// (`expand-path`), empty when there is none. Whatever the page or mpv.conf ask later, the report
/// reads this file: the one the running mpv was started with.
///
/// The answer can be relative: libmpv runs without a config folder (`config=no`), and then mpv
/// takes `~~/x.log` as `x.log` and opens it in the process's working folder (measured). It is made
/// absolute here, against the folder mpv opened it in, so a later change of folder reads the same file.
pub fn mpv_log_opened(expanded: Option<String>) {
    let path = expanded.filter(|p| !p.is_empty()).map(PathBuf::from).map(|p| match std::env::current_dir() {
        Ok(cwd) if p.is_relative() => cwd.join(p),
        _ => p,
    });
    *MPV_LOG.lock().unwrap_or_else(|p| p.into_inner()) = path;
}

/// The recorded file and whose it is: `player` for ours, `mpv.conf` for anything else (a `log-file`
/// of the viewer's, which wins over ours as every line of theirs does).
fn mpv_log_in_force(recorded: Option<&Path>, ours: &Path) -> Option<(PathBuf, &'static str)> {
    let path = recorded?;
    Some((path.to_path_buf(), if path == ours { "player" } else { "mpv.conf" }))
}

/// The end of a file: at most `want` bytes, starting on a whole line when it does not start at the
/// beginning. `(text, total, shown)`.
fn tail(path: &Path, want: u64) -> Option<(String, u64, u64)> {
    let mut file = std::fs::File::open(path).ok()?;
    let total = file.metadata().ok()?.len();
    let start = total.saturating_sub(want);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(want).read_to_end(&mut bytes).ok()?;
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if start > 0 {
        match text.find('\n') {
            Some(nl) => drop(text.drain(..=nl)),
            None => text.clear(),
        }
    }
    let shown = text.len() as u64;
    Some((text, total, shown))
}

/// 256 KiB is the last few minutes of a debug-level log; with the verbose log on it is a megabyte,
/// since the point of turning it on was to reproduce something and collect at once.
fn want() -> u64 {
    if verbose() {
        1 << 20
    } else {
        256 << 10
    }
}

/// `{ source, tail, total, shown }` of mpv's log, or null when there is no file to read: mpv has not
/// started, writes no log, or could not open the one it was given.
pub fn diag_mpv_tail() -> Value {
    let recorded = MPV_LOG.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let Some((path, source)) = mpv_log_in_force(recorded.as_deref(), &mpv_log_dir().join("mpv.log")) else {
        return Value::Null;
    };
    match tail(&path, want()) {
        Some((text, total, shown)) => json!({ "source": source, "tail": text, "total": total, "shown": shown }),
        None => Value::Null,
    }
}

// ---- The host's own log

const NATIVE_LOG: &str = "frameplayer.log";

/// `{ lines, dropped, capture }`: the tail of `frameplayer.log` when stderr went there, or no lines
/// and why. `dropped` is 0: the lines before the tail are in the file, not lost.
pub fn diag_native_tail() -> Value {
    let Some(path) = crate::velo::log_file() else {
        return json!({ "lines": [], "dropped": 0, "capture": "not collected: stderr is a terminal or a pipe in this run" });
    };
    let lines: Vec<String> = match tail(path, want()) {
        Some((text, _, _)) => text.lines().map(str::to_string).collect(),
        None => return json!({ "lines": [], "dropped": 0, "capture": format!("file {NATIVE_LOG} could not be read") }),
    };
    json!({ "lines": lines, "dropped": 0, "capture": format!("file {NATIVE_LOG}") })
}

/// The file "Open log folder" shows in its folder: the host's log when there is one, otherwise
/// mpv's (the player's own, which is in the cache folder).
pub fn diag_log_file() -> Option<String> {
    let path = match crate::velo::log_file() {
        Some(p) => p.to_path_buf(),
        None => mpv_log_dir().join("mpv.log"),
    };
    path.exists().then(|| path.to_string_lossy().into_owned())
}

/// How this copy was installed (and whether it is a portable one), and the FFmpeg the previews decode with (not mpv's).
pub fn diag_build() -> Value {
    let av = ffmpeg_the_third::codec::version();
    json!({
        "installed": crate::commands::installed(),
        "portable": crate::commands::portable_root().is_some(),
        "ffmpeg": format!("libavcodec {}.{}.{}", av >> 16, (av >> 8) & 0xff, av & 0xff),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_style_engine_stays_out_of_the_verbose_log() {
        assert!(quiet_at_debug("parcel_selectors::matching"));
        assert!(quiet_at_debug("parcel_selectors"));
        assert!(!quiet_at_debug("parcel_selectors_extra"));
        assert!(!quiet_at_debug("frameplayer_v2::cast"));
        assert!(!quiet_at_debug("reqwest::connect"));
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp2-logs-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_short_file_is_read_whole() {
        let p = scratch("short").join("a.log");
        std::fs::write(&p, "one\ntwo\n").unwrap();
        assert_eq!(tail(&p, 1 << 10), Some(("one\ntwo\n".to_string(), 8, 8)));
    }

    #[test]
    fn a_tail_starts_on_a_whole_line_and_stays_under_its_cap() {
        let p = scratch("long").join("a.log");
        let text: String = (0..1000).map(|i| format!("line {i:04}\n")).collect();
        std::fs::write(&p, &text).unwrap();
        let (tail_text, total, shown) = tail(&p, 105).unwrap();
        assert_eq!(total, text.len() as u64);
        assert!(shown <= 105);
        assert!(tail_text.starts_with("line "), "{tail_text:?}");
        assert!(tail_text.ends_with("line 0999\n"));
        assert_eq!(shown, tail_text.len() as u64);
        // 105 bytes is ten lines and a half: the half is dropped.
        assert_eq!(tail_text.lines().count(), 10);
    }

    #[test]
    fn a_tail_inside_one_line_is_empty_rather_than_half_a_line() {
        let p = scratch("one").join("a.log");
        std::fs::write(&p, "x".repeat(500)).unwrap();
        assert_eq!(tail(&p, 100), Some((String::new(), 500, 0)));
    }

    #[test]
    fn the_caps_follow_the_verbose_switch() {
        crate::commands::debug_log_set(false);
        assert_eq!(want(), 256 << 10);
        crate::commands::debug_log_set(true);
        assert_eq!(want(), 1 << 20);
        crate::commands::debug_log_set(false);
    }

    #[test]
    fn a_missing_file_is_no_tail() {
        assert_eq!(tail(&scratch("none").join("absent.log"), 100), None);
    }

    #[test]
    fn the_report_reads_the_file_mpv_started_with() {
        let ours = Path::new("/cache/logs/mpv.log");
        assert_eq!(mpv_log_in_force(None, ours), None);
        assert_eq!(mpv_log_in_force(Some(ours), ours), Some((ours.to_path_buf(), "player")));
        // A `log-file` of the viewer's, `~~/` already expanded by mpv.
        let theirs = Path::new("/home/anna/.config/mpv/mpv.log");
        assert_eq!(mpv_log_in_force(Some(theirs), ours), Some((theirs.to_path_buf(), "mpv.conf")));
    }

    #[test]
    fn the_recorded_file_is_what_the_tail_reads() {
        let p = scratch("opened").join("theirs.log");
        std::fs::write(&p, "[cplayer] v: hello\n").unwrap();
        mpv_log_opened(Some(p.to_string_lossy().into_owned()));
        let v = diag_mpv_tail();
        assert_eq!(v["source"], "mpv.conf");
        assert_eq!(v["tail"], "[cplayer] v: hello\n");
        // A relative answer (no config folder) is the working folder's file, recorded whole.
        mpv_log_opened(Some("rel.log".into()));
        assert_eq!(*MPV_LOG.lock().unwrap(), Some(std::env::current_dir().unwrap().join("rel.log")));
        // No log file: nothing to read, whatever mpv.conf says now.
        mpv_log_opened(Some(String::new()));
        assert_eq!(diag_mpv_tail(), Value::Null);
        mpv_log_opened(None);
        assert_eq!(diag_mpv_tail(), Value::Null);
    }
}
