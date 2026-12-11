//! `native:torrents`: the torrent session and the release feeds, on both platforms, as version 1 has
//! them (`torrent/`, `torrent_storage.rs`, `feed.rs`, `upnp.rs`, `net_route.rs`).
//!
//! **Every call is started and answered by an event**, the way `native:cast` answers what waits on a
//! television: the function takes a number and returns at once, the work runs on the network runtime
//! (`net_runtime.rs`), and the answer comes back as the `done` event, `{id, ok, value | error}`.
//! `host/torrents.ts` turns the pair into a promise. The one plain call is `torrent_keep`, which
//! answers nothing and only replaces a set; for the rest there is nothing to answer without waiting:
//! - the session's state sits behind an *async* lock that an add holds while it awaits librqbit, so
//!   even the status of a playing torrent can wait for a moment that is not the page's to spend;
//! - adding waits on the swarm (a magnet's metadata: up to the resolve timeout), the feeds and the
//!   port check on the network;
//! - the storage list, deleting and the folder setting touch the disk, and a chosen folder can be on a
//!   drive that has gone to sleep or a share that no longer answers.
//!
//! What only walks the disk runs on tokio's blocking pool (`spawn_blocking`), so neither the page's
//! thread nor one of Skathi's four workers (which the storyboard's decoding uses) is ever held.
//! An answer is dropped while no page listens (a reload): the page that asked is gone with its promise.
use std::future::Future;
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::{json, Value};

use crate::torrent;

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

fn emit<T: Serialize>(event: &str, data: &T) {
    if let Some(ui) = UI.get() {
        let _ = ui.emit_to("torrents", event, data);
    }
}

/// Run `work` on the network runtime and answer the page's call `id` with the `done` event.
fn job<T, F>(id: f64, work: F)
where
    T: Serialize + Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        // The work is a task of its own so that a panic in it (librqbit has `expect`s on metadata a
        // magnet still resolving lacks) is an answer rather than a promise the page waits on forever.
        let answer = match crate::net_runtime::spawn(work).await {
            Ok(Ok(value)) => json!({ "id": id, "ok": true, "value": serde_json::to_value(value).unwrap_or(Value::Null) }),
            Ok(Err(error)) => json!({ "id": id, "ok": false, "error": error }),
            Err(e) => {
                eprintln!("[torrent] a call panicked: {e}");
                json!({ "id": id, "ok": false, "error": format!("internal error: {e}") })
            }
        };
        emit("done", &answer);
    });
}

/// `work` on the blocking pool: a walk of the disk.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    crate::net_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

fn parse<T: serde::de::DeserializeOwned>(what: &str, value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|e| format!("{what}: {e}"))
}

/// A file's index as the page sends it (a JS number).
fn index(value: f64) -> Result<usize, String> {
    (value.is_finite() && value >= 0.0 && value.fract() == 0.0)
        .then_some(value as usize)
        .ok_or_else(|| format!("bad file index {value}"))
}

/// Raise the open-file limit before anything in this process can spend it (version 1's
/// `raise_fd_limit`, CLAUDE.md gotcha 16).
///
/// **launchd hands a GUI application a soft `RLIMIT_NOFILE` of 256**, and librqbit holds one open
/// descriptor per file of every torrent in its session (a Blu-ray release is 79 by itself) beside the
/// peer sockets and mpv's connections to the loopback stream server. Running out is not a visible
/// failure: a cold `AudioComponentInstanceNew` answers -1 and `VTIsHardwareDecodeSupported` answers 0
/// while the table is full, and **both verdicts are cached for the life of the process**, so one
/// moment at the ceiling costs the session its audio clock and its hardware decoding. librqbit ships
/// the helper and its own CLI calls it; embedding the library means inheriting the obligation.
/// `torrent_storage.rs` is the other half: it opens a torrent's files lazily under a budget.
#[cfg(unix)]
pub fn raise_fd_limit() {
    match librqbit::try_increase_nofile_limit() {
        Ok(limit) => eprintln!("[startup] open-file limit: {limit}"),
        // Not fatal: the player still runs, it is the torrent session that will be living dangerously.
        Err(e) => eprintln!("[startup] could not raise the open-file limit: {e:#}"),
    }
}

/// Nothing to raise on Windows. A file or a socket is a kernel handle, of which a process may hold
/// millions; `std::fs` and librqbit never go through the C runtime's stdio table (the 512 that
/// `_setmaxstdio` moves); and `rlimit`, under librqbit's helper, answers there with the number it was
/// asked for without making a call, which logged as "open-file limit: 1048576" reads like a
/// measurement of something that does not exist.
#[cfg(not(unix))]
pub fn raise_fd_limit() {}

#[derive(Default)]
pub struct TorrentModule;

#[skathi::module(events(done = Value))]
impl TorrentModule {
    // ---- Adding, and the file being played.

    /// `prefs`: `{seeding, portForward, proxy, encryption, route}` (`SessionPrefs`). Answers `TorrentInfo`.
    pub fn torrent_add(&self, id: f64, source: String, prefs: Value) {
        job(id, async move { torrent::torrent_add(source, parse("prefs", prefs)?).await });
    }

    pub fn torrent_status(&self, id: f64, info_hash: String, file: f64) {
        job(id, async move { torrent::torrent_status(info_hash, index(file)?).await });
    }

    /// The buffer map: `[start, end]` fractions of the file that are on disk.
    pub fn torrent_buffered(&self, id: f64, info_hash: String, file: f64) {
        job(id, async move { torrent::torrent_buffered(info_hash, index(file)?).await });
    }

