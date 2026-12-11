use super::*;

use std::time::Duration;

use super::dirs::{find_folder, folder_for, meta_path, Dirs};
use super::session::{Encryption, SESSION_DIR};

/// Held by every test that builds a session. `listen_port` probes a port
/// and the session binds it a moment later, so two sessions starting at
/// once both see 42800 free and the second fails with "address already in
/// use" — a race the player never runs (it has one session), but the test
/// harness runs tests on parallel threads and it failed about one run in
/// two. Poisoning is ignored: one failed test must not fail the rest.
fn one_session_at_a_time() -> std::sync::MutexGuard<'static, ()> {
    static SESSION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    SESSION.lock().unwrap_or_else(|e| e.into_inner())
}

/// ROADMAP 21's spike #1, as a test: stand the whole thing up against a real
/// swarm and read bytes out of the middle of the file — which is what a seek
/// is, and the only part of this feature that cannot be reasoned about.
///
/// ```bash
/// FP_TEST_MAGNET=1 cargo test --lib torrent::tests::sintel_smoke -- --nocapture
/// ```
///
/// Off by default: it needs the network, a live swarm and up to a minute,
/// none of which belong in a normal `cargo test`. Sintel is the fixture the
/// BitTorrent world uses for exactly this — a Creative Commons film, kept
/// seeded for testing.
///
/// `FP_TEST_MAGNET` also takes a **real magnet**, and `FP_TEST_FILE_INDEX`
/// picks a file out of it, which turns this into the diagnostic for "is this
/// torrent's file broken or is it us". With `ffprobe` on PATH it also dumps
/// the container's own view of the stream — chapters included, which is the
/// metadata most likely to be wrong in a rip and the hardest to attribute by
/// eye.
///
/// Its sibling `swarm_probe` answers the other half — *why* a torrent is not
/// downloading, which this one can only report as a read that never returns.
#[test]
fn sintel_smoke() {
    let Ok(arg) = std::env::var("FP_TEST_MAGNET") else {
        return;
    };
    let _session = one_session_at_a_time();
    const SINTEL: &str = "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10\
        &dn=Sintel&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce\
        &tr=udp%3A%2F%2Fexplodie.org%3A6969";
    let magnet = if arg == "1" { SINTEL.to_string() } else { arg };

    // The host's network runtime rather than one of our own: `ensure_started` spawns
    // the server with `crate::net_runtime::spawn`, and running the session
    // on a second runtime would test a configuration that never ships.
    crate::net_runtime::block_on(async {
        let dir = std::env::temp_dir().join("frameplayer-torrent-smoke");
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = Dirs::single(dir.clone());
        let service = Arc::new(TorrentService::default());

        // `FP_TEST_MSE=only` is what proves the encryption interoperates
        // with the real world rather than with our own tests: forced, every
        // peer that will not do MSE is dropped, so bytes arriving at all
        // means they arrived over an encrypted stream from somebody else's
        // client. `off` is the control.
        let prefs = SessionPrefs {
            encryption: match std::env::var("FP_TEST_MSE").unwrap_or_default().as_str() {
                "only" => Encryption::Only,
                "off" => Encryption::Off,
                _ => Encryption::On,
            },
            // `FP_TEST_ROUTE=direct` (or an interface name) is how the
            // bypass is checked against a real swarm with a VPN up: bytes
            // arriving means they arrived past the tunnel.
            route: match std::env::var("FP_TEST_ROUTE").unwrap_or_default().as_str() {
                "" => crate::net_route::Route::Auto,
                "direct" => crate::net_route::Route::Direct,
                name => crate::net_route::Route::Iface { name: name.into() },
            },
            ..Default::default()
        };
        let t0 = std::time::Instant::now();
        // Never seeds, matching the shipped default — a test must not
        // quietly upload to strangers.
        let info = service.add(&dirs, magnet, &prefs).await.expect("resolve failed");
        println!("resolved in {:?}: {:?}", t0.elapsed(), info.name);
        for f in &info.files {
            println!("  [{}] {} ({} bytes)\n      {}", f.index, f.path, f.size, f.url);
        }

        let video = match std::env::var("FP_TEST_FILE_INDEX") {
            Ok(i) => {
                let i: usize = i.parse().expect("FP_TEST_FILE_INDEX is not a number");
                info.files
                    .iter()
                    .find(|f| f.index == i)
                    .expect("no such file index")
                    .clone()
            }
            Err(_) => info
                .files
                .iter()
                .max_by_key(|f| f.size)
                .expect("no files")
                .clone(),
        };
        println!("\n--- streaming [{}] {} ---", video.index, video.path);

        // Two reads that between them prove the contract: the tail (what
        // ffmpeg asks for first on an MP4, and the request that has to reach
        // the far end of a file nobody has downloaded) and a chunk from the
        // middle (a cold seek).
        // Clamped to the file: a torrent's small files (Sintel ships ten
        // subtitles of ~1.5 KB) are what make the "already complete" path
        // cheap to exercise, and a fixed 64 KB would simply fail on them.
        let chunk = (64 * 1024u64).min(video.size);
        for (label, range) in [
            ("tail", format!("bytes=-{chunk}")),
            ("middle", {
                let mid = (video.size / 2).min(video.size - chunk);
                format!("bytes={}-{}", mid, mid + chunk - 1)
            }),
        ] {
            let t = std::time::Instant::now();
            let res = reqwest::Client::new()
                .get(&video.url)
                .header("Range", &range)
                .send()
                .await
                .expect("request failed");
            assert_eq!(res.status().as_u16(), 206, "{label}: expected 206");
            let bytes = res.bytes().await.expect("body failed");
            println!("{label} ({range}): {} bytes in {:?}", bytes.len(), t.elapsed());
            assert_eq!(bytes.len() as u64, chunk, "{label}: short read");
        }

        // The folder is the info hash, and `list` is what the start screen
        // reads. Checking both here is what proves the storage UI is looking
        // at the same thing the streaming code wrote.
        let listed = service.list(&dirs);
        println!("\n--- torrent_list ---");
        for row in &listed {
            println!("  {} hash={:?} size={}", row.folder, row.info_hash, row.size);
        }
        assert!(
            listed
                .iter()
                .any(|r| r.info_hash.as_deref() == Some(info.info_hash.as_str())),
            "the streaming torrent is missing from torrent_list"
        );

        let status = service.status(&info.info_hash, video.index).await;
        println!(
            "state={} peers={} down={:.1} KB/s file={}/{}",
            status.state,
            status.peers,
            status.down_bps / 1024.0,
            status.file_done,
            status.file_size
        );

        // **The buffer map, through the same call the seekbar polls**, and
        // asserted rather than printed because this is where a silent wrong
        // answer lives. The bitfield arrives as bits rather than as a
        // number: a bit order that disagreed with the piece index would
        // still produce a plausible list of bands, in the wrong places, and
        // read as a slow swarm rather than as a bug. The two reads above
        // are what make it checkable — the **tail** was fetched, so a
        // correct map has to end at the end of the file, and `file_ranges`
        // clamps the last piece to exactly 1.0.
        let bands = service.buffered(&info.info_hash, video.index).await;
        println!("buffered: {bands:?}");
        assert!(!bands.is_empty(), "nothing buffered after two reads");
        for (s, e) in &bands {
            assert!(
                (0.0..=1.0).contains(s) && (0.0..=1.0).contains(e) && s < e,
                "band out of range: {s}..{e}"
            );
        }
        assert!(
            bands.windows(2).all(|w| w[0].1 < w[1].0),
            "bands are unsorted or touching, which the merge should have joined"
        );
        assert!(
            bands.last().unwrap().1 > 0.999,
            "the tail was read but the map does not reach the end of the file: {bands:?}"
        );

        // What the container itself says, read through the very server mpv
        // uses. This is the half that attributes a complaint: if a chapter
        // list is wrong *here*, it is wrong in the file, because ffprobe and
        // mpv read it with the same libavformat over the same bytes.
        // `FP_TEST_PROBE=all` walks every file instead — which is what
        // answers "which episode of this season is the broken one", a
        // question that cannot be asked of a single file at a time.
        let probe = std::env::var("FP_TEST_PROBE").unwrap_or_default();
        let targets: Vec<&TorrentFile> = match probe.as_str() {
            "" => vec![],
            "all" => info.files.iter().collect(),
            _ => vec![&video],
        };
        for f in targets {
            println!("\n--- ffprobe [{}] {} ---", f.index, f.path);
            let out = std::process::Command::new("ffprobe")
                .args([
                    "-v", "error",
                    "-show_entries",
                    "format=duration,start_time:chapter=start_time,end_time",
                    "-of", "compact=p=1:nk=0",
                    &f.url,
                ])
                .output();
            match out {
                Ok(o) => {
                    print!("{}", String::from_utf8_lossy(&o.stdout));
                    let err = String::from_utf8_lossy(&o.stderr);
                    if !err.trim().is_empty() {
                        println!("stderr: {}", err.trim());
                    }
                }
                Err(e) => println!("ffprobe unavailable: {e}"),
            }
        }
    });
}

