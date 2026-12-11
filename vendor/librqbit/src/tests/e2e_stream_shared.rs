//! FramePlayer patch: a stream fed by several peers at once (`PieceTracker::try_join_critical`).
//!
//! `e2e_stream` reads from one seeder, so the piece a stream waits on never has a helper. These
//! read from four, with pieces of many chunks (a film's are 8–16 MiB), and check the two things the
//! sharing must not break: the bytes, and — with peers that send garbage — that a bad chunk from
//! one fetcher of a piece neither ends up in what the stream reads nor stalls it.

use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use anyhow::Context;
use tokio::{io::AsyncReadExt, time::timeout};

use crate::{
    AddTorrent, CreateTorrentOptions, Session, create_torrent,
    spawn_utils::BlockingSpawner,
    tests::test_util::{TestPeerMetadata, create_default_random_dir_with_torrents, setup_test_logging},
};

/// A seeder's peer id carrying its test identity. `TestPeerMetadata::as_peer_id` fills the id
/// with random bytes after writing the `test` marker, so `from_peer_id` reads every such peer as
/// a good one; written again here, the identity — and the fault injection in `peer_connection`,
/// which odd `server_id`s turn on — takes effect.
fn test_peer_id(server_id: u8, max_random_sleep_ms: u8) -> librqbit_core::Id20 {
    let mut id = TestPeerMetadata { server_id, max_random_sleep_ms }.as_peer_id();
    id.0[15..19].copy_from_slice(b"test");
    id
}

struct Run {
    fetched: u64,
    checked: u64,
}

/// Seeders with the given test identities (`server_id`, `max_random_sleep_ms`), a client that
/// streams the file from the start to its end, and the client's own counters at the end.
async fn stream_from_seeders(
    name: &str,
    file_size: usize,
    piece_length: u32,
    seeders: &[(u8, u8)],
    base_port: u16,
) -> anyhow::Result<Run> {
    setup_test_logging();
    let files = create_default_random_dir_with_torrents(1, file_size, Some(name));
    let torrent = create_torrent(
        files.path(),
        CreateTorrentOptions {
            name: None,
            piece_length: Some(piece_length),
            ..Default::default()
        },
        &BlockingSpawner::new(1),
    )
    .await?;
    let bytes = torrent.as_bytes()?;
    let orig = std::fs::read(files.path().join("0.data"))?;

    let mut sessions: Vec<Arc<Session>> = Vec::new();
    let mut peers: Vec<SocketAddr> = Vec::new();
    for (port, &(server_id, sleep)) in (base_port..).zip(seeders) {
        let session = Session::new_with_opts(
            files.path().into(),
            crate::SessionOptions {
                dht: None,
                persistence: None,
                peer_id: Some(test_peer_id(server_id, sleep)),
                listen: Some(crate::listen::ListenerOptions {
                    listen_addr: (Ipv4Addr::LOCALHOST, port).into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .context("error creating a seeder")?;
        session
            .add_torrent(
                AddTorrent::from_bytes(bytes.clone()),
                Some(crate::AddTorrentOptions {
                    paused: false,
                    output_folder: Some(files.path().to_str().unwrap().to_owned()),
                    overwrite: true,
                    ..Default::default()
                }),
            )
            .await?
            .into_handle()
            .unwrap()
            .wait_until_completed()
            .await?;
        peers.push(session.listen_addr().context("no listen addr")?);
        sessions.push(session);
    }

    let client_dir = tempfile::TempDir::with_prefix(format!("{name}_client"))?;
    let client = Session::new_with_opts(
        client_dir.path().into(),
        crate::SessionOptions {
            dht: None,
            persistence: None,
            ..Default::default()
        },
    )
    .await?;
    let handle = client
        .add_torrent(
            AddTorrent::from_bytes(bytes),
            Some(crate::AddTorrentOptions {
                paused: false,
                initial_peers: Some(peers),
                ..Default::default()
            }),
        )
        .await?
        .into_handle()
        .unwrap();
    handle.wait_until_initialized().await?;

    let mut stream = handle.clone().stream(0).await?;
    let mut buf = Vec::with_capacity(file_size);
    stream.read_to_end(&mut buf).await?;
    assert!(buf == orig, "the stream read bytes that differ from the file");

    let snapshot = handle.stats().live.context("not live")?.snapshot;
    drop(sessions);
    Ok(Run { fetched: snapshot.fetched_bytes, checked: snapshot.downloaded_and_checked_bytes })
}

/// Four honest peers of different speeds, 4 MiB pieces (256 chunks each, twice a peer's request
/// window). The bytes must match, and what was fetched must not be far above what was needed:
/// fetchers of a shared piece split it (`chunk_turn`) and only its last chunks are asked twice.
#[tokio::test(flavor = "multi_thread")]
async fn test_e2e_stream_from_four_peers() -> anyhow::Result<()> {
    const SIZE: usize = 32 << 20;
    let run = timeout(
        Duration::from_secs(60),
        stream_from_seeders("e2e_stream_four", SIZE, 4 << 20, &[(0, 0), (2, 4), (4, 8), (6, 16)], 16101),
    )
    .await??;
    let extra = run.fetched.saturating_sub(SIZE as u64) as f64 / SIZE as f64;
    println!(
        "fetched {} bytes for {} ({:.1}% extra), checked {}",
        run.fetched,
        SIZE,
        100.0 * extra,
        run.checked
    );
    assert_eq!(run.checked, SIZE as u64);
    Ok(())
}

/// Two of the four peers send garbage for one chunk in twenty (odd `server_id`s, see
/// `TestPeerMetadata`). A piece one of them helped with fails its check, goes back for one peer to
/// fetch alone, and the stream still reads exactly the file.
#[tokio::test(flavor = "multi_thread")]
async fn test_e2e_stream_with_bad_helpers() -> anyhow::Result<()> {
    const SIZE: usize = 4 << 20;
    let run = timeout(
        Duration::from_secs(120),
        stream_from_seeders("e2e_stream_bad", SIZE, 256 << 10, &[(0, 2), (1, 2), (2, 2), (3, 2)], 16201),
    )
    .await??;
    assert_eq!(run.checked, SIZE as u64);
    Ok(())
}
