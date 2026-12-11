/**
 * Adding a torrent to the session and letting go of it: the resolve, what its
 * failure says to the viewer, and the release that stops the peer traffic once
 * nothing is watching.
 */

import { torrentAdd, torrentKeep, torrentRelease } from '$host/torrents';

import { t } from '../i18n.svelte';
import { latest, type Attempt } from '../latest';
import { startPlayer } from '../player/session';
import { askAboutVpn, effectiveRoute, torrentPrefs } from './prefs.svelte';
import { forgettingDone } from './forgetting';
import { type TorrentInfo, torrent } from './state.svelte';

/**
 * Resolve a magnet (or a `.torrent` URL) into its file list.
 *
 * Throws with a short reason the caller turns into a sentence — `resolve_timeout`
 * for a swarm that never answered, anything else for librqbit's own message.
 */
export async function addTorrent(
  source: string,
  opts: { claim?: Attempt; player?: boolean } = {},
): Promise<TorrentInfo> {
  // mpv is created on the first open, and every torrent route to playback
  // comes through here: started now, alongside the VPN question, and waited
  // for before the session is touched — a player that cannot start (its error
  // is on screen) does not start a swarm, whichever way it was asked for. A
  // caller that plays nothing (replacing a torrent's record) says so.
  const ready = opts.player === false ? Promise.resolve(true) : startPlayer();
  // Before the resolve clock starts: the question is the viewer's time, not
  // the swarm's.
  await askAboutVpn();
  if (!(await ready)) throw new Error('mpv is not initialized');
  // The open this is a step of (`beginOpen`), overtaken during those waits:
  // no session work for it. Its caller sees the claim stale and says nothing.
  if (opts.claim?.stale) throw new Error('superseded');
  const run = resolves.begin();
  torrent.resolving = true;
  torrent.resolvingSince = Date.now();
  try {
    // After `resolving` is up, so a Tracks cleanup checked from now on holds back, and one already
    // under way is finished before this add can find the torrent it is removing.
    await forgettingDone();
    // The open this is a step of, let go of while it waited (`abandonOpening`): no session work for
    // it, as before the wait. Only the claim says so: a newer resolve (`run.stale`) decides who
    // publishes, not whether a record-only add (`updateTorrent`) still has to reach the host.
    if (opts.claim?.stale) throw new Error('superseded');
    const info = await torrentAdd<TorrentInfo>({ source, prefs: sessionPrefs() });
    opens.push(info.info_hash.toLowerCase());
    // Only the newest resolve is the torrent the page follows. One overtaken
    // by a newer resolve (or let go of) is its caller's to use or drop:
    // written here it replaced the newer one under a film already loading.
    if (!run.stale) torrent.info = info;
    return info;
  } finally {
    // Only the newest resolve may say that resolving is over: one that was
    // let go of (`forgetResolve`) or overtaken would otherwise take the flag
    // down under the one still running.
    if (!run.stale) torrent.resolving = false;
  }
}

const resolves = latest();

/// Every torrent this page added to be opened, in order, for the run: hashes only, never stored.
const opens: string[] = [];

/**
 * A mark in the opens: `has(hash)` says whether the page added that torrent to open it at any moment
 * after the mark, even if it has been closed again since. The catalog's Tracks look takes one when
 * it starts, so that a release the viewer watched during the look is never removed after it
 * (`probe.svelte.ts`).
 */
export function openedSince(): { has(hash: string): boolean } {
  const from = opens.length;
  return { has: (hash) => opens.indexOf(hash.toLowerCase(), from) >= 0 };
}

/**
 * What every add hands the session. One object rather than a field per
 * preference: Rust compares it whole to decide whether the live session can be
 * reused, and a value left out would be a session quietly running with the
 * previous one. Shared by `addTorrent` and the catalog's tracks probe
 * (`probe.svelte.ts`), so the two can never build two sessions.
 */
export function sessionPrefs() {
  return {
    seeding: torrentPrefs.seeding,
    portForward: torrentPrefs.portForward,
    proxy: torrentPrefs.proxy,
    encryption: torrentPrefs.encryption,
    route: effectiveRoute(),
  };
}

/**
 * Stop waiting for a resolve the viewer walked away from.
 *
 * The lookup itself is not cancelled — it runs inside `torrent_add` for up to
 * `RESOLVE_TIMEOUT` — but nothing on screen may go on saying it is under way:
 * the link box keeps its field disabled and the loading plate prints "looking
 * for the torrent" for as long as this flag stands.
 */
export function forgetResolve() {
  resolves.begin();
  torrent.resolving = false;
}

/**
 * Turn what `addTorrent` threw into a sentence.
 *
 * One place rather than one per caller, because there are two now — the link
 * box and the room panel — and the distinction worth keeping is the same on
 * both: **a swarm that never answered is a fact about the torrent**, and "try a
 * different magnet" is different advice from librqbit's own message. The room
 * used to log its reason to the console and show a bare "could not open it",
 * which is the one thing a viewer whose window is empty cannot act on.
 */
