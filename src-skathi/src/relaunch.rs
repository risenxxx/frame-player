//! The player started again once this process has ended: the restart an import from version 1 ends
//! with (`import_v1.rs`, `lib/import-v1/pending.ts`).
//!
//! Skathi's `app.restart` is not an embedder's ("this app runs inside another program, which owns
//! the process"), so the host does it. The new process is this executable, started at once with
//! `FP_AFTER_EXIT=<pid>` and no arguments: it waits in `main`, before anything of Velopack's or
//! Skathi's runs (a single instance would hand the start to the process that is still closing),
//! until that process is gone, and then starts as any other. This process closes the ordinary way
//! meanwhile, so the page's stores are written and mpv is destroyed first.
//!
//! The environment is inherited, so a development run restarts with its own data folder and switches.
use std::process::{Command, Stdio};
use std::time::Duration;

/// The process to wait for, in the environment of the one started by `start_after_exit`.
const AFTER_EXIT: &str = "FP_AFTER_EXIT";
/// On macOS a quit that stalls ends by itself after 10 s (`velo::close_for_update`); on Windows it
/// has no such end. Past this the start goes on: with the old process still there, a single
/// instance hands this start to it and the player stays closed, which leaves the import for
/// whichever start comes next.
const WAIT: Duration = Duration::from_secs(15);

/// Start this executable again, to run once this process has ended. The caller then quits.
pub fn start_after_exit() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("restart: {e}"))?;
    let mut command = Command::new(exe);
    command.env(AFTER_EXIT, std::process::id().to_string()).stdin(Stdio::null());
    // A group of its own: a signal sent to this process's group as it ends is not the new one's.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    // This process's output is its own log file (a start from the Finder): the new one opens its
    // own rather than inherit the handle, which it would take for a redirection and not report.
    #[cfg(target_os = "macos")]
    if crate::velo::log_file().is_some() {
        command.stdout(Stdio::null()).stderr(Stdio::null());
    }
    command.spawn().map(drop).map_err(|e| format!("restart: {e}"))
}

/// First in `main`: a process started by `start_after_exit` waits here for the one that started it.
pub fn wait_if_asked() {
    let Some(pid) = std::env::var(AFTER_EXIT).ok().and_then(|v| v.parse::<u32>().ok()) else { return };
    // Not for anything this process starts.
    std::env::remove_var(AFTER_EXIT);
    wait_for_exit(pid);
}

/// That process is this one's parent: when it is gone, this one has another.
#[cfg(unix)]
fn wait_for_exit(pid: u32) {
    let deadline = std::time::Instant::now() + WAIT;
    // SAFETY: `getppid` has no preconditions.
    while unsafe { libc::getppid() } as u32 == pid && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(windows)]
fn wait_for_exit(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    // SAFETY: the handle is this function's own, closed once.
    unsafe {
        // Nothing to open: it is gone already.
        let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) else { return };
        let _ = WaitForSingleObject(process, WAIT.as_millis() as u32);
        let _ = CloseHandle(process);
    }
}
