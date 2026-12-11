//! Coordinates piece download state by wrapping ChunkTracker with inflight piece tracking.
//!
//! This module provides the [`PieceTracker`] type which encapsulates the relationship between
//! queued pieces (in ChunkTracker) and in-flight pieces (being downloaded by a peer).
//!
//! The key invariant maintained is: a piece is in exactly one state at any time:
//! - HAVE (completed)
//! - QUEUED (available to download)
//! - IN_FLIGHT (currently being downloaded)
//! - NOT_NEEDED (not selected for download)

use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, Instant},
};

use buffers::ByteBuf;
use librqbit_core::lengths::ValidPieceIndex;
use parking_lot::Mutex;
use peer_binary_protocol::Piece;

use crate::{
    chunk_tracker::{ChunkMarkingResult, ChunkTracker},
    file_info::FileInfo,
    type_aliases::{FileInfos, FilePriorities, PeerHandle},
};

/// Tracks a piece currently being downloaded.
#[derive(Debug, Clone)]
pub struct InflightPiece {
    pub peer: PeerHandle,
    pub started: Instant,
    /// FramePlayer patch: peers fetching the same piece alongside its owner, from its other end.
    /// Only a piece a stream is reading next is shared (`try_join_critical`): one peer hands a piece
    /// over at its own rate, and a stream blocked on a large piece otherwise waits for that one peer
    /// while the rest of the swarm fetches pieces nobody is reading yet.
    pub helpers: Vec<PeerHandle>,
    /// FramePlayer patch: whether a helper ever joined, so the piece's chunks may have come from
    /// more than one peer and a failed hash check cannot name the one that sent a bad chunk.
    pub shared: bool,
    /// FramePlayer patch: who has asked for each chunk, and when (`Claims`). Behind its own lock
    /// so that the state's read lock is enough to record a request; shared with clones, and
    /// dropped with the in-flight entry.
    pub claimed: Arc<Mutex<Claims>>,
}

/// FramePlayer patch: how long a request for a chunk of a piece may go unanswered before another
/// fetcher of the piece asks for it again. Short against the wait it ends — a stream held on one
/// slow peer — and long enough that a peer working through its request window is not doubled.
pub(crate) const STALE_CLAIM: Duration = Duration::from_millis(1500);

/// FramePlayer patch: the requests made for the chunks of one piece in flight, which decide who
/// asks for what when several peers fetch it (`PieceTracker::chunk_turn`):
///
/// - a chunk nobody has asked for is anybody's;
/// - once every chunk of the piece has been asked for — the end of the piece, where a stream
///   waits on whichever chunk is slowest — each chunk still missing may be asked for by one more
///   fetcher, so the last chunks race between two peers rather than wait on one;
/// - beyond that, a chunk is asked for again only when its last request has gone unanswered for
///   `STALE_CLAIM` — by anyone, its own fetcher included: a request can be cancelled under a claim
///   (a steal's cancellation reaching a peer that has just joined the piece again), and a claim
///   nobody may renew would hold the chunk for good. A fetcher asking again for a chunk it still
///   has in flight sends nothing (`add_inflight_request`).
///
/// So the owner and its helpers split a shared piece instead of each fetching it whole, and a
/// chunk is fetched at most twice unless a fetcher is slow. A peer's requests stop counting when
/// it loses the piece (stolen, or the peer gone), since its requests go with it.
#[derive(Debug, Default)]
pub struct Claims {
    slots: Vec<Option<Claim>>,
    /// How many chunks the piece has, and how many of them have been asked for.
    len: usize,
    claimed: usize,
}

#[derive(Debug, Clone, Copy)]
struct Claim {
    by: PeerHandle,
    at: Instant,
    /// The second fetcher of an end-of-piece chunk.
    also: Option<PeerHandle>,
}

impl Claims {
    fn new(len: usize) -> Self {
        Self { slots: vec![None; len], len, claimed: 0 }
    }

    fn end_of_piece(&self) -> bool {
        self.claimed >= self.len
    }

    /// Whether `peer` may ask for chunk `index` now.
    fn lets(&self, index: usize, peer: PeerHandle) -> bool {
        match self.slots.get(index).copied().flatten() {
            None => true,
            Some(c) if c.at.elapsed() >= STALE_CLAIM => true,
            Some(c) if c.by == peer || c.also == Some(peer) => false,
            Some(c) => c.also.is_none() && self.end_of_piece(),
        }
    }

    /// Record that `peer` asked for chunk `index` (which `lets` allowed).
    fn take(&mut self, index: usize, peer: PeerHandle) {
        if self.slots.len() <= index {
            self.slots.resize(index + 1, None);
            self.len = self.len.max(index + 1);
        }
        let now = Instant::now();
        let slot = &mut self.slots[index];
        match slot {
            None => {
                *slot = Some(Claim { by: peer, at: now, also: None });
                self.claimed += 1;
            }
            Some(c) if c.at.elapsed() >= STALE_CLAIM => *c = Claim { by: peer, at: now, also: None },
            Some(c) => c.also = Some(peer),
        }
    }

    /// `peer`'s requests are gone with it (the piece stolen from it, or the peer dead).
    fn forget(&mut self, peer: PeerHandle) {
        for slot in self.slots.iter_mut() {
            let Some(c) = slot else { continue };
            if c.also == Some(peer) {
                c.also = None;
            }
            if c.by == peer {
                match c.also.take() {
                    Some(other) => c.by = other,
                    None => {
                        *slot = None;
                        self.claimed -= 1;
                    }
                }
            }
        }
    }
}

/// FramePlayer patch: how many peers may join the owner of a piece a stream is waiting on.
const MAX_HELPERS: usize = 3;

/// FramePlayer patch: what a fetcher of a piece does with one of its chunks (`chunk_turn`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChunkTurn {
    /// The piece is no longer this peer's to fetch: completed, stolen or released.
    Leave,
    /// The chunk has arrived, this peer has asked for it, or another fetcher asked for it less
    /// than `STALE_CLAIM` ago.
    Skip,
    /// Ask for it.
    Request,
}

/// Result of attempting to acquire a piece.
#[derive(Debug)]
pub enum AcquireResult {
    /// A new piece was reserved from the queue.
    Reserved(ValidPieceIndex),
    /// A piece was stolen from a slower peer.
    Stolen {
        piece: ValidPieceIndex,
        from_peer: PeerHandle,
    },
    /// No pieces are available for this peer.
    NoneAvailable,
}

