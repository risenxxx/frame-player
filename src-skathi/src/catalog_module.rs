//! `native:catalog`: the catalog, on both platforms, as version 1 has it (`catalog.rs`): the metadata
//! proxy (trending, search, a title's details), the remote configuration, the release search and the
//! `.torrent` a release may come as.
//!
//! **Every call is started and answered by an event**, the way `native:torrents` answers: the function
//! takes a number and returns at once, the request runs on the network runtime (`net_runtime.rs`), and
//! the answer comes back as the `done` event, `{id, ok, value | error}`. `host/catalog.ts` turns the
//! pair into a promise. Everything here is a request to somebody else's server (the release search
//! waits up to 45 s on an aggregator), so there is nothing to answer without waiting.
//!
//! The announcement feed is here too (`announce.rs`): a signed file on the update host, read and
//! verified by the host, and the media its entries name — requests to a server like the rest.
//!
//! The answers are version 1's commands' results, field for field, and an error is the same short
//! string (`indexer_key`, `indexer_unreachable`, …) the page's code tells apart.
use std::future::Future;
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::{json, Value};

use crate::catalog;

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

/// Run `work` on the network runtime and answer the page's call `id` with the `done` event. An answer
/// is dropped while no page listens (a reload): the page that asked is gone with its promise.
fn job<T, F>(id: f64, work: F)
where
    T: Serialize + Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        // A task of its own, so that a panic is an answer rather than a promise waited on forever.
        let result = match crate::net_runtime::spawn(work).await {
            Ok(result) => result,
            Err(e) => {
                eprintln!("[catalog] a call panicked: {e}");
                Err(format!("internal error: {e}"))
            }
        };
        answer(id, result);
    });
}

/// The `done` event for the page's call `id`.
fn answer<T: Serialize>(id: f64, result: Result<T, String>) {
    let answer = match result {
        Ok(value) => json!({ "id": id, "ok": true, "value": serde_json::to_value(value).unwrap_or(Value::Null) }),
        Err(error) => json!({ "id": id, "ok": false, "error": error }),
    };
    if let Some(ui) = UI.get() {
        let _ = ui.emit_to("catalog", "done", &answer);
    }
}

/// A TMDB id as the page sends it (a JS number).
fn tmdb_id(value: f64) -> Result<i64, String> {
    (value.is_finite() && value.fract() == 0.0)
        .then_some(value as i64)
        .ok_or_else(|| format!("bad id {value}"))
}

fn parse<T: serde::de::DeserializeOwned>(what: &str, value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|e| format!("{what}: {e}"))
}

/// What the release search is asked: the indexer's address and key, and the title as the metadata
/// service names it. A field the page does not know arrives as null.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseQuery {
    base: String,
    #[serde(default)]
    key: Option<String>,
    title: String,
    #[serde(default)]
    original_title: Option<String>,
    #[serde(default)]
    year: Option<i32>,
    #[serde(default)]
    season: Option<i32>,
}

/// The release already on disk, for `catalog_find_update`. What the page does not know is the
/// empty value: no page, no name, quality 0, which matches nothing.
#[derive(serde::Deserialize)]
struct Known {
    #[serde(default)]
    url: Option<String>,
    hash: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    quality: Option<i64>,
}

#[derive(Default)]
pub struct CatalogModule;

#[skathi::module(events(done = Value))]
impl CatalogModule {
    /// The remote configuration (`catalog.json` beside the update feed). Never fails: every failure
    /// is the empty configuration.
    pub fn catalog_config(&self, id: f64, url: String) {
        job(id, async move { Ok(catalog::catalog_config(url).await) });
    }

    /// Whether the metadata proxy answers.
    pub fn catalog_ready(&self, id: f64, proxy: String) {
        job(id, async move { Ok(catalog::catalog_ready(proxy).await) });
    }

    pub fn catalog_trending(&self, id: f64, proxy: String, locale: String) {
        job(id, catalog::catalog_trending(proxy, locale));
    }