/// Watch a swarm for a minute: peers found, peers connected, rate, pieces.
///
/// ```bash
/// FP_TEST_SWARM='magnet:?xt=…' cargo test --lib torrent::tests::swarm_probe -- --nocapture
/// ```
///
/// `sintel_smoke` proves a torrent streams; this one exists for when it does
/// not, because the two things that answer "why" — how many peers the tracker
/// and the DHT actually produced, and how many of them we are talking to —
/// are invisible from a read that simply never returns. A swarm the tracker
/// says has twenty seeders and a client that sits at one connected peer is a
/// different problem from an empty swarm, and they look identical in the UI.
///
/// Off by default and network-bound, like `sintel_smoke`.
#[test]
fn swarm_probe() {
    let Ok(magnet) = std::env::var("FP_TEST_SWARM") else {
        return;
    };
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let dir = std::env::temp_dir().join("frameplayer-swarm-probe");
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = Dirs::single(dir.clone());
        let service = Arc::new(TorrentService::default());

        let info = service
            .add(&dirs, magnet, &SessionPrefs::default())
            .await
            .expect("resolve failed");
        let file = info
            .files
            .iter()
            .max_by_key(|f| f.size)
            .expect("no files")
            .clone();
        println!(
            "{:?}\n  [{}] {} ({} bytes)",
            info.name, file.index, file.path, file.size
        );

        // Started the way playback starts it: one Range request for the head,
        // left running. Selecting the file is the request's own doing.
        let url = file.url.clone();
        crate::net_runtime::spawn(async move {
            match reqwest::Client::new()
                .get(&url)
                .header("Range", "bytes=0-1048575")
                .send()
                .await
            {
                Ok(r) => {
                    let status = r.status();
                    let n = r.bytes().await.map(|b| b.len()).unwrap_or(0);
                    println!("  [read] {status} {n} bytes");
                }
                Err(e) => println!("  [read] failed: {e}"),
            }
        });

        let (session, handle) = {
            let inner = service.inner.lock().await;
            (
                inner.session.clone().unwrap(),
                inner.torrents[&info.info_hash].handle.clone(),
            )
        };
        let api = librqbit::Api::new(session, None);
        let id = librqbit::api::TorrentIdOrHash::Id(handle.id());

        for i in 0..60 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let s = service.status(&info.info_hash, file.index).await;
            let bands = service.buffered(&info.info_hash, file.index).await;
            let agg = handle
                .stats()
                .live
                .map(|l| {
                    let p = l.snapshot.peer_stats;
                    format!(
                        "queued={} connecting={} live={} dead={} not_needed={}",
                        p.queued, p.connecting, p.live, p.dead, p.not_needed
                    )
                })
                .unwrap_or_default();
            println!(
                "{i:>3}s state={:<12} seen={:<4} down={:>8.1} KB/s file={}/{} bands={} {agg} err={:?}",
                s.state,
                s.peers_seen,
                s.down_bps / 1024.0,
                s.file_done,
                s.file_size,
                bands.len(),
                s.error
            );
        }

        // Per-peer counters: which of the seen peers were tried, how often
        // they errored, and whether any chunk ever arrived from them.
        // `PeerStatsFilter` is not exported, but it is `Deserialize` and
        // the call site pins the type — so it is built from JSON rather than
        // named. The alternative is no per-peer view at all.
        let filter = serde_json::from_str(r#"{"state":"All"}"#).unwrap();
        if let Ok(snap) = api.api_peer_stats(id, filter) {
            println!("\n--- per peer ---");
            for (addr, st) in &snap.peers {
                let c = &st.counters;
                println!(
                    "  {addr:<24} {:<12} attempts={} conns={} errors={} chunks={} bytes={}",
                    st.state,
                    c.connection_attempts,
                    c.connections,
                    c.errors,
                    c.fetched_chunks,
                    c.fetched_bytes
                );
            }
        }
    });
}