/// Parameters for acquiring a piece.
pub struct AcquireRequest<'a, I, P, S>
where
    I: Iterator<Item = ValidPieceIndex>,
    P: Fn(ValidPieceIndex) -> bool,
    S: Fn(ValidPieceIndex) -> bool,
{
    /// The peer requesting a piece.
    pub peer: PeerHandle,
    /// The peer's average piece download time (for steal calculations).
    pub peer_avg_time: Option<Duration>,
    /// Priority pieces to check first (e.g., for streaming).
    pub priority_pieces: I,
    /// File download priority ordering.
    pub file_priorities: &'a FilePriorities,
    /// File metadata for iterating pieces.
    pub file_infos: &'a FileInfos,
    /// Returns true if the peer has the given piece.
    pub peer_has_piece: P,
    /// Returns true if the piece can be stolen (e.g., not locked for writing).
    pub can_steal: S,
}

/// Coordinates piece download state.
///
/// Wraps a [`ChunkTracker`] with tracking of which pieces are currently being downloaded
/// (in-flight) and by which peer. This ensures that:
///
/// - A piece is only assigned to one peer at a time (unless stolen)
/// - Pieces are properly requeued when a peer dies
/// - State transitions maintain invariants
pub struct PieceTracker {
    chunks: ChunkTracker,
    inflight: HashMap<ValidPieceIndex, InflightPiece>,
    /// FramePlayer patch: pieces whose last attempt failed its hash check while shared; until one
    /// passes, each is fetched by one peer (`mark_shared_piece_hash_failed`).
    solo: HashSet<ValidPieceIndex>,
}

impl PieceTracker {
    // === CONSTRUCTION ===

    /// Create a new PieceTracker wrapping the given ChunkTracker.
    pub fn new(chunks: ChunkTracker) -> Self {
        Self {
            chunks,
            inflight: HashMap::new(),
            solo: HashSet::new(),
        }
    }

    /// Read-only access to the underlying ChunkTracker.
    pub fn chunks(&self) -> &ChunkTracker {
        &self.chunks
    }

    /// Consume the PieceTracker, requeuing any in-flight pieces.
    ///
    /// This is used when pausing a torrent - any pieces that were being downloaded
    /// need to be put back in the queue so they can be re-downloaded on resume.
    pub fn into_chunks(mut self) -> ChunkTracker {
        // Requeue all in-flight pieces so they'll be re-downloaded on resume
        for piece in self.inflight.into_keys() {
            self.chunks.mark_piece_broken_if_not_have(piece);
        }
        self.chunks
    }

    // === PIECE ACQUISITION ===

    /// Attempt to acquire a piece for the requesting peer.
    ///
    /// The acquisition strategy is:
    /// 1. Try to steal a piece from a peer that's 10x slower
    /// 2. Try to reserve a piece from the queue (priority pieces first)
    /// 3. Try to steal a piece from a peer that's 3x slower
    ///
    /// If `Stolen` is returned, the caller MUST call `peers.on_steal()` to notify
    /// the old peer and update counters.
    // FramePlayer patch: upstream's entry, kept for its tests; the session calls
    // `acquire_piece_from`.
    #[cfg(test)]
    pub fn acquire_piece<I, P, S>(&mut self, req: AcquireRequest<I, P, S>) -> AcquireResult
    where
        I: Iterator<Item = ValidPieceIndex>,
        P: Fn(ValidPieceIndex) -> bool,
        S: Fn(ValidPieceIndex) -> bool,
    {
        self.acquire_piece_from(req, &[])
    }

    /// FramePlayer patch: `acquire_piece`, with the queue behind the priority windows ordered from
    /// where the streams are: `stream_from` is (file id, piece a stream is at) per open stream, and
    /// a streamed file's pieces after that point come before the ones a seek skipped
    /// (`ChunkTracker::iter_queued_pieces`). Several streams on one file: the earliest decides, so
    /// what lies behind every reader is fetched last. Empty — no stream — is upstream's order.
    pub fn acquire_piece_from<I, P, S>(
        &mut self,
        mut req: AcquireRequest<I, P, S>,
        stream_from: &[(usize, usize)],
    ) -> AcquireResult
    where
        I: Iterator<Item = ValidPieceIndex>,
        P: Fn(ValidPieceIndex) -> bool,
        S: Fn(ValidPieceIndex) -> bool,
    {
        // 1. Try steal with 10x threshold (very slow peer)
        if let Some(result) = self.try_steal(&req, 10.0) {
            return result;
        }

        // 2. Try reserve from priority_pieces then queued pieces
        // First check priority pieces that aren't already downloaded or in-flight
        for piece in &mut req.priority_pieces {
            if !self.chunks.is_piece_have(piece)
                && !self.inflight.contains_key(&piece)
                && (req.peer_has_piece)(piece)
            {
                return self.reserve_piece(piece, req.peer);
            }
        }

        // Then check naturally ordered queued pieces
        // Note: iter_queued_pieces only returns pieces in queue_pieces (not in-flight)
        let queued: Vec<_> = self
            .chunks
            .iter_queued_pieces(req.file_priorities, req.file_infos, stream_from)
            .collect();

        for piece in queued {
            if (req.peer_has_piece)(piece) {
                return self.reserve_piece(piece, req.peer);
            }
        }

        // 3. Try steal with 3x threshold (moderately slow peer)
        if let Some(result) = self.try_steal(&req, 3.0) {
            return result;
        }

        AcquireResult::NoneAvailable
    }

    /// Reserve a piece: remove from queue, add to inflight.
    fn reserve_piece(&mut self, piece: ValidPieceIndex, peer: PeerHandle) -> AcquireResult {
        self.chunks.reserve_needed_piece(piece);
        self.inflight.insert(
            piece,
            InflightPiece {
                peer,
                started: Instant::now(),
                helpers: Vec::new(),
                shared: false,
                claimed: Arc::new(Mutex::new(Claims::new(
                    self.chunks.get_lengths().iter_chunk_infos(piece).count(),
                ))),
            },
        );
        AcquireResult::Reserved(piece)
    }

