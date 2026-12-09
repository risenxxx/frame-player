//! macOS: Velopack, the installer and updater. The Windows side is `windows/velo.rs`; this
//! one does the same where macOS allows it.
//!
//! - [`startup`] is the first thing `main` does. On macOS the crate calls only `on_first_run` and
//!   `on_restarted` (its install / update / uninstall hooks are `cfg(windows)`); both write a line to
//!   `velopack.log` in the data folder ([`commands::data_dir`]), as does Velopack's own logging
//!   (the `log` crate, its targets only;
//!   every other target goes to stderr, `logs::install_logger`).
//! - An installed copy (an app bundle with the payload in `Contents/Resources`,
//!   [`commands::installed`]) started from Finder, the Dock or Spotlight has its stderr on
//!   `/dev/null`; then stdout and stderr go to `frameplayer.log` in the data folder;
//!   its tail is the issue report's native log ([`log_file`]).
//! - The update itself is `update.rs`: the page checks, downloads and asks for the restart through
//!   `native:mpv` (`updateCheck`, `updateDownload`, `updateState`, `updateApply`); [`close_for_update`]
//!   is the end of the apply. `FPUI_UPDATE_FEED` names another feed; with `FPUI_UPDATE_DELAY` set
//!   (seconds) one headless check downloads and applies by itself, as the earlier test builds did,
//!   and `FPUI_UPDATE_APPLY=0` stops it after the download.
//! - A copy run from the disk image or translocated by Gatekeeper cannot replace itself
//!   ([`not_updatable`]); it is told so rather than offered an update it cannot apply.

use std::io::Write;
use std::time::Duration;

use objc2::msg_send;
use objc2::runtime::AnyObject;
use velopack::sources::FileSource;
use velopack::{UpdateManager, VelopackApp};

use crate::{commands, logs, sys, update};

/// One line in `velopack.log`: seconds since the epoch, the process, the event.
pub fn log(event: &str) {
    let dir = commands::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("velopack.log")) {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        let _ = writeln!(f, "{}.{:03} pid {} {event}", t.as_secs(), t.subsec_millis(), std::process::id());
    }
}

static LOG_FILE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// `frameplayer.log` when this process sent its stderr there; `None` when stderr was left where it
/// was (a terminal, a pipe, a file a test run chose), which the issue report then says.
pub fn log_file() -> Option<&'static std::path::Path> {
    LOG_FILE.get().map(|p| p.as_path())
}

fn version() -> String {
    UpdateManager::new(FileSource::new("."), None, None)
        .map(|m| m.get_current_version_as_string())
        .unwrap_or_else(|e| format!("(not installed: {e})"))
}

/// A bundle started by launchd has stdout and stderr on `/dev/null`. Then an installed copy sends
/// both to `frameplayer.log` in its data folder; the previous start's log is kept as
/// `frameplayer.prev.log`. A terminal, a pipe or a file (a test run) is left alone.
fn log_to_file() {
    use std::os::fd::IntoRawFd;
    let null = unsafe {
        let mut st: libc::stat = std::mem::zeroed();
        let mut dn: libc::stat = std::mem::zeroed();
        libc::fstat(2, &mut st) == 0
            && libc::stat(c"/dev/null".as_ptr(), &mut dn) == 0
            && st.st_dev == dn.st_dev
            && st.st_ino == dn.st_ino
    };
    if !null {
        return;
    }
    let dir = commands::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::rename(dir.join("frameplayer.log"), dir.join("frameplayer.prev.log"));
    let Ok(file) = std::fs::File::create(dir.join("frameplayer.log")) else { return };
    let fd = file.into_raw_fd();
    unsafe {
        libc::dup2(fd, 1);
        libc::dup2(fd, 2);
        libc::close(fd);
    }
    let _ = LOG_FILE.set(dir.join("frameplayer.log"));
}

pub fn startup() {
    let installed = commands::installed();
    if installed {
        log_to_file();
    }
    logs::install_logger(installed);
    VelopackApp::build()
        .on_first_run(|v| log(&format!("first run {v}")))
        .on_restarted(|v| {
            log(&format!("restarted after update {v}"));
            update::note_restarted(&v.to_string());
        })
        .run();
    if !installed {
        return;
    }
    let exe = std::env::current_exe().unwrap_or_default();
    log(&format!("start version {} exe {}", version(), exe.display()));
    update::headless(std::sync::Arc::new(|e: &str| log(e)), not_updatable, close_for_update);
}

/// The end of an apply: the windows closed the ordinary way, as the interface's own close button
/// does, so Skathi's exit runs and mpv is destroyed; the process ends and the updater, which waits for
/// it, swaps the bundle.
pub fn close_for_update() {
    log("closing the windows for the update");
    let closed = sys::on_main(Duration::from_secs(5), || unsafe {
        let app: *mut AnyObject = msg_send![objc2::class!(NSApplication), sharedApplication];
        let windows: *mut AnyObject = msg_send![app, windows];
        let n: usize = msg_send![windows, count];
        for i in 0..n {
            let w: *mut AnyObject = msg_send![windows, objectAtIndex: i];
            let _: () = msg_send![w, close];
        }
        n
    });
    // Not checked: whether closing the last window always ends the app. The updater waits for this
    // process, so it ends anyway after a grace period.
    std::thread::spawn(move || {
        std::thread::sleep(if closed.is_some() { Duration::from_secs(10) } else { Duration::ZERO });
        log("still running after the close; exiting");
        std::process::exit(0)
    });
}

/// Why this bundle cannot be updated in place, if it cannot: translocated, or the bundle or the folder
/// holding it not writable by this user.
pub fn not_updatable() -> Option<String> {
    let contents = commands::bundle_contents()?;
    let bundle = contents.parent()?;
    let path = bundle.to_string_lossy();
    if path.contains("/AppTranslocation/") {
        return Some(format!("translocated by Gatekeeper ({path})"));
    }
    let writable = |p: &std::path::Path| {
        let c = std::ffi::CString::new(p.as_os_str().as_encoded_bytes()).unwrap_or_default();
        unsafe { libc::access(c.as_ptr(), libc::W_OK) == 0 }
    };
    for p in [bundle, bundle.parent().unwrap_or(bundle)] {
        if !writable(p) {
            return Some(format!("{} is not writable", p.display()));
        }
    }
    None
}
