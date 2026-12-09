/**
 * Adding a torrent to the session and letting go of it: the resolve, what its
 * failure says to the viewer, and the release that stops the peer traffic once
 * nothing is watching.
 */

import { torrentAdd, torrentKeep, torrentRelease } from '$host/torrents';

import { t } from '../i18n.svelte';
import { player } from '../player.svelte';
import { parseTorrentUrl } from '../source';
import { latest } from '../latest';
import { askAboutVpn, effectiveRoute, torrentPrefs } from './prefs.svelte';
import { type TorrentInfo, torrent } from './state.svelte';

/**
 * Resolve a magnet (or a `.torrent` URL) into its file list.
 *
 * Throws with a short reason the caller turns into a sentence — `resolve_timeout`
 * for a swarm that never answered, anything else for librqbit's own message.
 */
export async function addTorrent(source: string): Promise<TorrentInfo> {
  // Before the resolve clock starts: the question is the viewer's time, not
  // the swarm's.
  await askAboutVpn();
  const run = resolves.begin();
  torrent.resolving = true;
  torrent.resolvingSince = Date.now();
  try {
    // One object rather than a field per preference: Rust compares it whole to
    // decide whether the live session can be reused, and a value left out here
    // would be a session quietly running with the previous one.
    const info = await torrentAdd<TorrentInfo>({
      source,
      prefs: {
        seeding: torrentPrefs.seeding,
        portForward: torrentPrefs.portForward,
        proxy: torrentPrefs.proxy,
        encryption: torrentPrefs.encryption,
        route: effectiveRoute(),
      },
    });
    // Only the newest resolve is the torrent the page follows. One overtaken
    // by a newer resolve (or let go of) is its caller's to use or drop:
    // written here it replaced the newer one under a film already loading,
    // and kept a result nobody plays open (`keepTorrents`).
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

let keptKey: string | null = null;

/**
 * Tell the host which torrents the page has open: what keeps its session — the
 * listening port, the DHT, the router mapping — up (torrent/session.rs
 * `stop_when_idle`). Once the set is empty the session stops after the host's
 * grace, and the next add builds it again.
 *
 * `wanted` is the whole of it, from an effect in `trackTorrentPlayback`: the
 * torrent the page follows (`torrent.info`), the one mpv plays, the one the
 * file picker shows. **Said whole, not as an add and a release per torrent**,
 * because the per-torrent version had a way to go wrong for every way a
 * torrent leaves the page: mpv leaving one for another torrent's file, a
 * picker dismissed, a resolve overtaken by a newer one, a release arriving
 * after the same torrent was opened again. The host applies these in the
 * order they are made (a plain call), and only a change is sent.
 *
 * `playing` is mpv's current file, the one being read: its torrent is the only
 * one the host starts again after pausing it, and only while that file still
 * needs data. One held only by the picker or by `torrent.info`, or played from
 * a file already on disk, stays paused, or its old selection would download
 * while the viewer is choosing or watching another episode.
 */
export function keepTorrents(
  wanted: ReadonlySet<string>,
  playing: { infoHash: string; index: number } | null = null,
) {
  const hashes = [...wanted].map((h) => h.toLowerCase()).sort();
  const play = playing ? { infoHash: playing.infoHash.toLowerCase(), index: playing.index } : null;
  const key = `${hashes.join(',')}|${play ? `${play.infoHash}/${play.index}` : ''}`;
  if (key === keptKey) return;
  keptKey = key;
  void torrentKeep({ infoHashes: hashes, playing: play }).catch(() => {});
}

/**
 * Let go of a torrent an open brought back and will not play: no video in it,
 * its file picker dismissed, a room's file not in it. Only while it is still
 * the torrent the page follows and not the one mpv plays — a newer open or the
 * film on screen is somebody else's. Without this `torrent.info` kept naming
 * it, and what the page has open (`keepTorrents`) kept the host's session up
 * for it.
 */
export function letGoOf(info: TorrentInfo) {
  const playing = player.filePath ? parseTorrentUrl(player.filePath)?.infoHash : undefined;
  if (torrent.info?.info_hash === info.info_hash && playing !== info.info_hash) void releaseTorrent();
}
