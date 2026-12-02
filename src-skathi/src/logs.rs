//! What version 1's `logs.rs` gives the casting code compiled in here (`crate::logs::*`): the verbose
//! switch (Settings → Report a problem, `commands::debug_log_set`) and `remember`, which keeps a
//! television's own name out of the issue report: the name is learned where discovery reads it and
//! handed to the page's redaction as a literal (`native:cast`'s `castSecrets`), because a name is not
//! a pattern. Version 2's report does not carry the host's log yet; the names are kept for the day
//! it does, and for the page's own lines that quote a device.
use std::sync::Mutex;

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