    pub fn catalog_search(&self, id: f64, proxy: String, query: String, locale: String) {
        job(id, catalog::catalog_search(proxy, query, locale));
    }

    /// `kind`: `movie` or `tv`; `tmdb`: the title's id there.
    pub fn catalog_details(&self, id: f64, proxy: String, kind: String, tmdb: f64, locale: String) {
        job(id, async move { catalog::catalog_details(proxy, kind, tmdb_id(tmdb)?, locale).await });
    }

    /// `query`: `{base, key, title, originalTitle, year, season}` (`ReleaseQuery`).
    pub fn catalog_releases(&self, id: f64, query: Value) {
        job(id, async move {
            let q: ReleaseQuery = parse("query", query)?;
            catalog::catalog_releases(q.base, q.key, q.title, q.original_title.unwrap_or_default(), q.year, q.season)
                .await
        });
    }

    /// A newer upload of a release already on disk, or null. `known`: `{url, hash, name, quality}`
    /// (`Known`) of the one on disk.
    pub fn catalog_find_update(&self, id: f64, query: Value, known: Value) {
        job(id, async move {
            let q: ReleaseQuery = parse("query", query)?;
            let k: Known = parse("known", known)?;
            catalog::catalog_find_update(
                q.base,
                q.key,
                q.title,
                q.original_title.unwrap_or_default(),
                q.year,
                q.season,
                k.url.unwrap_or_default(),
                k.hash,
                k.name.unwrap_or_default(),
                k.quality.unwrap_or(0),
            )
            .await
        });
    }

    /// A release's `.torrent` link, fetched: `{magnet}` when the server redirected to one, or
    /// `{info_hash, name}` with the metadata cached where adding the torrent looks first.
    pub fn catalog_torrent(&self, id: f64, url: String) {
        job(id, catalog::catalog_torrent(url));
    }

    /// The announcement feed's verified copy on disk, without a request: `{serial, base, entries,
    /// devOrigin, refused}` with the entries for this player. `version` is the payload's.
    pub fn announce_cached(&self, id: f64, version: String) {
        job(id, crate::announce::cached(version));
    }

    /// The announcement feed read from the host, verified and kept; the same answer. The page calls
    /// it only while "News and invitations" is on.
    pub fn announce_fetch(&self, id: f64, version: String) {
        job(id, crate::announce::fetch_now(version));
    }

    /// An image, a poster or a subtitle file an entry names, from the allowed hosts only and checked
    /// against `sha256` when given: base64 of its bytes.
    pub fn announce_media(&self, id: f64, url: String, sha256: Option<String>) {
        job(id, crate::announce::media(url, sha256));
    }

    /// A problem report or a feature request, sent to the player's own intake (`feedback.rs`):
    /// `body` is the JSON the page built from what the viewer read and pressed Send on. Here for
    /// the same reason as the rest: a request to a server, answered by `done` with `{id}`.
    ///
    /// Not on the network runtime the rest of this module shares with casting and the torrent
    /// session: a thread and a runtime of its own, so that nothing busy there can hold a report — or
    /// the timeout that bounds it — and the viewer's Send is answered whatever else is running. A
    /// panic is answered too; the page bounds the wait as well (`host/catalog.ts`).
    pub fn feedback_send(&self, id: f64, body: String) {
        let spawned = std::thread::Builder::new().name("fp-feedback".into()).spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|e| e.to_string())
                    .and_then(|rt| rt.block_on(crate::feedback::send(body)))
            }))
            .unwrap_or_else(|_| {
                eprintln!("[feedback] not sent: the sending thread panicked");
                Err("internal error".into())
            });
            answer(id, result);
        });
        if let Err(e) = spawned {
            eprintln!("[feedback] not sent: no thread to send on: {e}");
            answer::<()>(id, Err("internal error".into()));
        }
    }
}
