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
//!   missing, older than [`SCHEME`] or pointing at another copy ([`refresh`]); a development build
//!   registers nothing. A portable copy registers only when the viewer turns its switch on in the
//!   settings ([`set`], [`ownership`]); it is off until then, so a copy run from a stick leaves the machine as it
//!   found it (ROADMAP-v2, V2-29).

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

/// At the start of an installed copy: register when this executable's marker is missing or older,
/// or when the file types point at another copy (a portable one that registered and then let go,
/// which deletes them). Off the main thread; a few hundred registry writes are not worth a delay
/// to the window. A portable copy registers only when the viewer asks ([`set`], the page's
/// `portable.svelte.ts`), so this leaves it alone.
pub fn refresh() {
    if !crate::commands::installed() || crate::commands::portable_root().is_some() {
        return;
    }
    std::thread::spawn(|| {
        let Ok(exe) = exe() else { return };
        let marker = CURRENT_USER.open(MARKERS).and_then(|k| k.get_string(&exe));
        if marker.as_deref() == Ok(SCHEME) && ownership(&exe) == Ownership::All {
            return;
        }
        match register(&exe) {
            Ok(()) => eprintln!("[shell] file types registered (scheme {SCHEME})"),
            Err(e) => eprintln!("[shell] file types: {e}"),
        }
    });
}

/// How many of the player's ProgIds open a given executable.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Ownership {
    /// Every one, and this executable's marker written: a registration that went through.
    All,
    /// Some, or all without the marker: a registration that failed or stopped part of the way, or
    /// another copy that registered since over part of it. Not done, and not nothing to take back
    /// either.
    Some,
    None,
}

impl Ownership {
    /// The page's `shellHandlerState`: `all`, `some` or `none`.
    pub fn as_str(self) -> &'static str {
        match self {
            Ownership::All => "all",
            Ownership::Some => "some",
            Ownership::None => "none",
        }
    }
}

/// Whether the file types open `exe` now, read from the registry, not from a preference: with an
/// installed copy beside a portable one, the last to register holds them.
pub fn ownership(exe: &str) -> Ownership {
    let command = file_types::registry::command(exe);
    let (mut ours, mut total) = (0usize, 0usize);
    for ext in file_types::groups().iter().flat_map(|g| &g.extensions) {
        total += 1;
        let here = CURRENT_USER
            .open(classes(&format!("{}\\shell\\open\\command", prog_id(ext))))
            .and_then(|k| k.get_string(""))
            .is_ok_and(|c| c.eq_ignore_ascii_case(&command));
        ours += usize::from(here);
    }
    // Every command here is not yet a finished registration: `register` writes the commands
    // first, then the extensions' defaults, then the marker. One stopped between the two looks
    // complete by the commands alone, so "all" also needs this executable's marker at [`SCHEME`].
    let marked = CURRENT_USER.open(MARKERS).and_then(|k| k.get_string(exe)).as_deref() == Ok(SCHEME);
    match ours {
        0 => Ownership::None,
        n if n == total && marked => Ownership::All,
        _ => Ownership::Some,
    }
}

/// A portable copy's switch (the page's `shellHandlerSet`): register this executable, or take its
/// registration back. Either way the answer is what the registry says afterwards.
pub fn set(on: bool) -> Result<Ownership, String> {
    let exe = exe()?;
    if on {
        register(&exe)?;
    } else {
        unregister(&exe)?;
    }
    Ok(ownership(&exe))
}

/// Writes the registration for `exe` and tells Explorer.
pub fn register(exe: &str) -> Result<(), String> {
    // The marker says "finished" ([`ownership`]), so an old one goes first: a run that stops part
    // of the way must not be read as complete because an earlier run had finished.
    // Read-only first: no marker (or no key) is nothing to remove; one that is there has to go,
    // and failing to open the key for writing is then an error like failing to remove it.
    drop_marker(exe)?;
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
    let markers = CURRENT_USER.create(MARKERS).map_err(|e| format!("{MARKERS}: {e}"))?;
    // A marker whose executable is gone: a portable folder moved or deleted, an old install path.
    // Nothing points at it any more (this registration has just taken every ProgId).
    let stale: Vec<String> = markers
        .values()
        .map(|it| it.map(|(name, _)| name).filter(|name| !std::path::Path::new(name).exists()).collect())
        .unwrap_or_default();
    for name in stale {
        let _ = markers.remove_value(&name);
    }
    markers.set_string(exe, SCHEME).map_err(|e| format!("{MARKERS}: {e}"))?;
    notify_shell();
    Ok(())
}

/// Takes the registration back. A ProgId whose command is no longer this executable's belongs to
/// a copy that registered since, and is left with everything pointing at it.
pub fn unregister(exe: &str) -> Result<(), String> {
    // The marker goes first, as in [`register`]: a take-back that stops part of the way then reads
    // as "some", never as a whole registration the after-update hook would write again (velo.rs).
    // A marker that is there and cannot be removed stops it before anything else is touched: the
    // registration stays whole and the next start tries again.
    drop_marker(exe)?;
    take_back(exe);
    Ok(())
}

