//! The file types the player opens, from `../file-types.json`: the one list the macOS bundle's
//! Info.plist is written from (`scripts/file-types.mjs`), the macOS default-app commands
//! (`macos/default_app.rs`) and the Windows registration (`windows/shell.rs`) read. Embedded at
//! compile time, so a build and its list are one.
//!
//! Beside the list, the parts of both systems' handling that are data rather than calls, kept here
//! so the tests run on either machine: the registry layout Windows is given ([`registry`]) and the
//! record of the handlers macOS had before the player took a type ([`previous`]).

use serde::Deserialize;

/// One group of `file-types.json`: video, audio.
#[derive(Deserialize)]
pub struct Group {
    /// `video`, `audio`.
    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    pub name: String,
    /// "Video file": the tail of each extension's type name on Windows.
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    pub description: String,
    /// macOS' LSHandlerRank, read on Windows for the same meaning: `Alternate` is a type the player
    /// opens and does not claim.
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    pub rank: String,
    /// Without the dot, lowercase.
    pub extensions: Vec<String>,
}

impl Group {
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    pub fn takes_default(&self) -> bool {
        self.rank != "Alternate"
    }
}

#[derive(Deserialize)]
struct File {
    groups: Vec<Group>,
}

fn parse(text: &str) -> Result<Vec<Group>, String> {
    serde_json::from_str::<File>(text).map(|f| f.groups).map_err(|e| e.to_string())
}

/// The groups, in the file's order. The tests hold the file to parsing, so an empty list here is a
/// build nobody tested.
pub fn groups() -> &'static [Group] {
    static PARSED: std::sync::OnceLock<Vec<Group>> = std::sync::OnceLock::new();
    PARSED.get_or_init(|| {
        parse(include_str!("../file-types.json")).unwrap_or_else(|e| {
            eprintln!("[file types] file-types.json: {e}");
            Vec::new()
        })
    })
}

/// The registry, as data: what [`crate::shell`] writes under `HKEY_CURRENT_USER`. Version 1 is
/// registered beside it under its own names (`FramePlayer.<ext>`, `Software\FramePlayer`, "Frame
/// Player"), and nothing here may take one of them: both players can be installed at once.
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
pub mod registry {
    use super::Group;

    /// Raise it whenever what the registration writes changes: an installed copy whose marker
    /// holds an older one writes it again at its next start.
    pub const SCHEME: &str = "1";
    /// One value per executable that registered itself, holding the [`SCHEME`] it wrote.
    pub const MARKERS: &str = "Software\\FramePlayer2\\Associations";
    pub const CAPABILITIES: &str = "Software\\FramePlayer2\\Capabilities";
    /// The player's name in `RegisteredApplications`, and so in Settings → Default apps; the page
    /// opens that page with it (`host/default-apps.ts`, which spells it once more).
    pub const REGISTERED_NAME: &str = "Frame Player 2";
    pub const REGISTERED_APPLICATIONS: &str = "Software\\RegisteredApplications";
    const PROG_ID_PREFIX: &str = "FramePlayer2.";

    pub fn classes(path: &str) -> String {
        format!("Software\\Classes\\{path}")
    }

    /// `FramePlayer2.mkv`: a ProgId per extension, so Explorer names and sorts each type by itself.
    pub fn prog_id(ext: &str) -> String {
        format!("{PROG_ID_PREFIX}{}", ext.to_ascii_lowercase())
    }

    /// One of this player's ProgIds: never a value worth restoring an extension to.
    pub fn is_ours(prog_id: &str) -> bool {
        prog_id.len() > PROG_ID_PREFIX.len()
            && prog_id[..PROG_ID_PREFIX.len()].eq_ignore_ascii_case(PROG_ID_PREFIX)
    }

    /// Where an extension's default from before the player is kept, beside it.
    pub fn backup_name(prog_id: &str) -> String {
        format!("{prog_id}_backup")
    }

    /// "MKV video file": Explorer's Type column.
    pub fn type_name(ext: &str, group: &Group) -> String {
        format!("{} {}", ext.to_ascii_uppercase(), group.description.to_lowercase())
    }

