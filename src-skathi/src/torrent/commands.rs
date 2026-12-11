// ---- Commands --------------------------------------------------------------
//
// Version 1's Tauri commands, as plain functions over the one service of the
// process. `torrent_module.rs` decides how each is answered (on the network
// runtime, never on the page's thread or a Skathi worker).

use std::sync::{Arc, OnceLock};

use super::dirs::{find_folder, folder_for, is_info_hash, meta_path, Dirs};
use super::session::{Encryption, SessionPrefs};
use super::storage::{clear_all, file_disk_size};
use super::{LocalFile, TorrentInfo, TorrentOnDisk, TorrentService, TorrentStatus};

/// The process's torrent service: built empty on first use, and the session in
/// it is still lazy (`ensure_session`), so asking for this costs nothing.
pub fn service() -> &'static Arc<TorrentService> {
    static SERVICE: OnceLock<Arc<TorrentService>> = OnceLock::new();
    SERVICE.get_or_init(|| Arc::new(TorrentService::default()))
}

/// The loopback stream server's port, or `None` while it is not running: the one port a torrent
/// file's URL may name (`tracks::probe_tracks`).
pub async fn stream_port() -> Option<u16> {
    let port = service().inner.lock().await.port;
    (port != 0).then_some(port)
}

pub async fn torrent_add(
    source: String,
    prefs: SessionPrefs,
) -> Result<TorrentInfo, String> {
    let dirs = TorrentService::download_dir()?;
    service().clone().add(&dirs, source, &prefs).await
}

/// Returns true if a running session had to be torn down to apply this — the
/// frontend turns that into "the current torrent stopped", since it did.
pub async fn torrent_set_seeding(
    seeding: bool,
) -> Result<bool, String> {
    Ok(service().set_seeding(seeding).await)
}

/// Returns true if a running session had to be torn down — see `set_port_forward`.
pub async fn torrent_set_port_forward(
    on: bool,
) -> Result<bool, String> {
    Ok(service().set_port_forward(on).await)
}

/// Returns true if a running session had to be torn down — see `set_proxy`.
pub async fn torrent_set_proxy(
    url: String,
) -> Result<bool, String> {
    Ok(service().set_proxy(url).await)
}

/// Returns true if a running session had to be torn down — see `set_encryption`.
pub async fn torrent_set_encryption(
    mode: Encryption,
) -> Result<bool, String> {
    Ok(service().set_encryption(mode).await)
}

/// Returns true if a running session had to be torn down — see `set_route`.
pub async fn torrent_set_route(
    route: crate::net_route::Route,
) -> Result<bool, String> {
    Ok(service().set_route(route).await)
}

/// What the router says about the BitTorrent port.
///
/// Asked rather than assumed: librqbit's forwarder is fire-and-forget, so
/// "the switch is on" says nothing about whether a packet ever reached the
/// router — and on a router with UPnP disabled, which is common, it never does.
pub async fn torrent_port_status(
    on: bool,
) -> Result<crate::upnp::PortStatus, String> {
    if !on {
        return Ok(crate::upnp::PortStatus {
            state: "off".into(),
            ..Default::default()
        });
    }
    let port = service().listen_port().await;
    if port == 0 {
        // Nothing is mapped and nothing failed: the session that would ask for
        // a mapping is built on the first torrent, and there has not been one.
        return Ok(crate::upnp::PortStatus {
            state: "no_session".into(),
            ..Default::default()
        });
    }
    Ok(crate::upnp::check(port).await)
}

pub async fn torrent_status(
    info_hash: String,
    index: usize,
) -> Result<TorrentStatus, String> {
    Ok(service().status(&info_hash, index).await)
}

pub async fn torrent_buffered(
    info_hash: String,
    index: usize,
) -> Result<Vec<(f64, f64)>, String> {
    Ok(service().buffered(&info_hash, index).await)
}