    /// Try to steal a piece from a slower peer.
    fn try_steal<I, P, S>(
        &mut self,
        req: &AcquireRequest<I, P, S>,
        threshold: f64,
    ) -> Option<AcquireResult>
    where
        I: Iterator<Item = ValidPieceIndex>,
        P: Fn(ValidPieceIndex) -> bool,
        S: Fn(ValidPieceIndex) -> bool,
    {
        let my_avg = req.peer_avg_time?;
        let min_elapsed = Duration::from_secs_f64(my_avg.as_secs_f64() * threshold);

        // Find the slowest piece from another peer that exceeds threshold
        // and that the stealing peer actually has (can download)
        let (piece, old_peer, _) = self
            .inflight
            .iter()
            .filter(|(_, info)| info.peer != req.peer)
            .filter(|(p, _)| (req.peer_has_piece)(**p))
            .map(|(p, info)| (*p, info.peer, info.started.elapsed()))
            .filter(|(_, _, elapsed)| *elapsed >= min_elapsed)
            .max_by_key(|(_, _, elapsed)| *elapsed)?;

        // Check can_steal (e.g., per_piece_lock)
        if !(req.can_steal)(piece) {
            return None;
        }

        // Update ownership (piece stays in inflight, just changes owner)
        let info = self.inflight.get_mut(&piece)?;
        info.peer = req.peer;
        info.started = Instant::now();
        info.helpers.retain(|h| *h != req.peer);
        // FramePlayer patch: the old owner's requests are cancelled (`on_steal`).
        info.claimed.lock().forget(old_peer);

        Some(AcquireResult::Stolen {
            piece,
            from_peer: old_peer,
        })
    }

    // === PIECE COMPLETION ===

    /// Remove piece from inflight tracking (e.g., after all chunks received).
    ///
    /// Returns download duration if piece was in-flight.
    /// Note: Does NOT mark the piece as downloaded - caller should do hash check
    /// and then call `mark_piece_hash_ok` or `mark_piece_hash_failed`.
    pub fn take_inflight(&mut self, piece: ValidPieceIndex) -> Option<Duration> {
        let inflight = self.inflight.remove(&piece)?;
        Some(inflight.started.elapsed())
    }

    /// Mark piece as downloaded after successful hash verification.
    pub fn mark_piece_hash_ok(&mut self, piece: ValidPieceIndex) {
        // FramePlayer patch: a piece that is had needs no rule about who may fetch it.
        self.solo.remove(&piece);
        self.chunks.mark_piece_downloaded(piece);
    }

    /// FramePlayer patch: a piece fetched by several peers failed its hash check. It is requeued
    /// like any failed piece, and its next attempt is left to one peer (`try_join_critical` skips
    /// it): with one fetcher a failure names its peer again, so a peer sending bad data is still
    /// found and dropped rather than spoiling the same piece over and over as a helper.
    pub fn mark_shared_piece_hash_failed(&mut self, piece: ValidPieceIndex) {
        self.solo.insert(piece);
        self.chunks.mark_piece_broken_if_not_have(piece);
    }

    /// FramePlayer patch: whether a helper ever joined the piece in flight. Asked just before
    /// `take_inflight`, under the same lock.
    pub fn is_shared(&self, piece: ValidPieceIndex) -> bool {
        self.inflight.get(&piece).is_some_and(|i| i.shared)
    }

    /// Mark piece as failed after hash verification failure - requeues the piece.
    pub fn mark_piece_hash_failed(&mut self, piece: ValidPieceIndex) {
        self.chunks.mark_piece_broken_if_not_have(piece);
    }

    /// Release all pieces owned by a peer (on peer death).
    ///
    /// Moves all pieces owned by the peer from IN_FLIGHT back to QUEUED.
    /// Returns the number of pieces released.
    pub fn release_pieces_owned_by(&mut self, peer: PeerHandle) -> usize {
        // FramePlayer patch: a piece with helpers goes on with one of them as its owner rather than
        // back to the queue, so what was fetched of it is not thrown away; the peer leaves every
        // piece it was helping with.
        let mut pieces_to_release = Vec::new();
        for (piece, info) in self.inflight.iter_mut() {
            info.helpers.retain(|h| *h != peer);
            info.claimed.lock().forget(peer);
            if info.peer == peer {
                if info.helpers.is_empty() {
                    pieces_to_release.push(*piece);
                } else {
                    info.peer = info.helpers.remove(0);
                }
            }
        }

        let count = pieces_to_release.len();
        for piece in pieces_to_release {
            self.inflight.remove(&piece);
            self.chunks.mark_piece_broken_if_not_have(piece);
        }
        count
    }

    /// FramePlayer patch: join a piece a stream is reading next as one more fetcher of it.
    ///
    /// `critical` is what the streams read next (`TorrentStreams::critical_pieces`). The first of
    /// them that is in flight with another owner, that this peer has, that has room for a helper
    /// and whose last attempt did not fail while shared (`mark_shared_piece_hash_failed`) is shared
    /// with this peer, which then fetches its chunks from the far end while the owner goes on from
    /// the start. Chunks from either are accepted (`is_assigned_to`).
    ///
    /// A peer already fetching a critical piece comes back to it here when the piece has a chunk
    /// it could ask for now (`has_chunk_for`): one nobody asked for, or one another fetcher has
    /// left unanswered for `STALE_CLAIM`. That is what finishes a piece whose other fetcher
    /// stalled, since each fetcher goes through the piece once and then moves on.
    ///
    /// Returns the piece and whether to go through it from its far end (anyone but its owner).
    pub fn try_join_critical(
        &mut self,
        peer: PeerHandle,
        critical: &[ValidPieceIndex],
        peer_has_piece: impl Fn(ValidPieceIndex) -> bool,
    ) -> Option<(ValidPieceIndex, bool)> {
        for &piece in critical {
            if self.chunks.is_piece_have(piece)
                || self.solo.contains(&piece)
                || !peer_has_piece(piece)
            {
                continue;
            }
            let Some(info) = self.inflight.get(&piece) else {
                continue;
            };
            if info.peer == peer || info.helpers.contains(&peer) {
                if self.has_chunk_for(piece, info, peer) {
                    return Some((piece, info.peer != peer));
                }
                continue;
            }
            if info.helpers.len() >= MAX_HELPERS {
                continue;
            }
            let info = self.inflight.get_mut(&piece)?;
            info.helpers.push(peer);
            info.shared = true;
            return Some((piece, true));
        }
        None
    }