    /// Quoted: the install folder may hold a space, and an unquoted command is then resolved by
    /// the shell trying one space after another.
    pub fn command(exe: &str) -> String {
        format!("\"{exe}\" \"%1\"")
    }

    /// One value to write: the key under `HKEY_CURRENT_USER`, the value's name (empty: the
    /// key's default) and its text.
    #[derive(Debug, PartialEq, Eq)]
    pub struct Value {
        pub key: String,
        pub name: String,
        pub value: String,
    }

    fn value(key: impl Into<String>, name: impl Into<String>, value: impl Into<String>) -> Value {
        Value { key: key.into(), name: name.into(), value: value.into() }
    }

    /// Everything the registration writes whatever the machine holds: a ProgId per extension with
    /// its icon and its one verb, the player on each extension's "Open with" list, the
    /// capabilities and the `RegisteredApplications` entry. An extension's default is not here:
    /// that one depends on what the extension holds ([`default_extensions`]).
    pub fn fixed_values(exe: &str, groups: &[Group]) -> Vec<Value> {
        let command = command(exe);
        let icon = format!("{exe},0");
        let mut out = vec![
            value(CAPABILITIES, "ApplicationName", REGISTERED_NAME),
            value(CAPABILITIES, "ApplicationDescription", REGISTERED_NAME),
        ];
        for group in groups {
            for ext in &group.extensions {
                let id = prog_id(ext);
                let key = classes(&id);
                out.push(value(&key, "", type_name(ext, group)));
                out.push(value(format!("{key}\\DefaultIcon"), "", &icon));
                out.push(value(format!("{key}\\shell"), "", "open"));
                out.push(value(format!("{key}\\shell\\open"), "", format!("Open with {REGISTERED_NAME}")));
                out.push(value(format!("{key}\\shell\\open\\command"), "", &command));
                out.push(value(classes(&format!(".{ext}\\OpenWithProgids")), &id, ""));
                out.push(value(format!("{CAPABILITIES}\\FileAssociations"), format!(".{ext}"), &id));
            }
        }
        out.push(value(REGISTERED_APPLICATIONS, REGISTERED_NAME, CAPABILITIES));
        out
    }

    /// The extensions whose default the player takes where the viewer chose nothing (no
    /// `UserChoice`): the groups that are not `Alternate`.
    pub fn default_extensions(groups: &[Group]) -> impl Iterator<Item = &str> {
        groups.iter().filter(|g| g.takes_default()).flat_map(|g| g.extensions.iter().map(String::as_str))
    }

    /// Where Explorer keeps the viewer's own choice for an extension, which outranks anything
    /// under `Classes` and which no program may write (its hash).
    pub fn user_choice(ext: &str) -> String {
        format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.{ext}\\UserChoice")
    }

    /// What the extension's default is to become when the player takes it: `None` to leave it.
    /// `current` is the default it holds; `backup` is a value saved before ([`backup_name`]).
    /// Returns the default to write and the backup to keep beside it (`None`: keep the one there).
    pub fn take_default(id: &str, current: Option<&str>, backup: Option<&str>, chosen: bool) -> Option<(String, Option<String>)> {
        if chosen {
            return None;
        }
        let current = current.unwrap_or("");
        if current.eq_ignore_ascii_case(id) {
            return None;
        }
        // The first value displaced is the one to give back, never one of the player's own names.
        let keep = match backup {
            Some(_) => None,
            None if is_ours(current) => Some(String::new()),
            None => Some(current.to_string()),
        };
        Some((id.to_string(), keep))
    }

    /// What the extension's default is to become when the player gives it back: `Some("")` to
    /// remove the default, `Some(previous)` to put that back, `None` when it is not the player's
    /// any more (somebody chose another since) and is left alone.
    pub fn give_back(id: &str, current: Option<&str>, backup: Option<&str>) -> Option<String> {
        if !current.is_some_and(|c| c.eq_ignore_ascii_case(id)) {
            return None;
        }
        match backup {
            Some(previous) if !previous.is_empty() && !is_ours(previous) => Some(previous.to_string()),
            _ => Some(String::new()),
        }
    }
}

