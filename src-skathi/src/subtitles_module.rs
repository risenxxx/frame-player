//! `native:subtitles`: subtitle search on OpenSubtitles, on both platforms, as version 1 has it
//! (`opensubtitles.rs`): the account, the search, a download, and deleting a file it downloaded.
//!
//! **Every call that talks to OpenSubtitles is started and answered by an event**, the way
//! `native:catalog` answers: the function takes a number and returns at once, the request runs on the
//! network runtime (`net_runtime.rs`), and the answer comes back as the `done` event,
//! `{id, ok, value | error}`. A failure carries the API's own words in `error`, and beside them
//! `kind` (`quota` for a spent daily allowance, `other` otherwise) and `reset` (when it renews), which
//! is what the download's handler in the page branches on. Deleting a file is a `#[task]`: a moment of
//! the disk, on one of Skathi's workers.
//!
//! The answers are version 1's commands' results, field for field (snake_case, as version 1's page
//! reads them), so `lib/subs.svelte.ts` reads them unchanged.
use std::future::Future;
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::{json, Value};

use crate::opensubtitles::{self, SearchQuery, SubsError};

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

/// The `done` event's payload for the page's call `id`.
fn answer_of<T: Serialize>(id: f64, result: Result<T, SubsError>) -> Value {
    match result {
        Ok(value) => json!({ "id": id, "ok": true, "value": serde_json::to_value(value).unwrap_or(Value::Null) }),
        Err(e) => json!({ "id": id, "ok": false, "error": e.message, "kind": e.kind, "reset": e.reset }),
    }
}

/// Run `work` on the network runtime and answer the page's call `id` with the `done` event. An answer
/// is dropped while no page listens (a reload): the page that asked is gone with its promise.
fn job<T, F>(id: f64, work: F)
where
    T: Serialize + Send + 'static,
    F: Future<Output = Result<T, SubsError>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        // A task of its own, so that a panic is an answer rather than a promise waited on forever.
        let result = match crate::net_runtime::spawn(work).await {
            Ok(result) => result,
            Err(e) => {
                eprintln!("[subtitles] a call panicked: {e}");
                Err(SubsError::from(format!("internal error: {e}")))
            }
        };
        if let Some(ui) = UI.get() {
            let _ = ui.emit_to("subtitles", "done", &answer_of(id, result));
        }
    });
}

/// A file's id as the page sends it (a JS number).
fn file_id(value: f64) -> Result<i64, SubsError> {
    (value.is_finite() && value.fract() == 0.0)
        .then_some(value as i64)
        .ok_or_else(|| SubsError::from(format!("bad file id {value}")))
}

#[derive(Default)]
pub struct SubtitlesModule;

#[skathi::module(events(done = Value))]
impl SubtitlesModule {
    /// The account as it is known here; with `refresh`, the live allowance asked of the server.
    pub fn subs_account(&self, id: f64, refresh: bool) {
        job(id, opensubtitles::subs_account(refresh));
    }

    pub fn subs_login(&self, id: f64, username: String, password: String, remember_password: bool) {
        job(id, opensubtitles::subs_login(username, password, remember_password));
    }

    pub fn subs_logout(&self, id: f64) {
        job(id, opensubtitles::subs_logout());
    }

    /// `query`: `{path, query, languages, season, episode}` (`SearchQuery`); a field the page does not
    /// know arrives as null.
    pub fn subs_search(&self, id: f64, query: Value) {
        job(id, async move {
            let q: SearchQuery = serde_json::from_value(query).map_err(|e| SubsError::from(format!("query: {e}")))?;
            opensubtitles::subs_search(q).await
        });
    }

    /// `video_path`: the film the subtitle is for, whose folder it goes into; null for none.
    pub fn subs_download(&self, id: f64, file: f64, video_path: Option<String>, language: String) {
        job(id, async move { opensubtitles::subs_download(file_id(file)?, video_path, language).await });
    }

    /// Deletes a subtitle file this player downloaded, if it still is the file downloaded (`sha256`,
    /// the download's answer); refuses any other kind of file, and answers `changed` for one that is
    /// no longer it.
    #[task]
    pub fn subs_delete_file(&self, path: String, sha256: String) -> Result<(), String> {
        opensubtitles::subs_delete_file(&path, &sha256)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_carries_its_words_its_kind_and_when_it_renews() {
        let quota = SubsError { kind: "quota", message: "406: spent".into(), reset: Some("5 hours".into()) };
        assert_eq!(
            answer_of::<()>(7.0, Err(quota)),
            json!({ "id": 7.0, "ok": false, "error": "406: spent", "kind": "quota", "reset": "5 hours" })
        );
        assert_eq!(
            answer_of::<()>(8.0, Err("no API key".into())),
            json!({ "id": 8.0, "ok": false, "error": "no API key", "kind": "other", "reset": null })
        );
        assert_eq!(answer_of(9.0, Ok(json!({ "a": 1 }))), json!({ "id": 9.0, "ok": true, "value": { "a": 1 } }));
    }

    #[test]
    fn a_file_id_is_a_whole_number() {
        assert_eq!(file_id(123.0), Ok(123));
        assert!(file_id(1.5).is_err());
        assert!(file_id(f64::NAN).is_err());
    }
}