    /// FramePlayer patch: whether `chunk_turn` would let `peer` ask for some chunk of `piece`.
    fn has_chunk_for(&self, piece: ValidPieceIndex, info: &InflightPiece, peer: PeerHandle) -> bool {
        let claimed = info.claimed.lock();
        self.chunks.get_lengths().iter_chunk_infos(piece).any(|chunk| {
            !self.chunks.is_chunk_downloaded(&chunk) && claimed.lets(chunk.chunk_index as usize, peer)
        })
    }

    /// FramePlayer patch: whether `peer` is still meant to fetch `piece` (its owner or a helper).
    #[cfg(test)]
    pub fn is_assigned_to(&self, piece: ValidPieceIndex, peer: PeerHandle) -> bool {
        self.inflight
            .get(&piece)
            .is_some_and(|i| i.peer == peer || i.helpers.contains(&peer))
    }

    /// FramePlayer patch: what `peer`, fetching `piece`, does with `chunk` — asked once before the
    /// waits for a request slot and the rate limit (so a chunk that will be skipped costs neither),
    /// and again after them with `claim`, which records the request.
    ///
    /// Who asks for what is `Claims`'s rule: the owner and its helpers split a shared piece, its
    /// last chunks race between two of them, and a slow fetcher's chunks are asked for again after
    /// `STALE_CLAIM`. A piece nobody shares is requested whole, as before. What a fetcher skips
    /// here is not lost: `try_join_critical` brings a fetcher back for it while the piece is
    /// critical, and stealing (which hands the piece to a new owner) does after that, as for any
    /// piece.
    pub fn chunk_turn(
        &self,
        piece: ValidPieceIndex,
        peer: PeerHandle,
        chunk: &librqbit_core::lengths::ChunkInfo,
        claim: bool,
    ) -> ChunkTurn {
        let Some(info) = self.inflight.get(&piece) else {
            return ChunkTurn::Leave;
        };
        if info.peer != peer && !info.helpers.contains(&peer) {
            return ChunkTurn::Leave;
        }
        if self.chunks.is_chunk_downloaded(chunk) {
            return ChunkTurn::Skip;
        }
        let index = chunk.chunk_index as usize;
        let mut claimed = info.claimed.lock();
        if !claimed.lets(index, peer) {
            return ChunkTurn::Skip;
        }
        if claim {
            claimed.take(index, peer);
        }
        ChunkTurn::Request
    }

    // === QUERIES ===

    /// Get the inflight info for a piece, if it's currently being downloaded.
    pub fn get_inflight(&self, piece: ValidPieceIndex) -> Option<&InflightPiece> {
        self.inflight.get(&piece)
    }

    /// Check if a piece is currently in-flight.
    #[allow(dead_code)]
    pub fn is_inflight(&self, piece: ValidPieceIndex) -> bool {
        self.inflight.contains_key(&piece)
    }

    /// Get the number of pieces currently in-flight.
    #[allow(dead_code)]
    pub fn inflight_count(&self) -> usize {
        self.inflight.len()
    }

    // === PASS-THROUGH METHODS ===

    /// Mark a chunk as downloaded. Returns the result indicating if the piece is complete.
    pub fn mark_chunk_downloaded(
        &mut self,
        piece: &Piece<ByteBuf<'_>>,
    ) -> Option<ChunkMarkingResult> {
        self.chunks.mark_chunk_downloaded(piece)
    }

    /// Update which files are selected for download.
    pub fn update_only_files(
        &mut self,
        file_infos: &FileInfos,
        new_only_files: &HashSet<usize>,
    ) -> anyhow::Result<crate::chunk_tracker::HaveNeededSelected> {
        self.chunks.update_only_files(file_infos, new_only_files)
    }

    /// Update per-file have bytes when a piece completes. Returns remaining bytes for the file.
    pub fn update_file_have_on_piece_completed(
        &mut self,
        piece_id: ValidPieceIndex,
        file_id: usize,
        file_info: &FileInfo,
    ) -> u64 {
        self.chunks
            .update_file_have_on_piece_completed(piece_id, file_id, file_info)
    }

