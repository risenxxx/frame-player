/**
 * Whether this player is holding the room up.
 *
 * A leaf with the arithmetic and none of the plumbing, for the same reason
 * `drift.ts` is one: **both ways of being wrong here are silent.** Report busy
 * when you are not and an evening stops for a wait that has already ended —
 * bounded only by the relay's 45-second grace (counted from the last sign of
 * progress — `progressOf`), and reported as "the film keeps pausing". Report ready when you are not and the room plays on without you,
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
  /// That attempt failed and nothing will retry it by itself.
  failed: boolean;
  /// The room is watching something this player cannot open at all — a local
  /// file, or one somebody has hidden.
  unopenable: boolean;
  /// The room is watching something. A viewer sitting on the start screen of a
  /// room where nothing is playing is not holding anybody up — there is nothing
  /// to be ready *for* — and reporting otherwise made creating a room from the
  /// start screen announce "waiting for you" about a wait that did not exist
  /// and could not end.
  roomHasContent: boolean;
  /// The open is a magnet resolve — the one wait with nothing to count.
  resolving?: boolean;
  /// This viewer has a film open that is not the room's — they chose another
  /// one, or stayed on theirs. Nothing the room does applies to it, so they are
  /// not something the room should wait for.
  elsewhere?: boolean;
  /// The swarm feeding the file that is open, when it is a torrent.
  swarm?: Swarm | null;
}

/// A torrent's counters, as far as readiness cares.
export interface Swarm {
  peers: number;
  /// Addresses learned, connected or not.
  peersSeen: number;
  downBps: number;
  /// What playback consumes on average — the file's size over its length — or
  /// 0 when either is unknown.
  needBps: number;
}

/**
 * Why a torrent is what playback is waiting on, or null when the swarm is not
 * the explanation.
 *
 * The three answers a room can act on are three different conversations: nobody
 * has the film (`no-peers`), somebody has it and this machine cannot reach them
 * — a filtered network, a NAT that port forwarding would open (`no-connect`) —
 * or it arrives, slower than it plays (`slow`). "Buffering" said none of them.
 */
export function swarmReason(swarm: Swarm | null | undefined): ReadyReason | null {
  if (!swarm) return null;
  if (swarm.peers === 0) return swarm.peersSeen > 0 ? 'no-connect' : 'no-peers';
  if (swarm.needBps > 0 && swarm.downBps < swarm.needBps) return 'slow';
  return null;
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
    if (s.failed) return { ready: true, reason: 'failed' };
    return { ready: false, reason: 'opening' };
  }
  // Another film altogether. The room cannot be ready *for* them — nothing it
  // plays reaches their screen — so they are no reason to stop it, and saying
  // where they are is what the others need: "elsewhere", not "loading".
  if (s.elsewhere && s.roomHasContent) return { ready: true, reason: 'elsewhere' };
  // A file is open: busy until frames are coming, and busy again whenever they
  // stop coming for the network. Nothing is said about the room's own content
  // here even after a failure — this viewer is watching something, and what the
  // others need from them is a position, not an excuse.
  if (!s.playing || s.stalled) return { ready: false, reason: swarmReason(s.swarm) ?? 'buffering' };
  return { ready: true, reason: '' };
}

/// The half of `readinessOf` most of the tests are about.
export function isBusy(s: Readiness): boolean {
  return !readinessOf(s).ready;
}

/// A resolve counts a step of progress this often. See `progressOf`.
export const RESOLVE_STEP_MS = 15_000;

/**
 * The counter a not-ready report carries, which the relay compares with the
 * last one: a larger number restarts its grace (`ready.progress` on the wire).
 *
 * **What grows is what is getting somewhere**: the bytes of the file that have
 * arrived, or mpv's cache fill while it buffers something that is not a
 * torrent. A swarm with nobody in it grows nothing, so the room lets that
 * member go 45 s after they stopped moving — and says why.
 *
 * **A resolve counts its own clock, and it is the one exception.** There is
 * nothing to count while a magnet resolves, and it is the wait the grace was
 * too short for: 45 s against a resolve that may take 90. But it is a wait with
 * a deadline of its own — it ends in a file or in a failure that stops holding
 * the room by itself — so a step every `RESOLVE_STEP_MS` while it runs keeps
 * the room waiting exactly as long as the resolve can last, and no longer.
 */
export function progressOf(p: {
  resolvingMs: number | null;
  bytes: number | null;
  cachePct: number | null;
}): number {
  if (p.resolvingMs !== null) return Math.max(0, Math.floor(p.resolvingMs / RESOLVE_STEP_MS));
  if (p.bytes !== null) return Math.max(0, p.bytes);
  return Math.max(0, p.cachePct ?? 0);
}
