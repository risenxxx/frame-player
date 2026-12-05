//! Windows: the player's registration for its file types, per user (`HKEY_CURRENT_USER`), the way
//! version 1 registers itself (its `shell_handler.rs`), under names of its own so the two can be
//! installed side by side.
//!
//! - A ProgId per extension, `FramePlayer2.<ext>` ("MKV video file" in Explorer), on every
//!   extension's "Open with" list (`OpenWithProgids`) and in the capabilities, which with the
//!   `RegisteredApplications` entry "Frame Player 2" put the player in Settings → Default apps. The
//!   layout is `file_types::registry`, data the tests read.
//! - A video extension's own default (`Classes\.<ext>`) becomes the player's only where the viewer
//!   chose nothing (no `UserChoice`): a program cannot write a `UserChoice` (its hash, and on
//!   Windows 11 the UCPD driver), so the viewer chooses in Settings, which the page opens on the
//!   player's own page (`host/default-apps.ts`). The default displaced is kept beside it and put
//!   back on uninstall. Audio is only offered, never takes a default.
//! - Written by Velopack's install and update hooks ([`register`], velo.rs), taken back by its
//!   uninstall hook ([`unregister`]), and at the start of an installed copy whose registration is
//!   missing or older than [`SCHEME`] ([`refresh`]); a development build registers nothing.

use windows_registry::{Key, CURRENT_USER};

use crate::file_types::registry::{
    backup_name, classes, default_extensions, fixed_values, give_back, prog_id, take_default, user_choice, CAPABILITIES,
    MARKERS, REGISTERED_APPLICATIONS, REGISTERED_NAME, SCHEME,
};
use crate::file_types;

/// The executable as the shell should spell it: without the `\\?\` prefix a registry command line
/// cannot hold.
pub fn exe() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|e| e.to_string())?;
    let text = path.display().to_string();
    Ok(text.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(text))
}

/// At the start of an installed copy: register when this executable's marker is missing or older.
/// Off the main thread; a few hundred registry writes are not worth a delay to the window.
pub fn refresh() {
    if !crate::commands::installed() {
        return;
    }
    std::thread::spawn(|| {
        let Ok(exe) = exe() else { return };
        let marker = CURRENT_USER.open(MARKERS).and_then(|k| k.get_string(&exe));
        if marker.as_deref() == Ok(SCHEME) {
            return;
        }
        match register(&exe) {
            Ok(()) => eprintln!("[shell] file types registered (scheme {SCHEME})"),
            Err(e) => eprintln!("[shell] file types: {e}"),
        }
    });
}

/// Writes the registration for `exe` and tells Explorer.
pub fn register(exe: &str) -> Result<(), String> {
    let groups = file_types::groups();
    for v in fixed_values(exe, groups) {
        CURRENT_USER
            .create(&v.key)
            .and_then(|k| k.set_string(&v.name, &v.value))
            .map_err(|e| format!("{}: {e}", v.key))?;
    }
    for ext in default_extensions(groups) {
        let id = prog_id(ext);
        let path = classes(&format!(".{ext}"));
        let key = CURRENT_USER.create(&path).map_err(|e| format!(".{ext}: {e}"))?;
        let current = key.get_string("").ok();
        let backup = key.get_string(backup_name(&id)).ok();
        let chosen = CURRENT_USER.open(user_choice(ext)).is_ok();
        if let Some((value, keep)) = take_default(&id, current.as_deref(), backup.as_deref(), chosen) {
            if let Some(keep) = keep {
                let _ = key.set_string(backup_name(&id), keep);
            }
            key.set_string("", value).map_err(|e| format!(".{ext}: {e}"))?;
        }
    }
    CURRENT_USER
        .create(MARKERS)
        .and_then(|k| k.set_string(exe, SCHEME))
        .map_err(|e| format!("{MARKERS}: {e}"))?;
    notify_shell();
    Ok(())
}

/// Takes the registration back. A ProgId whose command is no longer this executable's belongs to
/// a copy that registered since, and is left with everything pointing at it.
pub fn unregister(exe: &str) {
    let command = crate::file_types::registry::command(exe);
    let mut gone = true;
    for group in file_types::groups() {
        for ext in &group.extensions {
            let id = prog_id(ext);
            let ours = CURRENT_USER
                .open(classes(&format!("{id}\\shell\\open\\command")))
                .and_then(|k| k.get_string(""))
                .is_ok_and(|c| c.eq_ignore_ascii_case(&command));
            if !ours && CURRENT_USER.open(classes(&id)).is_ok() {
                gone = false;
                continue;
            }
            let _ = CURRENT_USER.remove_tree(classes(&id));
            // Opened, not created: an extension this build lists and an older one never wrote.
            let path = classes(&format!(".{ext}"));
            let Ok(key) = open_rw(&path) else { continue };
            let current = key.get_string("").ok();
            let backup = key.get_string(backup_name(&id)).ok();
            match give_back(&id, current.as_deref(), backup.as_deref()) {
                Some(previous) if previous.is_empty() => {
                    let _ = key.remove_value("");
                }
                Some(previous) => {
                    let _ = key.set_string("", previous);
                }
                None => {}
            }
            let _ = key.remove_value(backup_name(&id));
            if let Ok(open_with) = open_rw(&format!("{path}\\OpenWithProgids")) {
                let _ = open_with.remove_value(&id);
            }
        }
    }
    if gone {
        let _ = CURRENT_USER.remove_tree(CAPABILITIES);
        if let Ok(key) = open_rw(REGISTERED_APPLICATIONS) {
            let _ = key.remove_value(REGISTERED_NAME);
        }
    }
    if let Ok(key) = open_rw(MARKERS) {
        let _ = key.remove_value(exe);
    }
    notify_shell();
}

/// An existing key opened for writing: `CURRENT_USER.open` is read-only, and a `remove_value`
/// through it fails with access denied.
fn open_rw(path: &str) -> windows_registry::Result<Key> {
    CURRENT_USER.options().read().write().open(path)
}

/// Explorer reads the associations again now, not whenever it next happens to.
fn notify_shell() {
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    // SAFETY: the documented "everything changed" notification, which takes no item pointers.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}