pub async fn torrent_local_path(
    info_hash: String,
    index: usize,
) -> Result<Option<LocalFile>, String> {
    let dirs = TorrentService::download_dir()?;
    Ok(service().local_path(&dirs, &info_hash, index).await)
}

pub async fn torrent_prefetch(
    info_hash: String,
    index: usize,
) -> Result<(), String> {
    service().prefetch(&info_hash, index).await
}

pub async fn torrent_release(
    info_hash: String,
) -> Result<(), String> {
    service().release(&info_hash).await;
    Ok(())
}

/// The torrents the page has open, by info hash: what keeps the session up
/// (`TorrentService::keep`); `playing` is mpv's current file (info hash and
/// file index), `None` for none.
pub fn torrent_keep(info_hashes: Vec<String>, playing: Option<(String, usize)>) {
    let playing = playing.map(|(h, i)| (h.to_ascii_lowercase(), i));
    service().keep(info_hashes.into_iter().map(|h| h.to_ascii_lowercase()).collect(), playing);
}

/// Blocking: it measures every folder (`torrent_module.rs` runs it on the blocking pool).
pub fn torrent_list_blocking() -> Result<Vec<TorrentOnDisk>, String> {
    let dirs = TorrentService::download_dir()?;
    Ok(service().list(&dirs))
}

pub async fn torrent_relocate(
    old_hash: String,
    new_hash: String,
) -> Result<(), String> {
    let dirs = TorrentService::download_dir()?;
    service().relocate(&dirs, &old_hash, &new_hash).await
}

pub async fn torrent_forget(
    path: String,
) -> Result<u64, String> {
    let dirs = TorrentService::download_dir()?;
    service().forget(&dirs, &path).await
}

/// Delete everything the torrent cache holds.
///
/// Streaming writes the pieces to disk, so a few films fill a cache directory
/// the viewer never chose to fill. Offered next to the thumbnail cache in
/// settings, for the same reason.
///
/// **This used to delete every entry in the directory, files included**, which
/// was exactly right while that directory was ours alone and is a way to erase
/// somebody's film library the moment they can point it at one. It now removes
/// only what `is_ours` vouches for: a torrent folder we created, in a root we
/// know. Loose files are swept in `state` and nowhere else — in the cache
/// directory a stray file is our own leftover, and in a chosen root it is
/// theirs.
/// Blocking: a walk and a delete of the whole cache (run on the blocking pool).
pub fn torrent_clear_cache_blocking() -> Result<u64, String> {
    Ok(clear_all(&TorrentService::download_dir()?))
}

/// Delete some episodes of a torrent and keep the rest.
pub async fn torrent_forget_files(
    path: String,
    names: Vec<String>,
) -> Result<u64, String> {
    let dirs = TorrentService::download_dir()?;
    service().forget_files(&dirs, &path, &names).await
}

/// Where new torrents go. `null` puts them back in the cache directory.
///
/// The previous root is remembered rather than forgotten, so a season
/// downloaded before the change stays findable and deletable — nothing is
/// moved by choosing a new one.
pub fn torrent_set_dir(path: Option<String>) -> Result<(), String> {
    Dirs::set_root(path.as_deref())
}

/// The current root and whether it is the default, for the settings row.
pub fn torrent_dir() -> Result<(String, bool), String> {
    let dirs = Dirs::load()?;
    let default = dirs.root == dirs.state;
    Ok((dirs.root.to_string_lossy().into_owned(), default))
}