/// **Opening a torrent must not cost the weight of the torrent.**
///
/// librqbit stretches every file to its full length at initialization
/// unless told which ones are wanted, and on NTFS — where a file is not
/// sparse unless somebody asks — that allocation is real: a season occupied
/// all of itself while two episodes had been fetched. `only_files:
/// Some(vec![])` at `add` is what prevents it, and this is the assertion
/// that fails if anybody removes it.
///
/// Length rather than allocated blocks, deliberately: `set_len` is what the
/// change is about, and a length is the same fact on every filesystem,
/// while blocks are free on APFS and would make this pass on the platform
/// that never had the problem.
#[test]
fn an_unopened_torrent_allocates_nothing() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-prealloc-torrent");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();

        let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("ep1.mkv"), &payload).unwrap();
        std::fs::write(stage.join("ep2.mkv"), &payload).unwrap();

        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("season"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();

        // The metadata is cached, so nothing has to be resolved; the data is
        // thrown away, so this is a torrent nobody has downloaded yet.
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        std::fs::remove_dir_all(&stage).unwrap();

        let service = Arc::new(TorrentService::default());
        let info = service
            .add(&Dirs::single(base.clone()), format!("magnet:?xt=urn:btih:{hash}"), &SessionPrefs::default())
            .await
            .expect("add failed");
        assert_eq!(info.files.len(), 2);

        // **`add` returns while the torrent is still `Initializing`**, and
        // the preallocation this test is about happens at the *end* of that
        // phase — so checking the files straight after `add` finds them
        // zero-length whatever `only_files` says, and the test passes
        // without the code it exists to pin. (Established by removing the
        // fix and watching it stay green.) Waiting is the whole assertion.
        let handle = {
            let inner = service.inner.lock().await;
            inner.torrents[&info.info_hash].handle.clone()
        };
        service.wait_ready(&handle).await.expect("never initialized");

        for file in &info.files {
            let path = folder_for(&Dirs::single(base.clone()), &hash, None).join(&file.path);
            let meta = std::fs::metadata(&path)
                .unwrap_or_else(|e| panic!("no file at {}: {e}", path.display()));
            assert_eq!(
                meta.len(),
                0,
                "{} was preallocated to {} bytes — only_files is not empty at add",
                file.path,
                meta.len()
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// **A file already on disk is served without touching the swarm**, proved
/// offline: a torrent built here from a local file, its metadata put in the
/// cache, and the data already sitting in the folder the info hash names.
///
/// Runs in a normal `cargo test` precisely because it needs no network —
/// which is the point. The two claims it pins down are the ones that make a
/// rewatch instant, and both are easy to break by reordering `select`:
/// nothing is downloaded (the torrent never leaves `paused`, so no peer is
/// ever contacted) and the bytes served are the right ones.
#[test]
fn complete_file_needs_no_swarm() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-offline-torrent");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();

        // Deterministic, and larger than one piece so the read spans a few.
        let payload: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();

        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("offline"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();

        // Put the data where `add` will look for it, and the metadata where
        // the cache lives — together these stand in for "watched yesterday".
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();

        let service = Arc::new(TorrentService::default());
        // A magnet with no trackers: if anything reached for the network,
        // there is nowhere for it to go and this would hang rather than pass.
        let info = service
            .add(&Dirs::single(base.clone()), format!("magnet:?xt=urn:btih:{hash}"), &SessionPrefs::default())
            .await
            .expect("add failed");
        assert_eq!(info.files.len(), 1);

        let file = &info.files[0];
        let res = reqwest::Client::new()
            .get(&file.url)
            .header("Range", "bytes=100000-100999")
            .send()
            .await
            .expect("request failed");
        assert_eq!(res.status().as_u16(), 206);
        let body = res.bytes().await.unwrap();
        assert_eq!(
            &body[..],
            &payload[100_000..101_000],
            "served the wrong bytes"
        );

        // A complete file is an ordinary file on disk, which is what makes
        // seekbar previews possible for a torrent at all.
        let local = service
            .local_path(&Dirs::single(base.clone()), &info.info_hash, file.index)
            .await
            .expect("local_path found nothing");
        // **Staged under the old layout and found under the new one.** The
        // folder went in as a bare info hash — which is what a season
        // downloaded by an earlier build looks like — and `add` renamed it
        // the moment it could read the torrent's name. So this asserts the
        // migration as well as the lookup, and it is spelled out rather
        // than resolved with `folder_for`, which would agree with whatever
        // the code did.
        assert_eq!(
            local.path,
            base.join(format!("offline [{hash}]"))
                .join("clip.mkv")
                .to_string_lossy()
        );
        assert!(local.complete, "a fully seeded file reported incomplete");

        // The load-bearing assertion: still paused, so `select` never
        // unpaused it and no peer was ever contacted for a file we had.
        let status = service.status(&info.info_hash, file.index).await;
        assert_eq!(status.state, "paused", "a complete file started the swarm");
        assert_eq!(status.peers, 0);
        assert_eq!(status.file_done, payload.len() as u64);

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// **A restored torrent must come back still, and must not be re-hashed.**
///
/// Both halves of enabling `fastresume`, pinned offline. The first is the
/// one risk persistence carries: measured, a torrent that was *live* when
/// the session ended is restored live and would start talking to peers for
/// something nobody asked to watch. The second is the whole reason for it —
/// without the resume data librqbit re-verifies the entire torrent on every
/// open, holes included.
#[test]
fn restored_torrents_start_paused() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-resume-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        let payload: Vec<u8> = (0..2_000_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("resume"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");

        // First run: just add it, so the store is seeded.
        let first = Arc::new(TorrentService::default());
        let info = first.add(&Dirs::single(base.clone()), magnet.clone(), &SessionPrefs::default()).await.unwrap();
        first.shutdown_session().await;

        // Then say it was RUNNING when the app closed. Writing that into the
        // store is stricter than trying to get a torrent live offline, and
        // it is the state that matters: librqbit honours the flag, so
        // without `pause_restored` this comes back live and starts talking
        // to peers for something nobody asked to watch.
        let store = base.join(SESSION_DIR);
        let mut patched = false;
        for entry in std::fs::read_dir(&store).unwrap().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            if text.contains("\"is_paused\":true") {
                std::fs::write(&path, text.replace("\"is_paused\":true", "\"is_paused\":false"))
                    .unwrap();
                patched = true;
            }
        }
        assert!(patched, "the session store did not record a paused flag");

        // Second run: a fresh service over the same store.
        let second = Arc::new(TorrentService::default());
        second.add(&Dirs::single(base.clone()), magnet, &SessionPrefs::default()).await.unwrap();
        let status = second.status(&info.info_hash, 0).await;
        assert_eq!(
            status.state, "paused",
            "a torrent recorded as running came back running"
        );
        assert_eq!(status.peers, 0);
        // And the resume data survived, so it knows it holds the file
        // without having hashed a byte of it this time.
        assert_eq!(status.file_done, payload.len() as u64);
        second.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A deleted torrent must not come back — and it did, once per restart.
///
/// The whole failure in one test, offline: seed the store by adding a
/// torrent, delete its data the way `forget` does when there is no session
/// to delete from, then build another session over the same store. Without
/// `prune_orphaned_store` the restore recreates the folder and every file in
/// it, which the start screen then lists as a nameless zero-byte torrent
/// with no magnet — the frontend dropped the magnet when the viewer deleted
/// it, and it is not coming back.
#[test]
fn deleted_torrent_does_not_come_back() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-ghost-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("clip.mkv"), vec![7u8; 300_000]).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("ghost"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");

        // First run: opened once, which is what puts it in the store.
        let first = Arc::new(TorrentService::default());
        first.add(&Dirs::single(base.clone()), magnet.clone(), &SessionPrefs::default()).await.unwrap();
        first.shutdown_session().await;
        let store = base.join(SESSION_DIR).join("session.json");
        assert!(
            std::fs::read_to_string(&store).unwrap().contains(&hash),
            "the store did not record the torrent, so this proves nothing"
        );

        // Deleted from the start screen in a later run, where the session
        // had never been built — so `forget` finds no session and only the
        // directory goes.
        let second = Arc::new(TorrentService::default());
        // By the folder's own name, exactly as the start screen passes it
        // back from `list` — which by now is the readable one, since the
        // open above renamed it.
        let folder = find_folder(std::slice::from_ref(&base), &hash).expect("no folder for the torrent");
        let folder = folder.file_name().unwrap().to_string_lossy().into_owned();
        second.forget(&Dirs::single(base.clone()), &base.join(&folder).to_string_lossy()).await.unwrap();
        assert!(find_folder(std::slice::from_ref(&base), &hash).is_none());
        assert!(!meta.exists(), "the cached metadata outlived the torrent");

        // The next session is where it used to reappear.
        let third = Arc::new(TorrentService::default());
        third.ensure_started(&Dirs::single(base.clone()), &SessionPrefs::default()).await.unwrap();
        assert!(
            find_folder(std::slice::from_ref(&base), &hash).is_none(),
            "the deleted torrent was restored and its folder recreated"
        );
        assert!(
            !std::fs::read_to_string(&store).unwrap().contains(&hash),
            "the deleted torrent is still in the session store"
        );
        assert!(!base.join(SESSION_DIR).join(format!("{hash}.bitv")).exists());
        third.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A torrent on this disk names itself, with no record on our side.
///
/// What the start screen used to show for one it had not opened *itself* was
/// "Unnamed torrent · No link saved", and the row's button was dead — even
/// though the folder is the info hash and the metadata is cached right
/// beside it. That is not a rare state: the record lives in localStorage,
/// which is per webview, while this directory is per identifier, so two
/// builds of the player share the data and not the names.
#[test]
fn disk_names_itself() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-naming-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("clip.mkv"), vec![1u8; 200_000]).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("The Show S01 [1080p]"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();

        let service = Arc::new(TorrentService::default());
        let unnamed = service.list(&Dirs::single(base.clone()));
        assert_eq!(unnamed.len(), 1);
        assert_eq!(
            unnamed[0].name, None,
            "a name was produced with no metadata to produce it from"
        );

        // The cache `add` writes for its own sake — no session, no swarm,
        // and now the row can be read as well as measured.
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let named = service.list(&Dirs::single(base.clone()));
        assert_eq!(named[0].name.as_deref(), Some("The Show S01 [1080p]"));
        assert_eq!(named[0].info_hash.as_deref(), Some(hash.as_str()));

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// The other half: with a session running, deleting takes the torrent out
/// of its store there and then, rather than leaving it for the next start.
///
/// The case is a torrent the session **restored** — which is every torrent
/// on disk that has not been opened yet this run, and therefore the one the
/// old code missed: it looked the hash up in `inner.torrents`, where only
/// `add` puts anything.
#[test]
fn forget_removes_a_restored_torrent_from_the_store() {
    let _session = one_session_at_a_time();
    crate::net_runtime::block_on(async {
        let base = std::env::temp_dir().join("frameplayer-forget-test");
        let _ = std::fs::remove_dir_all(&base);
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        std::fs::write(stage.join("clip.mkv"), vec![3u8; 300_000]).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("forget"),
                piece_length: Some(65536),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        // The metadata cache, so the add resolves from disk and this test
        // needs no swarm.
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();

        let first = Arc::new(TorrentService::default());
        first
            .add(&Dirs::single(base.clone()), format!("magnet:?xt=urn:btih:{hash}"), &SessionPrefs::default())
            .await
            .unwrap();
        first.shutdown_session().await;

        // A later run that opens some other torrent, so the session exists
        // and this one is in it only because it was restored.
        let second = Arc::new(TorrentService::default());
        second.ensure_started(&Dirs::single(base.clone()), &SessionPrefs::default()).await.unwrap();
        let folder = find_folder(std::slice::from_ref(&base), &hash).expect("no folder for the torrent");
        let folder = folder.file_name().unwrap().to_string_lossy().into_owned();
        second.forget(&Dirs::single(base.clone()), &base.join(&folder).to_string_lossy()).await.unwrap();

        let store = base.join(SESSION_DIR).join("session.json");
        assert!(
            !std::fs::read_to_string(&store).unwrap().contains(&hash),
            "a restored torrent was deleted from disk but not from the store"
        );
        second.shutdown_session().await;

        let _ = std::fs::remove_dir_all(&base);
    });
}

/// A torrent's folder is known before any of its files are: a cast asks it
/// whether the download is private (an excluded folder) at the moment the file
/// may not exist yet. Only a folder that is there is answered: a guessed one
/// would name the current root for data written somewhere else.
#[test]
fn torrent_folder_is_the_one_on_disk_or_not_known() {
    use super::commands::torrent_folder_in;
    use std::path::PathBuf;
    const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
    /// Removed when the test ends, a failed assertion included.
    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let base = std::env::temp_dir().join(format!("frameplayer-torrent-folder-{}-{nanos}", std::process::id()));
    // Made here and by nobody else: the guard removes only a directory this run created.
    std::fs::create_dir(&base).unwrap();
    let base = Scratch(base);
    let old = base.0.join("old");
    let root = base.0.join("root");
    let state = base.0.join("state");
    for d in [&old, &root, &state] {
        std::fs::create_dir_all(d).unwrap();
    }
    let dirs = Dirs {
        state: state.clone(),
        root: root.clone(),
        roots: vec![root.clone(), old.clone(), state.clone()],
        unreachable: false,
    };

    // Nothing on disk yet: not known, which the page reads as private. A torrent
    // added without a hash lies under its own name in `state`, not in `root`.
    std::fs::create_dir_all(state.join("Some Film")).unwrap();
    assert_eq!(torrent_folder_in(&dirs, HASH), None);

    // Data written before the root changed stays where it is, and is found
    // there — an excluded old root must not read as the public new one.
    let moved = old.join(format!("Some Film [{}]", HASH.to_ascii_uppercase()));
    std::fs::create_dir_all(&moved).unwrap();
    assert_eq!(PathBuf::from(torrent_folder_in(&dirs, HASH).unwrap()), moved);

    // Not a hash: no folder.
    assert_eq!(torrent_folder_in(&dirs, "../etc"), None);
}

/// **The session goes when the last torrent is let go of, and comes back with
/// the next one.** Offline, against a torrent built on the spot. The decision
/// is made with `idle_check` at moments the test chooses rather than by racing
/// the grace's timer: a torrent the page has open keeps the session; one the
/// page says it has open again overtakes the check scheduled when it was let
/// go of, and a release alone decides nothing; one that leaves the set is
/// paused; once nothing is open it stops — the
/// BitTorrent port, the DHT, the loopback server and its open connections —
/// and the port is free again; the next add builds it all again. The timer
/// itself is checked last, on a service with a short grace.
#[test]
fn an_idle_session_stops_and_comes_back() {
    use std::io::{Read as _, Write as _};
    use std::sync::atomic::Ordering;
    let _session = one_session_at_a_time();
    /// Removed when the test ends, a failed assertion included.
    struct Scratch(std::path::PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let scratch = std::env::temp_dir().join(format!("frameplayer-idle-session-{}-{nanos}", std::process::id()));
    // Made here and by nobody else: the guard removes only a directory this run created.
    std::fs::create_dir(&scratch).unwrap();
    let scratch = Scratch(scratch);
    crate::net_runtime::block_on(async {
        let base = scratch.0.clone();
        let stage = base.join("stage");
        std::fs::create_dir_all(&stage).unwrap();
        let payload: Vec<u8> = (0..100_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(stage.join("clip.mkv"), &payload).unwrap();
        let created = librqbit::create_torrent(
            &stage,
            librqbit::CreateTorrentOptions {
                name: Some("idle"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let hash = created.info_hash().as_string();
        std::fs::rename(&stage, base.join(&hash)).unwrap();
        let meta = meta_path(&base, &hash);
        std::fs::create_dir_all(meta.parent().unwrap()).unwrap();
        std::fs::write(&meta, created.as_bytes().unwrap()).unwrap();
        let magnet = format!("magnet:?xt=urn:btih:{hash}");
        // A second torrent with none of its data here: started, it stays live
        // (offline, nobody to fetch from), which is what pausing is seen on. A
        // complete one pauses itself as soon as it starts.
        let partial_stage = base.join("partial-stage");
        std::fs::create_dir_all(&partial_stage).unwrap();
        std::fs::write(partial_stage.join("other.mkv"), vec![7u8; 100_000]).unwrap();
        let partial = librqbit::create_torrent(
            &partial_stage,
            librqbit::CreateTorrentOptions {
                name: Some("partial"),
                piece_length: Some(32 * 1024),
                trackers: Vec::new(),
            },
            &librqbit::spawn_utils::BlockingSpawner::new(1),
        )
        .await
        .unwrap();
        let partial_hash = partial.info_hash().as_string();
        std::fs::remove_dir_all(&partial_stage).unwrap();
        let partial_meta = meta_path(&base, &partial_hash);
        std::fs::write(&partial_meta, partial.as_bytes().unwrap()).unwrap();
        let partial_magnet = format!("magnet:?xt=urn:btih:{partial_hash}");
        let dirs = Dirs::single(base.clone());
        let epoch = |s: &TorrentService| s.idle_epoch.load(Ordering::SeqCst);
        let open = |hashes: &[&str]| hashes.iter().map(|h| h.to_string()).collect::<HashSet<String>>();

        // A grace no timer reaches while the test runs: every check below is
        // made by hand.
        // Offline: the torrent is started below, and a started torrent asks
        // the DHT for peers.
        let service = Arc::new(TorrentService {
            idle_grace: Duration::from_secs(3600),
            offline: true,
            ..Default::default()
        });
        let info = service.add(&dirs, magnet.clone(), &SessionPrefs::default()).await.unwrap();
        let bt_port = service.listen_port().await;
        assert_ne!(bt_port, 0, "no listener after an add");

        // Open: the check finds it and leaves the session up.
        service.keep(open(&[&info.info_hash]), None);
        assert!(!service.idle_check(epoch(&service)).await, "an open torrent lost its session");

        // Let go of, then reopened before the check that scheduled.
        service.release(&info.info_hash).await;
        service.keep(open(&[]), None);
        let scheduled = epoch(&service);
        let again = service.add(&dirs, magnet.clone(), &SessionPrefs::default()).await.unwrap();
        service.keep(open(&[&again.info_hash]), None);
        assert_eq!(again.files[0].url, info.files[0].url, "a reopen rebuilt the server");
        assert!(!service.idle_check(scheduled).await, "the earlier check outlived the reopen");
        // A late release decides nothing: what is open is what the page says,
        // and an open torrent is not paused by it — seen on the partial one,
        // opened and started the way a stream request starts it.
        let other = service.add(&dirs, partial_magnet, &SessionPrefs::default()).await.unwrap();
        service.keep(open(&[&again.info_hash, &other.info_hash]), Some((other.info_hash.clone(), 0)));
        let handle = service.select(&other.info_hash, 0).await.unwrap();
        assert!(!handle.is_paused(), "selecting a missing file did not start the torrent");
        service.release(&info.info_hash).await;
        service.release(&other.info_hash).await;
        assert!(!handle.is_paused(), "a late release paused an open torrent");
        assert!(!service.idle_check(epoch(&service)).await, "a late release stopped an open torrent");
        // The set's changes in any order, each settled by a reconcile made
        // here (it is idempotent, so the spawned ones change nothing after it):
        // the session ends as the newest set says.
        let other_open = open(&[&again.info_hash, &other.info_hash]);
        let play = Some((other.info_hash.clone(), 0));
        let other_gone = open(&[&again.info_hash]);
        // Let go of: paused.
        service.keep(other_gone.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused(), "a torrent that left the set was not paused");
        // Back in the set but not what mpv plays (the file picker showing it):
        // left paused — its old selection would download behind the picker.
        service.keep(other_open.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused(), "a torrent only the picker holds was started again");
        // Reopened and played after the pause: started again, with no request
        // to do it.
        service.keep(other_open.clone(), play.clone());
        service.reconcile().await;
        assert!(!handle.is_paused(), "a pause that crossed a reopen was left in place");
        // Let go of, reopened and let go of again before any reconcile ran (the
        // interleaving a check-then-unpause got wrong): paused.
        service.keep(other_gone.clone(), None);
        service.keep(other_open.clone(), play.clone());
        service.keep(other_gone.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused(), "a torrent let go of twice was left running");
        // And the reverse: open at the end, running at the end.
        service.keep(other_open.clone(), play.clone());
        service.keep(other_gone.clone(), None);
        service.keep(open(&[&again.info_hash, &other.info_hash]), play.clone());
        service.reconcile().await;
        assert!(!handle.is_paused(), "a torrent open at the end was left paused");
        service.keep(other_gone.clone(), None);
        service.reconcile().await;
        assert!(handle.is_paused());
        // The set changing *while* a reconcile is in progress, forced: the
        // reconcile that reads the reopened set is stopped right after reading
        // it, the torrent is let go of again meanwhile, and only then does the
        // stopped one go on (acting on the set it read: it unpauses). The
        // reconcile the second change spawned runs after it, under the gate,
        // and the session ends as the newest set says: paused.
        let reopened = open(&[&again.info_hash, &other.info_hash]);
        let (reached_tx, reached) = tokio::sync::oneshot::channel();
        let (go, go_rx) = tokio::sync::oneshot::channel();
        let read = Open { keep: reopened.clone(), playing: play.clone() };
        *service.reconcile_hook.lock().unwrap() = Some((read, reached_tx, go_rx));
        service.keep(reopened, play.clone());
        reached.await.expect("no reconcile read the reopened set");
        service.keep(other_gone, None);
        go.send(()).unwrap();
        // Queued behind both under the gate, so it returns after them.
        service.reconcile().await;
        assert!(handle.is_paused(), "a change made during a reconcile was lost");
        // A request for a torrent already let go of (a late prefetch or read):
        // `select` starts it to serve the read, and the reconcile it schedules
        // pauses it again — waited for, not made here, or this would pass
        // without it.
        service.select(&other.info_hash, 0).await.unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !handle.is_paused() && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(handle.is_paused(), "a request left a let-go-of torrent running");
        drop(handle);
        assert_eq!(service.listen_port().await, bt_port);

        // A keep-alive connection opened now, to see it refused after the stop.
        let url = &info.files[0].url;
        let authority = url.trim_start_matches("http://").split('/').next().unwrap().to_string();
        let path = format!("/{}", url.trim_start_matches("http://").split_once('/').unwrap().1);
        let mut kept = std::net::TcpStream::connect(&authority).unwrap();
        kept.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let ask = format!("HEAD {path} HTTP/1.1\r\nHost: {authority}\r\n\r\n");
        // One whole answer to a HEAD: its headers, through the blank line that
        // ends them, however many reads they take — so nothing of it is left to
        // be read as the next answer.
        // The read timeout bounds one read; the deadline bounds the whole answer,
        // so a server trickling bytes cannot hold the test.
        let answer = |kept: &mut std::net::TcpStream| {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let mut got = Vec::new();
            let mut byte = [0u8; 1];
            while !got.ends_with(b"\r\n\r\n") {
                assert!(std::time::Instant::now() < deadline, "the answer did not end in time");
                kept.read_exact(&mut byte).expect("the answer did not end");
                got.push(byte[0]);
            }
            String::from_utf8_lossy(&got).into_owned()
        };
        kept.write_all(ask.as_bytes()).unwrap();
        let first = answer(&mut kept);
        assert!(first.starts_with("HTTP/1.1 200"), "the kept connection was not served: {first}");

        // Closed for good: everything goes.
        service.keep(open(&[]), None);
        assert!(service.idle_check(epoch(&service)).await, "the idle session did not stop");
        {
            let inner = service.inner.lock().await;
            assert!(inner.session.is_none() && inner.port == 0 && inner.torrents.is_empty());
        }
        assert_eq!(service.listen_port().await, 0);
        // The BitTorrent port is let go of, not just forgotten. `Session::stop`
        // ends with a wait for its tasks, the listener among them; how soon the
        // runtime drops the socket after that is the runtime's, hence a deadline.
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while std::net::TcpListener::bind((std::net::Ipv6Addr::UNSPECIFIED, bt_port)).is_err() {
            assert!(std::time::Instant::now() < deadline, "port {bt_port} still bound after the stop");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        // No new connection to the old server…
        assert!(reqwest::Client::new().get(url).send().await.is_err(), "the loopback server outlived the session");

        // The next add builds it all again, and the file streams.
        let back = service.add(&dirs, magnet.clone(), &SessionPrefs::default()).await.unwrap();
        assert_ne!(service.listen_port().await, 0, "no session after the add that followed a stop");
        let body = reqwest::Client::new()
            .get(&back.files[0].url)
            .header("Range", "bytes=1000-1999")
            .send()
            .await
            .expect("request failed")
            .bytes()
            .await
            .unwrap();
        assert_eq!(&body[..], &payload[1000..2000], "served the wrong bytes after a restart");
        // …and the connection kept from before the stop is refused, with the
        // torrent back in a session it could otherwise be served from.
        kept.write_all(ask.as_bytes()).unwrap();
        let second = answer(&mut kept);
        assert!(second.starts_with("HTTP/1.1 503"), "a connection from before the stop was served: {second}");
        service.shutdown_session().await;
        service.stop_server().await;

        // The timer itself, on a grace short enough to wait out.
        let quick = Arc::new(TorrentService {
            idle_grace: Duration::from_millis(100),
            offline: true,
            ..Default::default()
        });
        let info = quick.add(&dirs, magnet, &SessionPrefs::default()).await.unwrap();
        quick.keep(open(&[&info.info_hash]), None);
        quick.keep(open(&[]), None);
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while quick.inner.lock().await.port != 0 {
            assert!(std::time::Instant::now() < deadline, "the grace's timer did not stop the session");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(quick.inner.lock().await.session.is_none());
    });
}

/// **How long a stream waits for its picture**, measured the way mpv reads:
/// one Range request at the start of the largest file, read as fast as data
/// arrives (at most 512 MiB ahead of the playhead), played at
/// `FP_TEST_BENCH_MBIT` (20 Mbit/s), starting with one second in hand and
/// resuming with one second after a stall. `FP_TEST_BENCH_SECS` (60) of
/// that, then a seek to the middle and as long again.
///
/// ```bash
/// FP_TEST_STREAM_BENCH=/path/to/ubuntu.torrent \
///   cargo test --bin frameplayer torrent::tests::stream_bench -- --nocapture
/// ```
///
/// Off by default, like `sintel_smoke`: it needs the network and a live
/// swarm. Every run starts from an empty folder of its own, which it deletes
/// at the end, so runs of two builds can alternate without one inheriting the
/// other's pieces. The last line is one `BENCH` row: the start, what was
/// played in each half, the stall after the seek, and how many of the bytes
/// fetched never became a checked piece — what duplicate requests cost — and
/// what the minute after the seek added to the file past the seek point and
/// before it (`seek_ahead_mib`, `seek_behind_mib`): where the swarm's bytes
/// went once the stream's own window was taken.
/// Time to resolve a magnet is left out: it is the swarm's, not the stream's.
#[test]
fn stream_bench() {
    let Ok(source) = std::env::var("FP_TEST_STREAM_BENCH") else {
        return;
    };
    let env_num = |name: &str, default: f64| -> f64 {
        std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
    };
    let rate = env_num("FP_TEST_BENCH_MBIT", 20.0) * 1_000_000.0 / 8.0; // bytes per second
    let secs = Duration::from_secs_f64(env_num("FP_TEST_BENCH_SECS", 60.0));
    let label = std::env::var("FP_TEST_BENCH_LABEL").unwrap_or_default();
    let _session = one_session_at_a_time();

    /// What one half of the run saw: the start (or resume), what was played,
    /// and how long playback stood still after it had started.
    struct Half {
        start: Option<Duration>,
        played: f64,
        stalled: Duration,
        stalls: u32,
    }

    async fn play(url: &str, offset: u64, rate: f64, secs: Duration) -> Half {
        const AHEAD: u64 = 512 << 20;
        let in_hand = rate; // one second
        let t0 = std::time::Instant::now();
        let mut res = reqwest::Client::new()
            .get(url)
            .header("Range", format!("bytes={offset}-"))
            .send()
            .await
            .expect("request failed");
        assert_eq!(res.status().as_u16(), 206);
        let (mut received, mut playhead) = (0u64, 0f64);
        let mut half = Half { start: None, played: 0.0, stalled: Duration::ZERO, stalls: 0 };
        let mut playing = false;
        let mut stalled_since: Option<std::time::Instant> = None;
        let mut last = t0;
        while t0.elapsed() < secs {
            if received.saturating_sub(playhead as u64) < AHEAD {
                match tokio::time::timeout(Duration::from_millis(20), res.chunk()).await {
                    Ok(Ok(Some(bytes))) => received += bytes.len() as u64,
                    Ok(Ok(None)) => break,
                    Ok(Err(e)) => panic!("body failed: {e}"),
                    Err(_) => {}
                }
            } else {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let now = std::time::Instant::now();
            let dt = now.duration_since(last).as_secs_f64();
            last = now;
            if playing {
                playhead = (playhead + rate * dt).min(received as f64);
                if playhead >= received as f64 {
                    playing = false;
                    half.stalls += 1;
                    stalled_since = Some(now);
                }
            } else if received as f64 - playhead >= in_hand {
                playing = true;
                if half.start.is_none() {
                    half.start = Some(now.duration_since(t0));
                }
                if let Some(s) = stalled_since.take() {
                    half.stalled += now.duration_since(s);
                }
            }
        }
        if let Some(s) = stalled_since {
            half.stalled += s.elapsed();
        }
        half.played = playhead / rate;
        half
    }

    crate::net_runtime::block_on(async {
        let dir = std::env::temp_dir().join(format!(
            "frameplayer-stream-bench-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = Dirs::single(dir.clone());
        let service = Arc::new(TorrentService::default());

        let t = std::time::Instant::now();
        let info = service
            .add(&dirs, source, &SessionPrefs::default())
            .await
            .expect("resolve failed");
        let resolve = t.elapsed();
        let file = info.files.iter().max_by_key(|f| f.size).expect("no files").clone();
        println!("{:?} [{}] {} bytes, resolved in {resolve:.1?}", info.name, file.index, file.size);
        // What the page says once mpv loads the file: without it the service
        // keeps the torrent paused and then lets the idle session go.
        service.keep(
            [info.info_hash.clone()].into_iter().collect(),
            Some((info.info_hash.clone(), file.index)),
        );

        // The file's checked bytes before and after its middle, from the buffer map.
        let halves = |ranges: Vec<(f64, f64)>| -> (f64, f64) {
            let size = file.size as f64;
            ranges.iter().fold((0.0, 0.0), |(behind, ahead), &(s, e)| {
                (behind + (e.min(0.5) - s).max(0.0) * size, ahead + (e - s.max(0.5)).max(0.0) * size)
            })
        };

        let first = play(&file.url, 0, rate, secs).await;
        let at_seek = halves(service.buffered(&info.info_hash, file.index).await);
        let second = play(&file.url, file.size / 2, rate, secs).await;
        let after = halves(service.buffered(&info.info_hash, file.index).await);
        // What the minute after the seek brought: past the seek point (what the viewer goes on
        // to watch) and before it (what the seek skipped).
        let (gained_behind, gained_ahead) =
            ((after.0 - at_seek.0) / 1048576.0, (after.1 - at_seek.1) / 1048576.0);

        let handle = {
            let inner = service.inner.lock().await;
            inner.torrents[&info.info_hash].handle.clone()
        };
        let (fetched, checked) = handle
            .stats()
            .live
            .map(|l| (l.snapshot.fetched_bytes, l.snapshot.downloaded_and_checked_bytes))
            .unwrap_or_default();
        service.shutdown_session().await;
        let _ = std::fs::remove_dir_all(&dir);

        let s = |d: Option<Duration>| d.map_or("never".to_string(), |d| format!("{:.1}", d.as_secs_f64()));
        println!(
            "BENCH label={label} resolve={:.1} start={} played={:.1} stalled={:.1} \
             resume={} played_seek={:.1} stalled_seek={:.1} stalls_seek={} \
             fetched_mib={:.1} checked_mib={:.1} unused={:.1}% \
             seek_ahead_mib={gained_ahead:.1} seek_behind_mib={gained_behind:.1}",
            resolve.as_secs_f64(),
            s(first.start),
            first.played,
            first.stalled.as_secs_f64(),
            s(second.start),
            second.played,
            second.stalled.as_secs_f64(),
            second.stalls,
            fetched as f64 / 1048576.0,
            checked as f64 / 1048576.0,
            if fetched > 0 { 100.0 * fetched.saturating_sub(checked) as f64 / fetched as f64 } else { 0.0 },
        );
    });
}
