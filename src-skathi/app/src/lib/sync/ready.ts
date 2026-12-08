/**
 * Whether this player is holding the room up.
 *
 * A leaf with the arithmetic and none of the plumbing, for the same reason
 * `drift.ts` is one: **both ways of being wrong here are silent.** Report busy
 * when you are not and an evening stops for a wait that has already ended —
 * bounded only by the relay's 45-second grace, and reported as "the film keeps
 * pausing". Report ready when you are not and the room plays on without you,
 * which is the half a viewer cannot even diagnose: their own window is black and
 * everybody else's film is running.
 *
 * Both had happened, in the same feature, at the same time — which is what a
 * condition written inline in an effect and read by nobody gets you.
 */
import type { ReadyReason } from './protocol';

export interface Readiness {
  /// mpv has a file. **Set the moment a load is *issued*** — `filename` and
  /// `path` are filled in before the demuxer has opened anything — so this is
  /// "something was asked for", not "something is playing".
  hasFile: boolean;
  /// ...and mpv has actually started producing frames for the file it has. The
  /// distinction is the whole of the second bug above: a torrent whose first
  /// byte never arrives satisfies `hasFile` for ever.
  playing: boolean;
  /// Playback stopped waiting for the network (`paused-for-cache`).
  stalled: boolean;
  /// Fetching whatever the room switched to.
  opening: boolean;
  /// ...and that is a magnet resolve, the one wait with nothing to count.
  resolving: boolean;
  /// That attempt failed and nothing will retry it by itself.
  failed: boolean;
  /// A file this viewer opened themselves, in the room, could not be opened:
  /// mpv is left with nothing, and the player is on its way back to the room's
  /// film. Not the room's film failing (`failed`), and not a wait either —
  /// counted as one, the room froze for the 45 s grace and then named the
  /// viewer late ("Waiting for you") over a load that had already ended.
  ownFailed: boolean;
  /// The room is watching something this player cannot open at all — a local
  /// file, or one somebody has hidden.
  unopenable: boolean;
  /// The room is watching something. A viewer sitting on the start screen of a
  /// room where nothing is playing is not holding anybody up — there is nothing
  /// to be ready *for* — and reporting otherwise made creating a room from the
  /// start screen announce "waiting for you" about a wait that did not exist
  /// and could not end.
  roomHasContent: boolean;
  /// The viewer chose to watch something other than the room's film (`sync.own`).
  /// Nothing they do is the room's, so nothing they wait for is either.
  elsewhere: boolean;
  /// The swarm feeding the room's torrent here, while it is what is being
  /// waited on; null for anything else. What turns "buffering" into a reason
  /// somebody can act on.
  swarm: Swarm | null;
}

/** What the torrent poll knows, as much of it as a reason needs. */
export interface Swarm {
  /// Peers connected right now.
  peers: number;
  /// Addresses heard of — from the trackers, the DHT, other peers.
  seen: number;
  /// Bytes a second arriving.
  downBps: number;
  /// Bytes a second the film needs at the room's speed, or 0 when not known.
  needBps: number;
}

/**
 * Why a torrent is slow, from its counters, or null when they say nothing more
 * than "buffering".
 *
 * The three answers are three different things to do. Nobody in the swarm is a
 * release nobody seeds, or a network that lets no tracker and no DHT through;
 * addresses arriving while no connection is made is the signature of
 * BitTorrent being filtered (and of a machine nobody can dial — port
 * forwarding); a swarm that delivers slower than the film plays will catch up
 * with nothing, however long the room waits.
 */
export function swarmReason(s: Swarm): ReadyReason | null {
  if (s.peers === 0) return s.seen > 0 ? 'no-connect' : 'no-peers';
  if (s.needBps > 0 && s.downBps < s.needBps) return 'slow';
  return null;
}

/// A resolve counts a step of progress this often. See `progressOf`.
export const RESOLVE_STEP_MS = 15_000;

/**
 * The counter the relay watches while this player is not ready
 * (`ready.progress`): a larger one restarts its grace, so a member who is
 * getting somewhere is waited for and one who is stuck is let go.
 *
 * **What grows is what is getting somewhere**: bytes of the room's torrent on
 * disk here, or mpv's cache fill for anything else. A swarm with nobody in it
 * grows nothing, and the room lets that member go 45 s after they stopped
 * moving — and says why.
 *
 * **A resolve counts its own clock, and it is the one exception.** There is
 * nothing to count while a magnet resolves, and it is the wait the grace was too
 * short for: 45 s against a resolve that may take 90. But it has a deadline of
 * its own — it ends in a file or in a failure that stops holding the room by
 * itself — so a step every `RESOLVE_STEP_MS` keeps the room waiting exactly as
 * long as the resolve can last. The same rule as version 1's, word for word on
 * the wire.
 */
export function progressOf(p: { resolvingMs: number | null; bytes: number | null; cachePct: number | null }): number {
  if (p.resolvingMs !== null) return Math.max(0, Math.floor(p.resolvingMs / RESOLVE_STEP_MS));
  if (p.bytes !== null) return Math.max(0, Math.floor(p.bytes));
  return Math.max(0, Math.round(p.cachePct ?? 0));
}

/**
 * Whether the room may play, and what to tell it we are doing about it.
 *
 * The two answers come out of one function because they are one decision, and
 * because the second is what the first costs everybody else: a member who is
 * not ready freezes the film, and "loading" was all anybody else was told —
 * buffering, still looking for the torrent and having given up on it showed as
 * one word, which is the difference between waiting for somebody and waiting
 * for nothing. The reason travels even where we are ready, for the two cases
 * where the room should stop waiting *and* know why.
 */
export function readinessOf(s: Readiness): { ready: boolean; reason: ReadyReason } {
  // Opening the room's content outranks everything: the film still on screen is
  // the previous one, and it is about to be replaced. It also outranks the
  // previous attempt's verdict, which is what `failed` and `unopenable` are.
  if (s.opening) return { ready: false, reason: s.resolving ? 'resolving' : 'opening' };
  // Watching something else by choice. Ready, because the room must not wait
  // for a film this viewer is not watching — and said, because "ready" alone
  // reads to the others as watching with them.
  if (s.elsewhere) return { ready: true, reason: 'elsewhere' };
  if (!s.hasFile) {
    // Nothing open. Holding the room until we have what it is watching is the
    // whole point of readiness — but only while that wait can end. Three things
    // end it: there is nothing to open, there is nothing we *can* open, or we
    // tried and could not. The last is the same case as the second wearing a
    // different hat — the magnet will not resolve on the next tick either — and
    // leaving it out is what left a guest reporting "buffering" for the rest of
    // the session after a swarm timed out on them.
    if (!s.roomHasContent) return { ready: true, reason: '' };
    if (s.unopenable) return { ready: true, reason: 'unopenable' };
    if (s.failed || s.ownFailed) return { ready: true, reason: 'failed' };
    return { ready: false, reason: 'opening' };
  }
  // A file is open: busy until frames are coming, and busy again whenever they
  // stop coming for the network. Nothing is said about the room's own content
  // here even after a failure — this viewer is watching something, and what the
  // others need from them is a position, not an excuse.
  if (!s.playing || s.stalled) return { ready: false, reason: (s.swarm && swarmReason(s.swarm)) ?? 'buffering' };
  return { ready: true, reason: '' };
}

/// The half of `readinessOf` most of the tests are about.
export function isBusy(s: Readiness): boolean {
  return !readinessOf(s).ready;
}