    /// Flush the have pieces bitfield to disk.
    pub fn flush_have_pieces(&mut self, flush_async: bool) -> anyhow::Result<()> {
        self.chunks.get_have_pieces_mut().flush(flush_async)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{bitv::BitV as BitVTrait, type_aliases::BF};
    use librqbit_core::lengths::Lengths;
    use std::net::{IpAddr, Ipv4Addr, SocketAddr};

    fn peer(id: u8) -> PeerHandle {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::new(127, 0, 0, id)), 6881)
    }

    /// Create a simple ChunkTracker for testing.
    /// Creates a torrent with the specified number of pieces, all selected.
    fn make_test_chunk_tracker(num_pieces: u32) -> ChunkTracker {
        make_chunk_tracker_with(16384, num_pieces) // 16KB pieces
    }

    /// FramePlayer patch: the same, with pieces of several chunks.
    fn make_chunk_tracker_with(piece_length: u32, num_pieces: u32) -> ChunkTracker {
        // Create a simple single-file torrent
        let total_length = piece_length as u64 * num_pieces as u64;

        let lengths = Lengths::new(total_length, piece_length).unwrap();

        let bf_len = lengths.piece_bitfield_bytes();

        // No pieces downloaded yet (empty have)
        let have = BF::from_boxed_slice(vec![0u8; bf_len].into_boxed_slice());

        // All pieces selected
        let mut selected = BF::from_boxed_slice(vec![0u8; bf_len].into_boxed_slice());
        for i in 0..num_pieces as usize {
            selected.set(i, true);
        }

        // Single file spanning all pieces
        let file_infos = vec![crate::file_info::FileInfo {
            relative_filename: "test.dat".into(),
            offset_in_torrent: 0,
            len: total_length,
            piece_range: 0..num_pieces,
            attrs: Default::default(),
        }];

        ChunkTracker::new(have.into_dyn(), selected, lengths, &file_infos).unwrap()
    }

    fn make_test_file_infos(num_pieces: u32) -> FileInfos {
        let piece_length = 16384u64;
        vec![crate::file_info::FileInfo {
            relative_filename: "test.dat".into(),
            offset_in_torrent: 0,
            len: piece_length * num_pieces as u64,
            piece_range: 0..num_pieces,
            attrs: Default::default(),
        }]
    }

    fn make_default_file_priorities(file_infos: &FileInfos) -> FilePriorities {
        (0..file_infos.len()).collect()
    }

    /// FramePlayer patch: reserve piece 0 for `owner` the way a peer would.
    fn reserve_first(tracker: &mut PieceTracker, owner: PeerHandle) -> ValidPieceIndex {
        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);
        match tracker.acquire_piece(AcquireRequest {
            peer: owner,
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        }) {
            AcquireResult::Reserved(piece) => piece,
            other => panic!("expected Reserved, got {other:?}"),
        }
    }

    /// FramePlayer patch: claim every chunk of `piece` for `peer`, as its pass through it would.
    fn claim_all(tracker: &PieceTracker, piece: ValidPieceIndex, peer: PeerHandle) {
        for chunk in tracker.chunks().get_lengths().iter_chunk_infos(piece) {
            tracker.chunk_turn(piece, peer, &chunk, true);
        }
    }

    /// FramePlayer patch: make every claim on `piece` look `age` old.
    fn age_claims(tracker: &PieceTracker, piece: ValidPieceIndex, age: Duration) {
        let info = tracker.get_inflight(piece).unwrap();
        for c in info.claimed.lock().slots.iter_mut().flatten() {
            c.at = Instant::now().checked_sub(age).unwrap();
        }
    }

    #[test]
    fn helpers_join_a_critical_piece_up_to_the_limit_and_only_once() {
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(5));
        let piece = reserve_first(&mut tracker, peer(1));
        claim_all(&tracker, piece, peer(1));
        let critical = [piece];
        // The owner itself does not join its own piece.
        assert_eq!(tracker.try_join_critical(peer(1), &critical, |_| true), None);
        // A peer that lacks the piece cannot help.
        assert_eq!(tracker.try_join_critical(peer(2), &critical, |_| false), None);
        for id in 2..=4 {
            assert_eq!(tracker.try_join_critical(peer(id), &critical, |_| true), Some((piece, true)));
            assert!(tracker.is_assigned_to(piece, peer(id)));
        }
        // No more than MAX_HELPERS, and a helper asking again is not added twice (it may come back
        // to the piece, `the_last_chunks_of_a_piece_race_between_two_fetchers_and_no_more`).
        assert_eq!(tracker.try_join_critical(peer(5), &critical, |_| true), None);
        tracker.try_join_critical(peer(2), &critical, |_| true);
        assert_eq!(tracker.get_inflight(piece).unwrap().helpers, vec![peer(2), peer(3), peer(4)]);
        // A piece that is not in flight is reserved the usual way, not joined.
        let queued = tracker.chunks().get_lengths().validate_piece_index(1).unwrap();
        assert_eq!(tracker.try_join_critical(peer(5), &[queued], |_| true), None);
    }

    #[test]
    fn a_helper_takes_over_a_piece_whose_owner_dies() {
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(5));
        let piece = reserve_first(&mut tracker, peer(1));
        assert_eq!(tracker.try_join_critical(peer(2), &[piece], |_| true), Some((piece, true)));
        // Nothing goes back to the queue: the helper is the owner now.
        assert_eq!(tracker.release_pieces_owned_by(peer(1)), 0);
        assert!(tracker.is_inflight(piece));
        assert_eq!(tracker.get_inflight(piece).unwrap().peer, peer(2));
        assert!(!tracker.is_assigned_to(piece, peer(1)));
        // And with no helper left, the piece is requeued as before.
        assert_eq!(tracker.release_pieces_owned_by(peer(2)), 1);
        assert!(!tracker.is_inflight(piece));
    }

    /// FramePlayer patch: a piece of four chunks reserved for `owner`, and its chunks.
    fn four_chunk_piece(
        owner: PeerHandle,
    ) -> (PieceTracker, ValidPieceIndex, Vec<librqbit_core::lengths::ChunkInfo>) {
        let mut tracker = PieceTracker::new(make_chunk_tracker_with(4 * 16384, 2));
        let piece = tracker.chunks().get_lengths().validate_piece_index(0).unwrap();
        tracker.reserve_piece(piece, owner);
        let chunks = tracker.chunks().get_lengths().iter_chunk_infos(piece).collect();
        (tracker, piece, chunks)
    }

    fn arrive(tracker: &mut PieceTracker, chunk: &librqbit_core::lengths::ChunkInfo) {
        let data = vec![0u8; chunk.size as usize];
        tracker.mark_chunk_downloaded(&Piece::from_data(chunk.piece_index.get(), chunk.offset, &data));
    }

    #[test]
    fn fetchers_of_a_shared_piece_split_its_chunks() {
        let (owner, helper) = (peer(1), peer(2));
        let (mut tracker, piece, chunks) = four_chunk_piece(owner);
        assert_eq!(tracker.try_join_critical(helper, &[piece], |_| true), Some((piece, true)));

        // The owner asks for chunk 0; the helper, from the far end, for chunk 3.
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[0], true), ChunkTurn::Request);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[3], true), ChunkTurn::Request);
        // Neither asks for what the other has just asked for, nor again for its own.
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[3], false), ChunkTurn::Skip);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[0], false), ChunkTurn::Skip);
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[0], false), ChunkTurn::Skip);
        // The check before the waits records nothing: the chunk is still free for either...
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[1], false), ChunkTurn::Request);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[1], true), ChunkTurn::Request);
        // ...so the owner, back from its waits, finds the helper took it meanwhile.
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[1], true), ChunkTurn::Skip);
        // An arrived chunk is skipped by everyone.
        arrive(&mut tracker, &chunks[3]);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[3], false), ChunkTurn::Skip);
    }

    #[test]
    fn the_last_chunks_of_a_piece_race_between_two_fetchers_and_no_more() {
        let (owner, h1, h2, h3) = (peer(1), peer(2), peer(3), peer(4));
        let (mut tracker, piece, chunks) = four_chunk_piece(owner);
        for h in [h1, h2, h3] {
            assert_eq!(tracker.try_join_critical(h, &[piece], |_| true), Some((piece, true)));
        }
        // The owner has asked for the first half: the helper does not ask for it again...
        for chunk in &chunks[..2] {
            assert_eq!(tracker.chunk_turn(piece, owner, chunk, true), ChunkTurn::Request);
        }
        assert_eq!(tracker.chunk_turn(piece, h1, &chunks[0], false), ChunkTurn::Skip);
        // ...but comes back for the half nobody has, and takes it.
        assert_eq!(tracker.try_join_critical(h1, &[piece], |_| true), Some((piece, true)));
        for chunk in chunks[2..].iter().rev() {
            assert_eq!(tracker.chunk_turn(piece, h1, chunk, true), ChunkTurn::Request);
        }
        // Every chunk asked for: the end of the piece. One more fetcher may race each chunk...
        assert_eq!(tracker.chunk_turn(piece, h2, &chunks[0], true), ChunkTurn::Request);
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[3], true), ChunkTurn::Request);
        // ...and only one: a third waits until the chunk goes unanswered for STALE_CLAIM.
        assert_eq!(tracker.chunk_turn(piece, h3, &chunks[0], false), ChunkTurn::Skip);
        assert_eq!(tracker.chunk_turn(piece, h1, &chunks[0], false), ChunkTurn::Skip);
        age_claims(&tracker, piece, STALE_CLAIM);
        // The stale request is replaced: h3 asks, and the race starts over with room for one more.
        assert_eq!(tracker.chunk_turn(piece, h3, &chunks[0], true), ChunkTurn::Request);
        assert_eq!(tracker.chunk_turn(piece, h2, &chunks[0], true), ChunkTurn::Request);
        assert_eq!(tracker.chunk_turn(piece, h1, &chunks[0], false), ChunkTurn::Skip);
        // A fetcher does not ask twice for its own chunk while the request is fresh; once it is
        // stale it may, since the request may have been cancelled under the claim.
        assert_eq!(tracker.chunk_turn(piece, h3, &chunks[0], false), ChunkTurn::Skip);
        assert_eq!(tracker.chunk_turn(piece, h1, &chunks[2], false), ChunkTurn::Request);
        // An arrived chunk is nobody's to ask for.
        arrive(&mut tracker, &chunks[1]);
        assert_eq!(tracker.chunk_turn(piece, h2, &chunks[1], false), ChunkTurn::Skip);
    }

    #[test]
    fn a_peer_that_loses_the_piece_leaves_its_chunks_to_the_others() {
        let (owner, helper) = (peer(1), peer(2));
        let (mut tracker, piece, chunks) = four_chunk_piece(owner);
        assert_eq!(tracker.try_join_critical(helper, &[piece], |_| true), Some((piece, true)));
        claim_all(&tracker, piece, owner);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[0], true), ChunkTurn::Request);
        // The owner dies: the helper owns the piece, and the owner's requests — gone with it —
        // no longer keep anybody off its chunks, nor count towards the end of the piece.
        assert_eq!(tracker.release_pieces_owned_by(owner), 0);
        assert_eq!(tracker.get_inflight(piece).unwrap().peer, helper);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[0], false), ChunkTurn::Skip);
        for chunk in &chunks[1..] {
            assert_eq!(tracker.chunk_turn(piece, helper, chunk, true), ChunkTurn::Request);
        }
        assert!(tracker.get_inflight(piece).unwrap().claimed.lock().end_of_piece());
    }

    #[test]
    fn a_piece_nobody_shares_is_requested_whole() {
        let owner = peer(1);
        let (tracker, piece, chunks) = four_chunk_piece(owner);
        for chunk in &chunks {
            assert_eq!(tracker.chunk_turn(piece, owner, chunk, false), ChunkTurn::Request);
            assert_eq!(tracker.chunk_turn(piece, owner, chunk, true), ChunkTurn::Request);
        }
        assert!(!tracker.is_shared(piece));
    }

    #[test]
    fn a_fetcher_leaves_a_piece_that_is_no_longer_its_own() {
        let (owner, helper, stranger) = (peer(1), peer(2), peer(3));
        let (mut tracker, piece, chunks) = four_chunk_piece(owner);
        assert_eq!(tracker.chunk_turn(piece, stranger, &chunks[0], false), ChunkTurn::Leave);
        assert_eq!(tracker.try_join_critical(helper, &[piece], |_| true), Some((piece, true)));
        // Completed: out of inflight for both.
        tracker.take_inflight(piece);
        assert_eq!(tracker.chunk_turn(piece, owner, &chunks[1], false), ChunkTurn::Leave);
        assert_eq!(tracker.chunk_turn(piece, helper, &chunks[2], false), ChunkTurn::Leave);
    }

    #[test]
    fn a_shared_piece_that_fails_its_hash_is_fetched_alone_until_it_passes() {
        let (owner, helper) = (peer(1), peer(2));
        let (mut tracker, piece, _) = four_chunk_piece(owner);
        assert_eq!(tracker.try_join_critical(helper, &[piece], |_| true), Some((piece, true)));
        assert!(tracker.is_shared(piece));
        tracker.take_inflight(piece);
        tracker.mark_shared_piece_hash_failed(piece);
        assert!(!tracker.chunks().is_piece_have(piece));

        // The next attempt is one peer's: nobody may join it, and the claims start over.
        tracker.reserve_piece(piece, owner);
        assert!(!tracker.is_shared(piece));
        assert_eq!(tracker.try_join_critical(helper, &[piece], |_| true), None);

        // Once it checks out, the rule is gone with it.
        tracker.take_inflight(piece);
        tracker.mark_piece_hash_ok(piece);
        assert!(tracker.solo.is_empty());
    }

    #[test]
    fn test_new_piece_tracker() {
        let chunks = make_test_chunk_tracker(10);
        let tracker = PieceTracker::new(chunks);
        assert_eq!(tracker.inflight_count(), 0);
    }

    #[test]
    fn test_reserve_piece_from_queue() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true, // Peer has all pieces
            can_steal: |_| true,
        });

        // Should reserve piece 0 (first in queue)
        match result {
            AcquireResult::Reserved(piece) => {
                assert_eq!(piece.get(), 0);
                assert!(tracker.is_inflight(piece));
                assert_eq!(tracker.inflight_count(), 1);
            }
            _ => panic!("Expected Reserved, got {:?}", result),
        }
    }

    #[test]
    fn test_reserve_filters_by_peer_has_piece() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        // Peer only has piece 2 and later
        // Note: iter_queued_pieces iterates in order: first, last, middle
        // So for 0..5: 0, 4, 1, 2, 3
        // With filter >= 2, we get 4 first (skips 0, takes 4)
        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |p| p.get() >= 2,
            can_steal: |_| true,
        });

        match result {
            AcquireResult::Reserved(piece) => {
                // Got piece 4 (first one peer has in iteration order)
                assert!(piece.get() >= 2, "Should have gotten a piece >= 2");
            }
            _ => panic!("Expected Reserved, got {:?}", result),
        }
    }

    #[test]
    fn test_complete_piece() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        // Reserve a piece first
        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        });

        let piece = match result {
            AcquireResult::Reserved(p) => p,
            _ => panic!("Expected Reserved"),
        };

        // Complete the piece (take_inflight + hash check + mark_piece_hash_ok)
        let duration = tracker.take_inflight(piece);
        assert!(duration.is_some());
        assert!(!tracker.is_inflight(piece));
        // Simulate successful hash check
        tracker.mark_piece_hash_ok(piece);
        assert!(tracker.chunks().is_piece_have(piece));
    }

    #[test]
    fn test_fail_piece_requeues() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        // Reserve piece 0
        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        });

        let piece = match result {
            AcquireResult::Reserved(p) => p,
            _ => panic!("Expected Reserved"),
        };

        assert!(tracker.is_inflight(piece));

        // Fail the piece (take_inflight + hash check fails + mark_piece_hash_failed)
        let duration = tracker.take_inflight(piece);
        assert!(duration.is_some());
        // Simulate failed hash check
        tracker.mark_piece_hash_failed(piece);

        // Should no longer be in-flight
        assert!(!tracker.is_inflight(piece));
        // Should not be in have
        assert!(!tracker.chunks().is_piece_have(piece));
        // Should be back in queue - verify by trying to reserve it again
        let result2 = tracker.acquire_piece(AcquireRequest {
            peer: peer(2),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |p| p == piece, // Only has the failed piece
            can_steal: |_| true,
        });

        match result2 {
            AcquireResult::Reserved(p) => assert_eq!(p, piece),
            _ => panic!("Expected piece to be re-reservable after fail"),
        }
    }

    #[test]
    fn test_release_pieces_owned_by_peer() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        let peer_a = peer(1);
        let peer_b = peer(2);

        // Peer A reserves first two pieces (order: 0, 4, 1, 2, 3)
        // So peer A gets pieces 0 and 4
        let piece_a1 = match tracker.acquire_piece(AcquireRequest {
            peer: peer_a,
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        }) {
            AcquireResult::Reserved(p) => p,
            _ => panic!("Expected Reserved"),
        };
        let piece_a2 = match tracker.acquire_piece(AcquireRequest {
            peer: peer_a,
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        }) {
            AcquireResult::Reserved(p) => p,
            _ => panic!("Expected Reserved"),
        };

        // Peer B reserves next piece
        let piece_b = match tracker.acquire_piece(AcquireRequest {
            peer: peer_b,
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        }) {
            AcquireResult::Reserved(p) => p,
            _ => panic!("Expected Reserved"),
        };

        assert_eq!(tracker.inflight_count(), 3);
        assert!(tracker.is_inflight(piece_a1));
        assert!(tracker.is_inflight(piece_a2));
        assert!(tracker.is_inflight(piece_b));

        // Peer A dies
        let released = tracker.release_pieces_owned_by(peer_a);
        assert_eq!(released, 2);
        assert_eq!(tracker.inflight_count(), 1); // Only peer B's piece remains

        // Verify peer B's piece is still in-flight
        assert!(tracker.is_inflight(piece_b));
        // Verify peer A's pieces are no longer in-flight
        assert!(!tracker.is_inflight(piece_a1));
        assert!(!tracker.is_inflight(piece_a2));
    }

    #[test]
    fn test_into_chunks_requeues_inflight() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        // Reserve pieces 0 and 1
        tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        });
        tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        });

        assert_eq!(tracker.inflight_count(), 2);

        // Convert back to chunks (simulates pause)
        let chunks = tracker.into_chunks();

        // Create a new tracker and verify pieces are back in queue
        let mut new_tracker = PieceTracker::new(chunks);
        let result = new_tracker.acquire_piece(AcquireRequest {
            peer: peer(2),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        });

        // Should get piece 0 again (was requeued)
        match result {
            AcquireResult::Reserved(p) => assert_eq!(p.get(), 0),
            _ => panic!("Expected to reserve piece 0 after into_chunks"),
        }
    }

    /// FramePlayer patch: every piece `peer(1)` is given, in order, until none is left.
    fn acquire_all(
        tracker: &mut PieceTracker,
        file_infos: &FileInfos,
        priority: &[u32],
        stream_from: &[(usize, usize)],
    ) -> Vec<u32> {
        let file_priorities = make_default_file_priorities(file_infos);
        let lengths = *tracker.chunks().get_lengths();
        let priority: Vec<_> = priority
            .iter()
            .map(|i| lengths.validate_piece_index(*i).unwrap())
            .collect();
        let mut order = Vec::new();
        loop {
            match tracker.acquire_piece_from(
                AcquireRequest {
                    peer: peer(1),
                    peer_avg_time: None,
                    priority_pieces: priority.iter().copied(),
                    file_priorities: &file_priorities,
                    file_infos,
                    peer_has_piece: |_| true,
                    can_steal: |_| true,
                },
                stream_from,
            ) {
                AcquireResult::Reserved(p) => order.push(p.get()),
                AcquireResult::NoneAvailable => return order,
                other => panic!("Expected Reserved, got {:?}", other),
            }
        }
    }

    /// FramePlayer patch: with no stream the queue is upstream's — first, last, then the rest
    /// from the start — and a stream at the start leaves it as it was.
    #[test]
    fn test_queue_order_without_a_stream_or_from_the_start() {
        let file_infos = make_test_file_infos(10);
        let upstream = vec![0, 9, 1, 2, 3, 4, 5, 6, 7, 8];
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(10));
        assert_eq!(acquire_all(&mut tracker, &file_infos, &[], &[]), upstream);
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(10));
        assert_eq!(
            acquire_all(&mut tracker, &file_infos, &[], &[(0, 0)]),
            upstream
        );
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(10));
        assert_eq!(
            acquire_all(&mut tracker, &file_infos, &[0, 1], &[(0, 0)]),
            vec![0, 1, 9, 2, 3, 4, 5, 6, 7, 8]
        );
    }

    /// FramePlayer patch: after a seek to the middle, once the stream's window is taken, the queue
    /// goes on from the stream's position and comes back for the part the seek skipped last.
    #[test]
    fn test_queue_order_after_a_seek_starts_at_the_stream() {
        let file_infos = make_test_file_infos(10);
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(10));
        assert_eq!(
            acquire_all(&mut tracker, &file_infos, &[5, 6], &[(0, 5)]),
            vec![5, 6, 0, 9, 7, 8, 1, 2, 3, 4]
        );
    }

    /// FramePlayer patch: several streams on one file — the earliest decides, so only what lies
    /// behind every reader waits for the end.
    #[test]
    fn test_queue_order_with_two_streams_follows_the_earliest() {
        let file_infos = make_test_file_infos(10);
        let mut tracker = PieceTracker::new(make_test_chunk_tracker(10));
        assert_eq!(
            acquire_all(&mut tracker, &file_infos, &[], &[(0, 7), (0, 3)]),
            vec![0, 9, 3, 4, 5, 6, 7, 8, 1, 2]
        );
    }

    /// FramePlayer patch: only the streamed file's order moves; a stream on another file, or one
    /// that names no file of this torrent, changes nothing here.
    #[test]
    fn test_queue_order_moves_only_the_streamed_file() {
        let piece_length = 16384u32;
        let lengths = Lengths::new(piece_length as u64 * 12, piece_length).unwrap();
        let bf_len = lengths.piece_bitfield_bytes();
        let have = BF::from_boxed_slice(vec![0u8; bf_len].into_boxed_slice());
        let mut selected = BF::from_boxed_slice(vec![0u8; bf_len].into_boxed_slice());
        for i in 0..12 {
            selected.set(i, true);
        }
        let file = |name: &str, range: std::ops::Range<u32>| crate::file_info::FileInfo {
            relative_filename: name.into(),
            offset_in_torrent: range.start as u64 * piece_length as u64,
            len: range.len() as u64 * piece_length as u64,
            piece_range: range,
            attrs: Default::default(),
        };
        let file_infos: FileInfos = vec![file("a.mkv", 0..6), file("b.mkv", 6..12)];
        let chunks = ChunkTracker::new(have.into_dyn(), selected, lengths, &file_infos).unwrap();
        let mut tracker = PieceTracker::new(chunks);
        assert_eq!(
            acquire_all(&mut tracker, &file_infos, &[], &[(1, 9), (7, 2)]),
            vec![0, 5, 1, 2, 3, 4, 6, 11, 9, 10, 7, 8]
        );
    }

    #[test]
    fn test_priority_pieces_checked_first() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        // Priority pieces: piece 3, then piece 2
        let piece3 = tracker
            .chunks()
            .get_lengths()
            .validate_piece_index(3)
            .unwrap();
        let piece2 = tracker
            .chunks()
            .get_lengths()
            .validate_piece_index(2)
            .unwrap();
        let priority = vec![piece3, piece2];

        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: priority.into_iter(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        });

        // Should get piece 3 (first priority piece)
        match result {
            AcquireResult::Reserved(p) => assert_eq!(p.get(), 3),
            _ => panic!("Expected Reserved(3), got {:?}", result),
        }
    }

    #[test]
    fn test_none_available_when_no_pieces() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        // Peer has no pieces
        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer(1),
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| false, // Peer has nothing
            can_steal: |_| true,
        });

        match result {
            AcquireResult::NoneAvailable => {}
            _ => panic!("Expected NoneAvailable, got {:?}", result),
        }
    }

    #[test]
    fn test_take_inflight_nonexistent_piece_returns_none() {
        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);
        let piece = tracker
            .chunks()
            .get_lengths()
            .validate_piece_index(0)
            .unwrap();

        // Try to take a piece that's not in-flight
        let result = tracker.take_inflight(piece);
        assert!(result.is_none());
    }

    #[test]
    fn test_steal_only_pieces_peer_has() {
        // This test verifies the fix for a bug where try_steal didn't check
        // if the stealing peer actually has the piece in their bitfield.
        // Without this check, a peer could "steal" a piece they can't download,
        // leaving it stuck in inflight forever.

        let chunks = make_test_chunk_tracker(5);
        let mut tracker = PieceTracker::new(chunks);

        let file_infos = make_test_file_infos(5);
        let file_priorities = make_default_file_priorities(&file_infos);

        let peer_a = peer(1);
        let peer_b = peer(2);

        // Peer A reserves pieces 0 and 4 (first two in iteration order)
        let piece_0 = match tracker.acquire_piece(AcquireRequest {
            peer: peer_a,
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        }) {
            AcquireResult::Reserved(p) => {
                assert_eq!(p.get(), 0);
                p
            }
            _ => panic!("Expected Reserved"),
        };

        let piece_4 = match tracker.acquire_piece(AcquireRequest {
            peer: peer_a,
            peer_avg_time: None,
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |_| true,
            can_steal: |_| true,
        }) {
            AcquireResult::Reserved(p) => {
                assert_eq!(p.get(), 4);
                p
            }
            _ => panic!("Expected Reserved"),
        };

        // Sleep briefly so pieces become stealable
        std::thread::sleep(Duration::from_millis(5));

        // Peer B tries to acquire with:
        // - Very short avg_time (1ms) so 3x threshold = 3ms < 5ms elapsed
        // - peer_has_piece returns true ONLY for piece 4, NOT piece 0
        let result = tracker.acquire_piece(AcquireRequest {
            peer: peer_b,
            peer_avg_time: Some(Duration::from_millis(1)),
            priority_pieces: std::iter::empty(),
            file_priorities: &file_priorities,
            file_infos: &file_infos,
            peer_has_piece: |p| p.get() == 4, // Peer B only has piece 4
            can_steal: |_| true,
        });

        // Should steal piece 4 (which peer B has), NOT piece 0 (which peer B doesn't have)
        match result {
            AcquireResult::Stolen { piece, from_peer } => {
                assert_eq!(piece, piece_4, "Should steal piece 4 (the one peer B has)");
                assert_eq!(from_peer, peer_a);
                // Verify piece 0 is still owned by peer A (wasn't stolen)
                assert_eq!(tracker.get_inflight(piece_0).unwrap().peer, peer_a);
            }
            _ => panic!("Expected Stolen, got {:?}", result),
        }
    }
}