/// The handlers macOS had for each type before the player took it, kept so that a restore can put
/// them back: `{ "<type>": "<bundle id>" | null }` in the data folder (`default_app.rs`). `null`
/// is a type nobody opened before; it is remembered so it is not taken for one the player was
/// given by the viewer, and nothing can be restored for it.
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod previous {
    use std::collections::BTreeMap;

    pub type Record = BTreeMap<String, Option<String>>;

    /// Before the player takes `uti`: the handler it has now is remembered, unless one is
    /// remembered already (an earlier take, whose handler is the one to give back) or the type is
    /// the player's already (the viewer chose it, and there is nothing to give back).
    pub fn remember(record: &mut Record, uti: &str, current: Option<&str>, ours: &str) {
        if record.contains_key(uti) || current == Some(ours) {
            return;
        }
        record.insert(uti.to_string(), current.map(str::to_string));
    }

    /// What a restore does with one remembered type.
    #[derive(Debug, PartialEq, Eq)]
    pub enum Restore {
        /// Make this application the default again, then forget the type.
        Put(String),
        /// Forget the type and leave it as it is: the viewer chose another since, or nobody
        /// opened it before.
        Forget,
    }

    pub fn restore(previous: Option<&str>, current: Option<&str>, ours: &str) -> Restore {
        match previous {
            Some(app) if current == Some(ours) && app != ours => Restore::Put(app.to_string()),
            _ => Restore::Forget,
        }
    }

    pub fn parse(text: &str) -> Record {
        serde_json::from_str(text).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_parses_with_both_groups() {
        let groups = parse(include_str!("../file-types.json")).unwrap();
        let names: Vec<&str> = groups.iter().map(|g| g.name.as_str()).collect();
        assert_eq!(names, ["video", "audio"]);
        assert!(groups[0].takes_default());
        assert!(!groups[1].takes_default());
        assert!(groups[0].extensions.iter().any(|e| e == "mkv"));
        assert!(groups[1].extensions.iter().any(|e| e == "flac"));
        let mut all: Vec<&String> = groups.iter().flat_map(|g| &g.extensions).collect();
        let n = all.len();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), n, "an extension is in two groups");
        assert!(all.iter().all(|e| *e == &e.to_ascii_lowercase() && !e.starts_with('.')));
    }

    #[test]
    fn windows_names_are_not_version_1s() {
        use registry::*;
        assert_eq!(prog_id("MKV"), "FramePlayer2.mkv");
        assert!(is_ours("frameplayer2.mkv"));
        // Version 1's names: neither ours nor overwritten.
        assert!(!is_ours("FramePlayer.mkv"));
        assert!(!is_ours("FramePlayer2."));
        assert_ne!(REGISTERED_NAME, "Frame Player");
        assert!(!CAPABILITIES.starts_with("Software\\FramePlayer\\"));
        assert!(!MARKERS.starts_with("Software\\FramePlayer\\"));
    }

    #[test]
    fn windows_layout_for_one_extension() {
        use registry::*;
        let groups = parse(
            r#"{"groups":[{"name":"video","description":"Video file","rank":"Default","extensions":["mkv"]},
                          {"name":"audio","description":"Audio file","rank":"Alternate","extensions":["flac"]}]}"#,
        )
        .unwrap();
        let exe = r"C:\Users\x\AppData\Local\FramePlayer2\current\FramePlayer2.exe";
        let values = fixed_values(exe, &groups);
        let has = |key: &str, name: &str, v: &str| {
            assert!(
                values.iter().any(|x| x.key == key && x.name == name && x.value == v),
                "missing {key} [{name}] = {v}"
            )
        };
        has(r"Software\Classes\FramePlayer2.mkv", "", "MKV video file");
        has(r"Software\Classes\FramePlayer2.mkv\DefaultIcon", "", &format!("{exe},0"));
        has(r"Software\Classes\FramePlayer2.mkv\shell\open\command", "", &format!("\"{exe}\" \"%1\""));
        has(r"Software\Classes\.mkv\OpenWithProgids", "FramePlayer2.mkv", "");
        has(r"Software\Classes\.flac\OpenWithProgids", "FramePlayer2.flac", "");
        has(r"Software\FramePlayer2\Capabilities\FileAssociations", ".flac", "FramePlayer2.flac");
        has(r"Software\FramePlayer2\Capabilities", "ApplicationName", "Frame Player 2");
        has(r"Software\RegisteredApplications", "Frame Player 2", r"Software\FramePlayer2\Capabilities");
        // No value is an extension's default: that is `take_default`'s, and only for video.
        assert!(!values.iter().any(|v| v.key == r"Software\Classes\.mkv" && v.name.is_empty()));
        assert_eq!(default_extensions(&groups).collect::<Vec<_>>(), ["mkv"]);
        assert_eq!(
            user_choice("mkv"),
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.mkv\UserChoice"
        );
    }

    #[test]
    fn windows_default_taken_and_given_back() {
        use registry::*;
        let id = "FramePlayer2.mkv";
        // The viewer's own choice is never overridden.
        assert_eq!(take_default(id, Some("VLC.mkv"), None, true), None);
        // Another player's default is kept to give back.
        assert_eq!(take_default(id, Some("VLC.mkv"), None, false), Some((id.into(), Some("VLC.mkv".into()))));
        // Version 1's ProgId is another player's here.
        assert_eq!(
            take_default(id, Some("FramePlayer.mkv"), None, false),
            Some((id.into(), Some("FramePlayer.mkv".into())))
        );
        // Nothing before: an empty backup.
        assert_eq!(take_default(id, None, None, false), Some((id.into(), Some(String::new()))));
        // Already ours: nothing to do; a backup already there is kept.
        assert_eq!(take_default(id, Some(id), Some("VLC.mkv"), false), None);
        assert_eq!(take_default(id, Some("Other.mkv"), Some("VLC.mkv"), false), Some((id.into(), None)));

        assert_eq!(give_back(id, Some(id), Some("VLC.mkv")), Some("VLC.mkv".into()));
        assert_eq!(give_back(id, Some(id), Some("")), Some(String::new()));
        assert_eq!(give_back(id, Some(id), None), Some(String::new()));
        assert_eq!(give_back(id, Some(id), Some("FramePlayer2.mp4")), Some(String::new()));
        assert_eq!(give_back(id, Some("VLC.mkv"), Some("Other.mkv")), None);
        assert_eq!(give_back(id, None, None), None);
    }

    #[test]
    fn previous_handlers_remembered_once() {
        use previous::*;
        let ours = "app.frameplayer2";
        let mut r = Record::new();
        remember(&mut r, "org.matroska.mkv", Some("io.iina"), ours);
        remember(&mut r, "public.mpeg-4", Some("com.apple.QuickTimePlayerX"), ours);
        remember(&mut r, "public.avi", None, ours);
        remember(&mut r, "public.3gpp", Some(ours), ours);
        // A second take keeps the first handler.
        remember(&mut r, "org.matroska.mkv", Some(ours), ours);
        remember(&mut r, "org.matroska.mkv", Some("org.videolan.vlc"), ours);
        assert_eq!(r.get("org.matroska.mkv"), Some(&Some("io.iina".to_string())));
        assert_eq!(r.get("public.avi"), Some(&None));
        assert!(!r.contains_key("public.3gpp"));
        let text = serde_json::to_string(&r).unwrap();
        assert_eq!(parse(&text), r);
        assert!(parse("not json").is_empty());

        assert_eq!(restore(Some("io.iina"), Some(ours), ours), Restore::Put("io.iina".into()));
        assert_eq!(restore(Some("io.iina"), Some("org.videolan.vlc"), ours), Restore::Forget);
        assert_eq!(restore(None, Some(ours), ours), Restore::Forget);
        assert_eq!(restore(Some(ours), Some(ours), ours), Restore::Forget);
    }
}