export function torrentFailureText(e: unknown): string {
  const reason = String(e);
  if (reason === 'resolve_timeout') return t('torrent.timeout');
  // The route could not be honoured. Said as itself rather than as a failure
  // to open: falling back to the system route would send the traffic exactly
  // where the viewer asked it not to go, so the torrent is refused instead.
  if (reason === 'route_no_direct') return t('torrent.route_no_direct');
  if (reason.startsWith('route_missing:')) {
    return t('torrent.route_missing', { name: reason.slice('route_missing:'.length) });
  }
  return t('torrent.failed', { reason });
}

/**
 * Stop feeding a torrent that is no longer being watched.
 *
 * Pausing rather than deleting: the pieces stay in the cache, so re-opening the
 * same magnet continues from where it stopped. What must not survive is the
 * peer traffic — uploading to strangers after the film is closed is not
 * something a video player may do quietly.
 */
export async function releaseTorrent() {
  const hash = torrent.info?.info_hash;
  torrent.info = null;
  torrent.status = null;
  if (hash) await torrentRelease({ infoHash: hash }).catch(() => {});
}

/// What was last said to the host; null until the first report, which is
/// always sent: after a page reload the host still holds the previous page's
/// set, and an empty first report deduplicated against an assumed empty one
/// would leave it there.
let sent: { hashes: string[]; key: string } | null = null;
let shrinkTimer: ReturnType<typeof setTimeout> | undefined;

/// How long a torrent stays in the set after nothing holds it any more: the
/// gap between one file of a season and the next, when mpv has no file, is
/// far shorter, and without it every episode change paused the torrent and
/// dropped its peers. The start screen's own wait (bridge.svelte.ts).
export const KEEP_GRACE_MS = 300;

/**
 * Tell the host which torrents the page has open: what keeps its session — the
 * listening port, the DHT, the router mapping — up (torrent/session.rs
 * `stop_when_idle`), and what it pauses (whatever leaves the set). Once the set
 * is empty the session stops after the host's grace, and the next add builds
 * it again.
 *
 * **The set is derived, never edited.** `wanted` is recomputed from what is on
 * screen, by an effect in `trackTorrentPlayback`: the torrent of mpv's file,
 * the one a load is being made of (`opening.attempting` while it is under
 * way), the one the file picker shows. Nothing releases a torrent from it:
 * one stops being in it when nothing on screen holds it any more. Every
 * imperative release tried before — a per-torrent add and release, a
 * hold count, then releases at each place a torrent could be let go of (a
 * dismissed picker, a failed load, an overtaken resolve, a room that moved
 * on) — had a race of its own: a release lost while a newer resolve ran, a
 * stale one clearing a newer open of the same torrent. Derived, a failed load
 * stops contributing when it ends, and a newer open of the same torrent is in
 * the set because it is on screen. The resolve itself is held by the host
 * (`adding`); a torrent just resolved is added paused, so the moment between
 * the answer and the load or the picker costs nothing.
 *
 * A torrent joins at once and leaves after `KEEP_GRACE_MS`: what is said at
 * once is the new set with the departing ones still in it, and the new set
 * alone follows after the grace; any recompute in between replaces what is
 * pending, so one that comes back within it never left. The host applies these in the order they are made (a plain
 * call), and only a change is sent.
 *
 * `playing` is mpv's current file, the one being read: its torrent is the only
 * one the host starts again after pausing it, and only while that file still
 * needs data. One held only by the picker or a load under way, or played from
 * a file already on disk, stays paused, or its old selection would download
 * while the viewer is choosing or watching another episode.
 */
export function keepTorrents(
  wanted: ReadonlySet<string>,
  playing: { infoHash: string; index: number } | null = null,
) {
  const hashes = [...wanted].map((h) => h.toLowerCase()).sort();
  const play = playing ? { infoHash: playing.infoHash.toLowerCase(), index: playing.index } : null;
  const key = keyOf(hashes, play);
  clearTimeout(shrinkTimer);
  shrinkTimer = undefined;
  if (key === sent?.key) return;
  const send = (set: string[]) => {
    const k = keyOf(set, play);
    if (k === sent?.key) return;
    sent = { hashes: set, key: k };
    void torrentKeep({ infoHashes: set, playing: play }).catch(() => {});
  };
  // What joins, and the file mpv plays, are said at once; what leaves stays
  // in what is said until the grace is over.
  const departing = (sent?.hashes ?? []).filter((h) => !hashes.includes(h));
  send(departing.length ? [...hashes, ...departing].sort() : hashes);
  if (departing.length) shrinkTimer = setTimeout(() => send(hashes), KEEP_GRACE_MS);
}

function keyOf(hashes: string[], play: { infoHash: string; index: number } | null): string {
  return `${hashes.join(',')}|${play ? `${play.infoHash}/${play.index}` : ''}`;
}
