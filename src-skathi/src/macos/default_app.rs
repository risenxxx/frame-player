//! macOS: the player as the default app for its file types, in one action (default_app.m).
//!
//! The types are the extensions of `file-types.json`, each as the type LaunchServices gives a file
//! with it (`fpui_da_type_for_ext`): with the bundle's own declarations (UTImportedTypeDeclarations)
//! every one is a real type, and where several applications declare one extension under different
//! names, the name that counts is the one Finder uses. Several extensions may share one type
//! (`mpg` and `mpeg` are `public.mpeg`); each type is counted and set once.
//!
//! Before the player takes a type, the application that had it is written down
//! (`default-handlers.json` in the data folder, `file_types::previous`), so [`restore`] can give
//! each back. A development build is not an application bundle and does nothing here.

use std::collections::BTreeMap;
use std::ffi::{c_char, CStr, CString};
use std::path::PathBuf;

use serde_json::{json, Value};

use crate::commands;
use crate::file_types::{self, previous};

extern "C" {
    fn fpui_da_free(s: *mut c_char);
    fn fpui_da_type_for_ext(ext: *const c_char) -> *mut c_char;
    fn fpui_da_handler(uti: *const c_char) -> *mut c_char;
    fn fpui_da_own_id() -> *mut c_char;
    fn fpui_da_set(uti: *const c_char, bundle_id: *const c_char) -> *mut c_char;
}

/// A string from default_app.m, freed.
fn take(s: *mut c_char) -> Option<String> {
    if s.is_null() {
        return None;
    }
    // SAFETY: a malloc'd, NUL-terminated string from default_app.m, freed once here.
    let out = unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned();
    unsafe { fpui_da_free(s) };
    Some(out)
}

fn cstr(s: &str) -> CString {
    CString::new(s).unwrap_or_default()
}

fn own_id() -> Option<String> {
    // SAFETY: no arguments; the answer is taken.
    take(unsafe { fpui_da_own_id() })
}

fn handler(uti: &str) -> Option<String> {
    let c = cstr(uti);
    // SAFETY: a valid C string for the call's length.
    take(unsafe { fpui_da_handler(c.as_ptr()) })
}

/// `app`: a bundle identifier, `None` for this application. `Err` says why not.
fn set(uti: &str, app: Option<&str>) -> Result<(), String> {
    let c = cstr(uti);
    let a = app.map(cstr);
    // SAFETY: valid C strings (or null) for the call's length.
    match take(unsafe { fpui_da_set(c.as_ptr(), a.as_ref().map_or(std::ptr::null(), |a| a.as_ptr())) }) {
        None => Ok(()),
        Some(why) => Err(why),
    }
}

/// One type of a group: its identifier and the group's extensions that have it.
struct Kind {
    group: String,
    uti: String,
    extensions: Vec<String>,
}

/// The types of the groups named, in the list's order, each once.
fn types(groups: &[&str]) -> Vec<Kind> {
    let mut out: Vec<Kind> = Vec::new();
    for group in file_types::groups().iter().filter(|g| groups.contains(&g.name.as_str())) {
        for ext in &group.extensions {
            let c = cstr(ext);
            // SAFETY: a valid C string for the call's length.
            let Some(uti) = take(unsafe { fpui_da_type_for_ext(c.as_ptr()) }) else { continue };
            match out.iter_mut().find(|k| k.uti == uti) {
                Some(k) => k.extensions.push(ext.clone()),
                None => out.push(Kind { group: group.name.clone(), uti, extensions: vec![ext.clone()] }),
            }
        }
    }
    out
}

fn record_path() -> PathBuf {
    commands::data_dir().join("default-handlers.json")
}

fn read_record() -> previous::Record {
    std::fs::read_to_string(record_path()).map(|t| previous::parse(&t)).unwrap_or_default()
}