/// Velopack's uninstall hook: everything that can go goes, whatever the marker says. The
/// executable is about to be deleted, so there is no next start to retry from and nothing left for
/// a marker to guard. Answers the marker's error, if any, for the log.
pub fn unregister_for_uninstall(exe: &str) -> Result<(), String> {
    let marker = drop_marker(exe);
    take_back(exe);
    marker
}

/// Whether a protocol's open command (as Skathi writes it: the executable quoted, then its own
/// switches and `"%1"`) starts this executable.
fn command_starts(command: &str, exe: &str) -> bool {
    command.trim_start().trim_start_matches('"').to_ascii_lowercase().starts_with(&exe.to_ascii_lowercase())
}

/// The player's link scheme (`frameplayer2://`), taken out at uninstall. Skathi registers it for
/// the user at each start of an installed copy (`"protocols"` of sk.config.json) and nothing takes
/// it back when the copy is removed. Only a registration whose command starts this executable
/// goes: another copy's stays.
pub fn unregister_link_scheme(exe: &str) {
    let scheme = classes(crate::commands::LINK_SCHEME);
    let ours = CURRENT_USER
        .open(format!("{scheme}\\shell\\open\\command"))
        .and_then(|k| k.get_string(""))
        .is_ok_and(|c| command_starts(&c, exe));
    if ours {
        let _ = CURRENT_USER.remove_tree(scheme);
    }
}

/// The registration's values taken back, the marker aside ([`unregister`]).
fn take_back(exe: &str) {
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
            // The extension's default goes back first and the ProgId goes only after: deleted
            // first, a failure in between would leave the extension naming a ProgId that is gone,
            // [`ownership`] would say "none", and nothing would retry. An extension this build
            // lists and an older one never wrote has nothing to give back (opened, not created).
            let path = classes(&format!(".{ext}"));
            let exists = match CURRENT_USER.open(&path) {
                Ok(_) => true,
                Err(e) if e.code().0 == NOT_FOUND => false,
                // There, but not readable: kept with the ProgId, as below.
                Err(_) => {
                    gone = false;
                    continue;
                }
            };
            if exists {
                let Ok(key) = open_rw(&path) else {
                    // Kept with the ProgId: "some", so the next start takes it back again.
                    gone = false;
                    continue;
                };
                let current = key.get_string("").ok();
                let backup = key.get_string(backup_name(&id)).ok();
                let restored = match give_back(&id, current.as_deref(), backup.as_deref()) {
                    Some(previous) if previous.is_empty() => key.remove_value("").is_ok(),
                    Some(previous) => key.set_string("", previous).is_ok(),
                    None => true,
                };
                if !restored {
                    gone = false;
                    continue;
                }
                let _ = key.remove_value(backup_name(&id));
                if let Ok(open_with) = open_rw(&format!("{path}\\OpenWithProgids")) {
                    let _ = open_with.remove_value(&id);
                }
            }
            let _ = CURRENT_USER.remove_tree(classes(&id));
        }
    }
    if gone {
        let _ = CURRENT_USER.remove_tree(CAPABILITIES);
        if let Ok(key) = open_rw(REGISTERED_APPLICATIONS) {
            let _ = key.remove_value(REGISTERED_NAME);
        }
    }
    notify_shell();
}

/// Removes `exe`'s marker before a registration or a take-back changes anything. Only a key or
/// value confirmed missing counts as no marker; any other failure, to read or to remove, is an
/// error, and the caller stops with the registration as it was.
fn drop_marker(exe: &str) -> Result<(), String> {
    fn fail(e: impl std::fmt::Display) -> String {
        format!("{MARKERS}: {e}")
    }
    let key = match open_rw(MARKERS) {
        Ok(key) => key,
        Err(e) if e.code().0 == NOT_FOUND => return Ok(()),
        Err(e) => return Err(fail(e)),
    };
    match key.get_string(exe) {
        Ok(_) => key.remove_value(exe).map_err(fail),
        Err(e) if e.code().0 == NOT_FOUND => Ok(()),
        Err(e) => Err(fail(e)),
    }
}

/// `ERROR_FILE_NOT_FOUND` as an HRESULT: a key that is not there, as opposed to one there and not
/// opened.
const NOT_FOUND: i32 = 0x8007_0002_u32 as i32;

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

#[cfg(test)]
mod link_scheme_tests {
    use super::command_starts;

    #[test]
    fn a_protocol_command_is_ours_only_when_it_starts_this_executable() {
        let exe = r"C:\Users\x\AppData\Local\FramePlayer2\current\FramePlayer2.exe";
        assert!(command_starts(&format!("\"{exe}\" --sk-protocol-launch -- \"%1\""), exe));
        assert!(command_starts(&format!("\"{}\" \"%1\"", exe.to_uppercase()), exe));
        assert!(!command_starts(r#""D:\Portable\FramePlayer2.exe" --sk-protocol-launch -- "%1""#, exe));
        assert!(!command_starts("", exe));
    }
}
