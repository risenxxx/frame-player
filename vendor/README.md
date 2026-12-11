# Vendored librqbit crates

Copies of three crates from crates.io, carrying changes upstream does not have in
any release — five of them, since librqbit carries four. Wired in via `[patch.crates-io]` in **both** versions' manifests —
`../src-tauri/Cargo.toml` (version 1) and `../src-skathi/Cargo.toml` (version 2) — so
Cargo uses these directories instead of the registry copies — same versions,
different source. They sit at the repository root, beside `shared/` and `licenses/`,
because they are neither version's own: both torrent sessions are built on the same
fixes, and a change here is a change to both builds.

All three are **Apache-2.0** (`../licenses/spdx/Apache-2.0.txt`), which is
one-way compatible with this application's GPL-3.0-or-later. Their files are
**modified**, as §4(b) requires to be said out loud; every change is marked with
a comment explaining itself, and `diff` against the same version on crates.io
shows the whole of it.

## librqbit 9.0.1 — Message Stream Encryption (MSE/PE)

`src/mse/` (new, ~1200 lines) plus ~500 lines across `stream_connect.rs`,
`peer_connection.rs` and `session.rs`. **This is somebody else's work, taken
whole**: [ikatson/rqbit#633](https://github.com/ikatson/rqbit/pull/633), opened
by @lingdiansr in August 2026 and not merged at the time of writing.

Why it is here rather than waited for: an ordinary BitTorrent handshake opens
with the literal bytes `\x13BitTorrent protocol`, which is what a middlebox
filtering on the protocol matches — and cutting the connection immediately after
it is what DPI on several ISPs measurably does (see the swarm probe in
`torrent/tests.rs`: a peer that completes a TCP connection and then dies mid-stream).
That failure is invisible from inside the player: peers are *seen*, some even
connect, and nothing downloads. qBittorrent works on the same networks, and the
difference is this.

What the patch does: DH-768 key exchange, RC4 stream encryption, SHA-1 key
derivation, on both the initiator and the responder side, with a three-state
mode (`Disabled`/`Enabled`/`Forced`) and a plaintext redial when a peer will not
encrypt. The cryptography itself is **not** in the patch — the modular
exponentiation comes from `crypto-bigint` and the cipher from RustCrypto's `rc4`
— so what is hand-written is the handshake framing, where a mistake costs a
connection rather than a secret.

Four things were checked before taking it, in this order, because each one could
have ended it:

1. **It applies to 9.0.1 unchanged.** Every source hunk of the PR — which is
   written against a later `main` — lands with no conflict; only the manifest
   differs, because the packaged one names concrete versions where the workspace
   one names the workspace. The two dependency lines are added by hand.
2. **It compiles** with this player's feature set (`rust-tls`, `disable-upload`).
3. **Its own 16 tests pass**, including DH-768 against external vectors, a
   duplex handshake preserving its payload, the responder after a plaintext
   sniff, and every fallback path.
4. **It interoperates with the real world**, which is the only one of the four
   that could not be answered by reading. With the strictest mode — every peer
   that will not encrypt is dropped — `FP_TEST_MAGNET=1 FP_TEST_MSE=only cargo
   test --lib sintel_smoke` resolved the magnet **from the swarm** in 840 ms and
   streamed at 2.2 MB/s from 24 peers. Both halves matter: the resolve proves
   the metadata fetch goes over MSE too, and it is the step this player was
   reported hanging on.

`webui/` is **not** copied. It is 564 KB of an npm project behind the `webui`
feature, which is off here (`default-features = false`), and `build.rs` would
run `npm install` if it were ever turned on. Re-vendoring means copying the
crate from the registry again, minus that directory.

**Drop this the day #633 merges.** It is the largest thing in this repository
that belongs to somebody else, and a bump of librqbit means re-applying ~1700
lines rather than reading a diff.

## librqbit 9.0.1 — two accessors on `ManagedTorrentShared`

`src/torrent_state/mod.rs`, four lines: `output_folder()` and
`allow_overwrite()`, both returning what `options` already holds. Nothing else
changes, and nothing in the crate calls them.

They exist because `ManagedTorrentShared::options` is `pub(crate)` while
`StorageFactory` is public, so a storage implemented **outside** librqbit — ours
is, in `src-tauri/src/torrent_storage.rs` and version 2's copy of it — is handed a `&ManagedTorrentShared` and cannot
read the one thing every storage needs from it: the folder it is supposed to
write into. Upstream's own `FilesystemStorageFactory` reads exactly these two
fields. Guessing the folder instead was the alternative and is the worse one: it
would make the mapping from a torrent to its directory a second source of truth
beside librqbit's, which is precisely what `folder_for` exists to avoid.

Unlike the other two entries this is not a fix, so it does not expire: a bump
means re-adding four lines, and an upstream release that makes `options` public
(or adds accessors of its own) ends it.

## librqbit 9.0.1 — several peers on the piece a stream is waiting for

`src/piece_tracker.rs`, `src/chunk_tracker.rs`, `src/torrent_state/streaming.rs` and
`src/torrent_state/live/mod.rs` (and the test `src/tests/e2e_stream_shared.rs`), each change marked `FramePlayer patch`.

**The problem.** librqbit gives every piece to exactly one peer (`PieceTracker::inflight`), and a
stream can read a byte only once its whole piece is downloaded and checked. So the time to the
first frame is one piece at **one peer's** rate, whatever the swarm delivers in total. Meanwhile the
other peers fetch later pieces that nobody is reading yet. A stalled piece is taken over only from a
peer 10 times slower than the taker, or 3 times when nothing else is left. Neither happens among
peers of ordinary, similar speeds.

On a film release from a public tracker this was a 26-second black window. The player's mpv log had
the stream open at 0.63 s and its first bytes at 26.7 s, while the corner said 6 peers and
2.0 MB/s and the seek bar already showed data arriving further on. After the bytes came, mpv
started playback 0.4 s later. A film's pieces are typically 8–16 MiB, so one piece from one
average peer of six is exactly that wait.

**The change.** A stream's *critical* pieces are the one it is reading and the next
(`TorrentStreams::critical_pieces`, 2 per stream). When a peer asks for work and one of those is
already in flight with another peer, it joins it as a helper, if it has the piece and fewer than 3
helpers are on it (`PieceTracker::try_join_critical`):

- The helper goes through the piece **from its end**, while the owner goes on from the start.
- Every request for a chunk is recorded with who made it and when (`Claims`), and the fetchers
  of a piece share it out by one rule (`PieceTracker::chunk_turn`): a chunk nobody has asked for is
  anybody's; once every chunk has been asked for, each one still missing may be asked for by **one**
  more fetcher, so the last chunks — the ones a stream waits on — race between two peers; beyond
  that a chunk is asked for again only after its request has gone unanswered for 1.5 s
  (`STALE_CLAIM`). So the owner and its helpers split the piece instead of each fetching it whole.
  A peer that loses the piece (stolen, or gone) has its requests forgotten with it. A fetcher that
  moved on comes back to a critical piece when it has a chunk to ask for there
  (`try_join_critical`), which is what finishes a piece whose other fetcher stalled. A piece nobody
  shares is requested whole, as before.
- A fetcher skips a chunk that has already arrived, and leaves a piece that is no longer its to
  fetch: completed, stolen or released. That is asked before the waits for a request slot and for
  the rate limit, so a skipped chunk costs neither, and again after them.
- A helper's chunks are written like the owner's, except that a chunk that has already arrived is
  not written again. The hash check waits for every write admitted before the piece left inflight
  (`wait_for_piece_writers`, a `try_write` loop — a blocking `write()` can deadlock against the
  state lock), so the bytes it checks are the bytes a stream reads after HAVE.
- A shared piece that fails its hash check disconnects nobody: the peer that sent its last chunk is
  not necessarily the one that sent a bad one. It is requeued for one peer to fetch alone
  (`mark_shared_piece_hash_failed`), so a second failure names its peer as before.
- When the owner dies, a helper takes the piece over instead of the piece going back to the queue,
  so what was fetched of it is kept (`release_pieces_owned_by`).

Everything outside the critical pieces is untouched: reservation, priority windows and stealing work
as before.

**Checked.** Tests in `piece_tracker.rs` for joining (up to the limit, once), a helper taking over
from a dead owner, the sharing rule (`Claims`: split, the end-of-piece race between two and no
more, a stale request asked again, a lost peer's requests forgotten) and the retry of a shared
piece that failed its hash; the existing ones pass unchanged. `live/mod.rs` tests that the hash
check waits for an admitted write and that the wait blocks no new writer. Two end-to-end tests
(`tests/e2e_stream_shared.rs`) stream a file from four local seeders, one with 4 MiB pieces and one
where two seeders send a bad chunk in twenty, and require the exact bytes. The second needed its own
peer ids: `TestPeerMetadata::as_peer_id` overwrites its `test` marker with random bytes, so the
fault injection the upstream e2e tests rely on never fires.

The four-seeder test also counts what was fetched beyond the file: nothing without this patch,
about 190% with helpers that each fetch the whole piece (its first version), 12–20% with `Claims`.

Measured with `stream_bench` (an opt-in test in `src-skathi/src/torrent/tests.rs`) on the player's
own torrent session and loopback server, against the official Ubuntu 24.04.3 desktop torrent
(256 KiB pieces) on a connection that fetched it at about 35 MB/s. The reader plays at 20 Mbit/s
with mpv-like readahead: start with one second in hand, a minute, then a seek to the middle and a
minute more. Builds alternated, medians of 8 runs without the patch and with its first version
(helpers fetch the whole piece), 4 with the version here:

| | without | first version | this version |
|---|---|---|---|
| Start | 4.2 s | 2.9 s | 2.6 s |
| Resume after the seek | 6.6 s | 2.3 s | 3.4 s |
| Played in the minute after the seek | 49.6 s | 56.7 s | 54.5 s |
| Fetched and not part of a checked piece | 4.5% | 3.8% | 2.2% |

The spread between runs is wide (a resume of 2.0–4.7 s here, 1.4–4.3 s for the first version), so
the two patched versions are not told apart on time; on pieces this small every fetcher asks for
the whole piece at once, and they differ only in how many race its chunks (two here, up to four).
On a film's 8–16 MiB pieces they differ more: there the first version's helpers fetched the same
chunks as one another. Films' pieces were not measured against a real swarm.

**Expiry.** Upstream has no equivalent at the time of writing. A release that downloads a piece from
several peers, or that adds time-critical pieces the way libtorrent's `set_piece_deadline` does,
ends it.

## librqbit-dht 9.0.1 — tolerate UDP recv errors (Windows)

`src/dht.rs`, the `framer` reader loop. Upstream propagates any `recv_from`
error with `?`, which kills the whole DHT worker permanently ("framer quit").
On Windows recv errors are routine and say nothing about the socket:
`WSAECONNRESET` (10054) arrives when a previously contacted node answered with
ICMP "port unreachable" — a DHT talks to dead nodes constantly — and
`WSAEMSGSIZE` (10040) when a node sends a datagram larger than the read buffer
(Unix silently truncates; Windows errors). Both were caught live on a dev
machine; the stock DHT died 89 s into a session, taking magnet resolution and
peer discovery with it for the rest of the app's life. The patch logs and
continues, and only bails after 100 *consecutive* errors (a socket that is
genuinely dead). This mirrors what librqbit's own UDP tracker client already
does with recv errors. **Still unfixed in 9.0.1** — read rather than assumed:
the line is `socket.recv_from(&mut buf).await.map_err(Error::Recv)?`.

## librqbit-dualstack-sockets 0.7.0 — bind to an interface on Windows

`src/bind_device.rs`, plus a `windows-sys` dependency for Windows only. Every
socket librqbit opens — peer TCP and uTP, the DHT, the UDP trackers, LSD, the
UPnP forwarder — is created here, and `BindDevice` is what scopes one to a
network interface. Upstream implements it on macOS (`IP_BOUND_IF`) and Linux
(`SO_BINDTODEVICE`) and answers `BindDeviceNotSupported` on Windows, both when
the device is named and when a socket is bound — which made the player's "past
the VPN" route setting (`../src-tauri/src/net_route.rs`; version 2's copy is `../src-skathi/src/net_route.rs`) a macOS-only feature.

The patch fills in the two Windows functions:

- **`new_from_name`** takes the adapter *alias* ("Wi-Fi", "Ethernet 2" —
  `GetAdaptersAddresses`' `FriendlyName`) and resolves it through
  `ConvertInterfaceAliasToLuid` → `ConvertInterfaceLuidToIndex`. Windows has no
  `if_nametoindex` for the names people see.
- **`bind_sref`** sets `IP_UNICAST_IF` / `IPV6_UNICAST_IF`, which restrict the
  route lookup to that interface — so a VPN's default route, which lives on its
  own adapter, is never considered. The IPv4 value is the index in **network**
  byte order and the IPv6 one in host order; that asymmetry is documented, and
  is the classic way to get this silently wrong. A dual-stack socket carries
  IPv4 as well and takes `IPPROTO_IP` options for that half, so a v6 socket gets
  both (the v4 one best effort).

And one addition used by the vendored `librqbit`: **`BindDevice::ipv4_addr()`**.
reqwest's `interface()` is Unix-only, so on Windows the session's HTTP tracker
client binds the interface's address instead (`session.rs`, marked), and the
strong host model sends a packet from an address only through the interface
that owns it.

Checked by `cargo check --target x86_64-pc-windows-msvc` from a Mac; **not yet
measured on a Windows machine with a VPN up**, which is the check that matters
— `FP_TEST_MAGNET=1 FP_TEST_ROUTE=direct cargo test --lib sintel_smoke` there,
with a full-tunnel VPN on, and the same with `FP_TEST_ROUTE=<the VPN adapter>`
as the control. On macOS, where the mechanism is upstream's, that pair streamed
at ~4 MB/s and got nothing respectively.

Unlike the MSE patch this is small and self-contained; it ends the day upstream
implements Windows, which is worth checking on every bump.

## What used to be here, and why it is not

`librqbit-tracker-comms 3.0.0` carried three patches, and **all three are in the
9.x line**, so the bump from librqbit 8.1.1 took that whole crate off this list
and back to the registry. They are worth remembering, because each one was
invisible from outside — a clean HTTP exchange with the error one level below
it, and a torrent that merely said "connecting to the swarm":

- **The announce URL's own query was replaced.** Upstream built the request with
  `Url::set_query`, so a tracker URL carrying one (`/ann?magnet`, a private
  tracker's `/ann?ak=<passkey>`) lost it and the announce was refused with 403.
  9.x appends the original query instead.
- **No `User-Agent` was sent at all.** reqwest sends none by default, and the WAF
  several trackers sit behind refuses such a request: measured with a
  byte-identical query, **403 without the header and 200 with it**, and the value
  did not matter — only its presence. In 9.x the session builds the HTTP client
  with `.user_agent(client_name_and_version)`, and that string is a
  `SessionOptions` field.
- **`complete`/`incomplete` were required fields.** They are seeder/leecher
  statistics and real trackers omit them, so the whole response failed to
  deserialize and **every peer in it was discarded**. 9.x marks both
  `#[serde(default)]`.

Both remaining diagnoses live in `FP_TEST_SWARM=<magnet> cargo test --lib
swarm_probe`, which answers the question these bugs all hid behind: peers *seen*
against peers *live* against bytes.

## Maintenance

`[patch.crates-io]` overrides *every* version of these crates in the dependency
graph, so a librqbit release that wants a different version of either fails
loudly with a conflict rather than quietly using the registry copy. Re-vendor
the new version and re-apply the changes, or drop the entry if upstream has
fixed the thing by then — which is the expected end of both of these, and the
one for librqbit is worth checking on every bump, because ~1700 lines of
somebody else's cryptography is not a thing to carry a day longer than needed.

The two are very different to maintain and should not be treated alike. The DHT
change is a dozen lines around one `recv_from` and diffing it takes a minute.
The MSE patch is a whole feature: re-applying it means fetching the PR again
(`gh pr diff 633 --repo ikatson/rqbit`), filtering it to `crates/librqbit/`,
applying with `-p3`, adding the two dependency lines, and then running the four
checks listed above — the fourth one especially, since the only thing that can
say whether the handshake still interoperates is a real swarm.