fn write_record(record: &previous::Record) -> Result<(), String> {
    let path = record_path();
    if record.is_empty() {
        return match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    let _ = std::fs::create_dir_all(commands::data_dir());
    let text = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
    // Written whole and renamed into place: a record cut short would lose every handler in it.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// `{ available, video: { types, ours }, audio: { types, ours }, allVideo, saved }`: how many of
/// each group's types open in the player now, and how many earlier handlers a restore could give
/// back. `available` is false in a development build (not an application bundle).
pub fn state() -> Value {
    let Some(ours) = own_id() else {
        return json!({ "available": false, "video": { "types": 0, "ours": 0 }, "audio": { "types": 0, "ours": 0 }, "allVideo": false, "saved": 0 });
    };
    let mut counts: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    for kind in types(&["video", "audio"]) {
        let c = counts.entry(kind.group).or_default();
        c.0 += 1;
        if handler(&kind.uti).as_deref() == Some(ours.as_str()) {
            c.1 += 1;
        }
    }
    let saved = read_record().values().filter(|v| v.is_some()).count();
    let (vt, vo) = counts.get("video").copied().unwrap_or_default();
    let (at, ao) = counts.get("audio").copied().unwrap_or_default();
    json!({
        "available": true,
        "video": { "types": vt, "ours": vo },
        "audio": { "types": at, "ours": ao },
        "allVideo": vt > 0 && vo == vt,
        "saved": saved,
    })
}

/// The player becomes the default for every video type, and every audio type with `audio`.
/// `{ results: [{ group, type, extensions, ok, error? }] }`, one per type; a type that was the
/// player's already is `ok`. Refused whole in a development build, or when the record of the
/// earlier handlers cannot be written (nothing is taken that could not be given back).
pub fn take_types(audio: bool) -> Result<Value, String> {
    let ours = own_id().ok_or("not an application bundle")?;
    let groups: &[&str] = if audio { &["video", "audio"] } else { &["video"] };
    let kinds = types(groups);
    let mut record = read_record();
    let current: Vec<Option<String>> = kinds.iter().map(|k| handler(&k.uti)).collect();
    for (kind, now) in kinds.iter().zip(&current) {
        previous::remember(&mut record, &kind.uti, now.as_deref(), &ours);
    }
    write_record(&record)?;
    let results: Vec<Value> = kinds
        .iter()
        .zip(&current)
        .map(|(kind, now)| {
            let done = if now.as_deref() == Some(ours.as_str()) { Ok(()) } else { set(&kind.uti, None) };
            result(&kind.group, &kind.uti, &kind.extensions, done)
        })
        .collect();
    Ok(json!({ "results": results }))
}

/// Every type the record holds goes back to the application it had before, where it is still
/// the player's: `{ results: [{ type, ok, app, error? }] }`, `app` the bundle identifier given
/// back (null where there was none to give, or the viewer chose another since: `ok`, left
/// alone). A type given back, or left, is forgotten; one that failed stays for the next try.
pub fn restore() -> Result<Value, String> {
    let ours = own_id().ok_or("not an application bundle")?;
    let mut record = read_record();
    let mut results = Vec::new();
    for (uti, prev) in record.clone() {
        let now = handler(&uti);
        let (done, app) = match previous::restore(prev.as_deref(), now.as_deref(), &ours) {
            previous::Restore::Put(app) => (set(&uti, Some(&app)), Some(app)),
            previous::Restore::Forget => (Ok(()), None),
        };
        let mut r = json!({ "type": uti, "ok": done.is_ok(), "app": app });
        match done {
            Ok(()) => {
                record.remove(&uti);
            }
            Err(why) => r["error"] = Value::from(why),
        }
        results.push(r);
    }
    write_record(&record)?;
    Ok(json!({ "results": results }))
}

fn result(group: &str, uti: &str, extensions: &[String], done: Result<(), String>) -> Value {
    let mut r = json!({ "group": group, "type": uti, "extensions": extensions, "ok": done.is_ok() });
    if let Err(why) = done {
        r["error"] = Value::from(why);
    }
    r
}