/// The folder a torrent's data lies in, when there is one on disk.
///
/// Asked only whether that folder is private (an excluded folder in the watch
/// history's settings), never read from or served: the loopback URL mpv holds
/// names no folder, and `torrent_local_path` answers nothing until the file is
/// on disk, which for a torrent still starting is exactly when a cast and the
/// system's Now Playing are about to be told its title. The folder is found in
/// whichever root it lies in (the viewer can change the root, and data stays
/// where it was written).
///
/// **Only a folder that exists is answered, never the one `add` would create.**
/// A guess is wrong in the two cases that matter: a torrent added from a
/// `.torrent` address has no hash until it is added, so librqbit wrote it under
/// its own name in the state directory, and a root that went missing (or whose
/// record could not be read) is no longer searched. Either way the guess names
/// the current root, which may be public while the data is not. `None` is
/// "not known", and the page treats that as private.
pub fn torrent_folder(info_hash: String) -> Result<Option<String>, String> {
    let dirs = TorrentService::download_dir()?;
    Ok(torrent_folder_in(&dirs, &info_hash))
}

pub(super) fn torrent_folder_in(dirs: &Dirs, info_hash: &str) -> Option<String> {
    if !is_info_hash(info_hash) {
        return None;
    }
    find_folder(&dirs.roots, info_hash).map(|f| f.to_string_lossy().into_owned())
}

/// The file of a torrent as it sits on disk, **without loading the session**.
///
/// The start screen needs this and only this: a path it can decode a poster
/// from, for a card whose entry is a `torrent:` id. Going through
/// `torrent_local_path` would mean adding the torrent — a DHT-joining,
/// peer-connecting session — to draw a thumbnail, which is the opposite of the
/// rule that nothing opens until it is asked for.
///
/// Everything needed is already on disk: the cached `.torrent` gives the file's
/// relative name and its length, the hash gives the folder, and completeness is
/// the same allocated-blocks measure `torrent_list` uses to report size. An
/// incomplete file is refused rather than returned, because its holes read back
/// as **zeros** — a poster decoded from one is a black rectangle presented as a
/// frame of the film.
pub fn torrent_offline_file(
    info_hash: String,
    index: usize,
) -> Option<LocalFile> {
    if !is_info_hash(&info_hash) {
        return None;
    }
    let hash = info_hash.to_ascii_lowercase();
    let dirs = TorrentService::download_dir().ok()?;
    let meta = meta_path(&dirs.state, &hash);
    let bytes = match std::fs::read(&meta) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("[poster] no cached metadata for {hash}: {e}");
            return None;
        }
    };
    let parsed = match librqbit::torrent_from_bytes(&bytes) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[poster] cached metadata for {hash} unreadable: {e:#}");
            return None;
        }
    };
    // `validate` is what turns the parsed info dict into something that can be
    // walked: it computes the piece lengths, detects the name encoding and
    // refuses a torrent whose file names climb out of their own folder — the
    // same check librqbit runs before it will add one.
    let info = parsed.info.data.validate().ok()?;

    // Single-file torrents have no file list; the torrent itself is the file.
    let f = info.iter_file_details().nth(index)?;
    let rel = f
        .filename
        .iter_components()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(std::path::MAIN_SEPARATOR_STR);
    let length = f.len;
    let path = folder_for(&dirs, &hash, None).join(&rel);
    let Ok(meta) = std::fs::metadata(&path) else {
        eprintln!("[poster] {hash}/{index}: no file at {}", path.display());
        return None;
    };
    if meta.len() != length {
        eprintln!(
            "[poster] {hash}/{index}: {} is {} bytes, torrent says {length}",
            path.display(),
            meta.len()
        );
        return None;
    }
    // On Windows this holds because the storage marks every file sparse before
    // its first write (torrent_storage.rs); a file written without that — by
    // another program, say — is allocated whole and passes as complete, which
    // is why the caller still treats a poster that fails to decode as "no
    // poster yet" rather than as an error.
    let allocated = file_disk_size(&path, &meta);
    let complete = allocated + (length / 64) >= length;
    if !complete {
        eprintln!("[poster] {hash}/{index}: only {allocated} of {length} bytes allocated — incomplete");
    }
    complete.then(|| LocalFile {
        path: path.to_string_lossy().into_owned(),
        complete,
    })
}
