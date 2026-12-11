//! Windows: Velopack, the installer and updater.
//!
//! - [`startup`] is the first thing `main` does: Velopack's install / update / uninstall hooks run in
//!   it, and the process exits there when it was started for one. Every hook writes a line to
//!   `velopack.log` in the data folder ([`commands::data_dir`]), as does Velopack's own logging (the
//!   `log` crate, its targets only;
//!   every other target goes to stderr, `logs::install_logger`).
//! - An installed copy (the payload beside the exe, [`commands::installed`]) has no console: when
//!   nobody redirected stderr, stdout and stderr go to `frameplayer.log` in the data folder;
//!   its tail is the issue report's native log ([`log_file`]).
//! - The update itself is `update.rs`: the page checks, downloads and asks for the restart through
//!   `native:mpv` (`updateCheck`, `updateDownload`, `updateState`, `updateApply`); [`close_for_update`]
//!   is the end of the apply, the window closed the ordinary way so that mpv shuts down before the
//!   files are swapped. `FPUI_UPDATE_FEED` names another feed; with `FPUI_UPDATE_DELAY` set
//!   (seconds) one headless check downloads and applies by itself, as the earlier test builds did,
//!   and `FPUI_UPDATE_APPLY=0` stops it after the download.
//! - The install and update hooks register the player's file types and the uninstall hook takes
//!   them back (shell.rs).
//! - [`set_window`]: in an installed copy the window's first title is "Frame Player 2 <version>".
//!   The interface sets its own title afterwards.

use std::io::Write;
use std::sync::atomic::{AtomicIsize, Ordering};

use velopack::sources::FileSource;
use velopack::{UpdateManager, VelopackApp};

use crate::{commands, logs, shell, update};

static HWND: AtomicIsize = AtomicIsize::new(0);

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

/// A release build has no console. When nobody redirected stderr (a start from the shortcut), an
/// installed copy sends stdout and stderr to `frameplayer.log` in its data folder; the previous
/// start's log is kept as `frameplayer.prev.log`. Hook runs (`--veloapp-*`) leave the logs alone.
fn log_to_file() {
    use std::os::windows::io::IntoRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Console::{GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE};
    if std::env::args().nth(1).is_some_and(|a| a.starts_with("--veloapp-")) {
        return;
    }
    let inherited = unsafe { GetStdHandle(STD_ERROR_HANDLE) }.is_ok_and(|h| !h.is_invalid() && !h.0.is_null());
    if inherited {
        return;
    }
    let dir = commands::data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::rename(dir.join("frameplayer.log"), dir.join("frameplayer.prev.log"));
    let Ok(file) = std::fs::File::create(dir.join("frameplayer.log")) else { return };
    let h = HANDLE(file.into_raw_handle());
    unsafe {
        let _ = SetStdHandle(STD_ERROR_HANDLE, h);
        let _ = SetStdHandle(STD_OUTPUT_HANDLE, h);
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
        .on_after_install_fast_callback(|v| {
            log(&format!("hook after-install {v}"));
            register_types();
        })
        .on_before_update_fast_callback(|v| log(&format!("hook before-update (obsolete) {v}")))
        .on_after_update_fast_callback(|v| {
            log(&format!("hook after-update {v}"));
            register_types();
        })
        .on_before_uninstall_fast_callback(|v| {
            log(&format!("hook before-uninstall {v}"));
            match shell::exe() {
                Ok(exe) => {
                    if let Err(e) = shell::unregister_for_uninstall(&exe) {
                        log(&format!("file types: {e}"));
                    }
                    shell::unregister_link_scheme(&exe);
                }
                Err(e) => log(&format!("file types: {e}")),
            }
        })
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
    update::headless(std::sync::Arc::new(|e: &str| log(e)), || None, close_for_update);
}

/// The file types (shell.rs), written by the install and update hooks for the executable they run
/// as, which is the installed one. A portable copy's update hook writes them again only when the
/// viewer had registered it, wholly (shell.rs `Ownership::All`): it never registers itself unasked,
/// and a part left by an interrupted "off" is the page's to take back, not this hook's to redo.
fn register_types() {
    if commands::portable_root().is_some() {
        match shell::exe() {
            Ok(exe) if shell::ownership(&exe) == shell::Ownership::All => {}
            Ok(_) => return log("file types: a portable copy, not registered"),
            Err(e) => return log(&format!("file types: {e}")),
        }
    }
    match shell::exe().and_then(|exe| shell::register(&exe)) {
        Ok(()) => log("file types registered"),
        Err(e) => log(&format!("file types: {e}")),
    }
}

/// The end of an apply: the window closed the ordinary way (Skathi's exit runs, mpv is destroyed,
/// the process ends), and the updater, which waits for this process, swaps the files.
pub fn close_for_update() {
    log("closing the window for the update");
    let hwnd = HWND.load(Ordering::Relaxed);
    if hwnd != 0 {
        use windows::Win32::Foundation::{HWND as H, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
        unsafe {
            let _ = PostMessageW(Some(H(hwnd as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    } else {
        std::process::exit(0);
    }
}

/// The window, once Skathi made it: kept for the update's close, and titled with the version in an
/// installed copy.
pub fn set_window(hwnd: isize) {
    HWND.store(hwnd, Ordering::Relaxed);
    if !commands::installed() {
        return;
    }
    let title = format!("Frame Player 2 {}", version());
    log(&format!("title {title:?}"));
    let wide: Vec<u16> = title.encode_utf16().chain(Some(0)).collect();
    use windows::Win32::Foundation::HWND as H;
    use windows::Win32::UI::WindowsAndMessaging::SetWindowTextW;
    unsafe {
        let _ = SetWindowTextW(H(hwnd as *mut _), windows::core::PCWSTR(wide.as_ptr()));
    }
}