    pub fn torrent_local_path(&self, id: f64, info_hash: String, file: f64) {
        job(id, async move { torrent::torrent_local_path(info_hash, index(file)?).await });
    }

    /// The torrent's folder, existing or about to be: what a cast asks whether it is private.
    pub fn torrent_folder(&self, id: f64, info_hash: String) {
        job(id, async move { blocking(move || torrent::torrent_folder(info_hash)).await });
    }

    /// The file on disk without the session (the start screen's poster).
    pub fn torrent_offline_file(&self, id: f64, info_hash: String, file: f64) {
        job(id, async move {
            let file = index(file)?;
            blocking(move || Ok(torrent::torrent_offline_file(info_hash, file))).await
        });
    }

    /// The audio and subtitle streams of one of its files, read from the file's head (and tail) through
    /// the loopback server: the catalog's "Tracks" (`torrent/tracks.rs`). The page holds the torrent
    /// while this runs, so the reads are served; it waits on the swarm, hence a job.
    pub fn torrent_probe(&self, id: f64, url: String) {
        job(id, async move {
            let port = torrent::stream_port().await.ok_or("not a torrent stream")?;
            blocking(move || torrent::probe_tracks(&url, port)).await
        });
    }

    pub fn torrent_prefetch(&self, id: f64, info_hash: String, file: f64) {
        job(id, async move { torrent::torrent_prefetch(info_hash, index(file)?).await });
    }

    pub fn torrent_release(&self, id: f64, info_hash: String) {
        job(id, async move { torrent::torrent_release(info_hash).await });
    }

    /// The info hashes the page has open, said whole; what keeps the session up. The one plain call
    /// here, and that is the point of it: it only replaces a set behind a lock, so it is answered at
    /// once and in the order the page makes it, which two jobs would not be.
    /// `playing` and `file` are mpv's current file: its info hash (empty for none) and its index.
    pub fn torrent_keep(&self, info_hashes: Vec<String>, playing: String, file: f64) {
        let playing = match (playing.is_empty(), index(file)) {
            (false, Ok(file)) => Some((playing, file)),
            _ => None,
        };
        torrent::torrent_keep(info_hashes, playing);
    }

    /// A re-upload replaces a torrent: the data moves to the new hash's folder.
    pub fn torrent_relocate(&self, id: f64, old_hash: String, new_hash: String) {
        job(id, async move { torrent::torrent_relocate(old_hash, new_hash).await });
    }

    // ---- What is on disk.

    pub fn torrent_list(&self, id: f64) {
        job(id, async move { blocking(torrent::torrent_list_blocking).await });
    }

    /// Answers the bytes freed.
    pub fn torrent_forget(&self, id: f64, path: String) {
        job(id, async move { torrent::torrent_forget(path).await });
    }

    /// Answers the bytes freed.
    pub fn torrent_forget_files(&self, id: f64, path: String, names: Vec<String>) {
        job(id, async move { torrent::torrent_forget_files(path, names).await });
    }

    /// Answers the bytes freed.
    pub fn torrent_clear_cache(&self, id: f64) {
        job(id, async move { blocking(torrent::torrent_clear_cache_blocking).await });
    }

    /// Answers `[path, isDefault]`.
    pub fn torrent_dir(&self, id: f64) {
        job(id, async move { blocking(torrent::torrent_dir).await });
    }

    /// `path`: the new root, or null for the default.
    pub fn torrent_set_dir(&self, id: f64, path: Option<String>) {
        job(id, async move { blocking(move || torrent::torrent_set_dir(path)).await });
    }

    // ---- The preferences baked into the session; each answers whether a live session was torn down.

    pub fn torrent_set_seeding(&self, id: f64, seeding: bool) {
        job(id, async move { torrent::torrent_set_seeding(seeding).await });
    }

    pub fn torrent_set_port_forward(&self, id: f64, on: bool) {
        job(id, async move { torrent::torrent_set_port_forward(on).await });
    }

    pub fn torrent_set_proxy(&self, id: f64, url: String) {
        job(id, async move { torrent::torrent_set_proxy(url).await });
    }

    pub fn torrent_set_encryption(&self, id: f64, mode: Value) {
        job(id, async move { torrent::torrent_set_encryption(parse("mode", mode)?).await });
    }

    pub fn torrent_set_route(&self, id: f64, route: Value) {
        job(id, async move { torrent::torrent_set_route(parse("route", route)?).await });
    }

    /// What the router says about the BitTorrent port (`upnp.rs`).
    pub fn torrent_port_status(&self, id: f64, on: bool) {
        job(id, async move { torrent::torrent_port_status(on).await });
    }

    /// The interfaces the swarm may leave by, and where the system route goes (`net_route.rs`).
    pub fn net_interfaces(&self, id: f64) {
        job(id, async move { Ok::<_, String>(crate::net_route::net_interfaces().await) });
    }

    // ---- Release feeds.

    /// `proxy`: the torrent settings' SOCKS5 proxy, or empty.
    pub fn feed_read(&self, id: f64, url: String, proxy: String) {
        job(id, async move { crate::feed::feed_read(url, proxy).await });
    }

    /// An item's `.torrent` fetched into the metadata cache; answers `{info_hash, name}`.
    pub fn feed_torrent(&self, id: f64, url: String, proxy: String) {
        job(id, async move { crate::feed::feed_torrent(url, proxy).await });
    }
}
