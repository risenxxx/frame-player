/**
 * The catalog's "Tracks": a release's audio and subtitles, read from its main file before anyone
 * watches it — what LAMPA gets from TorrServer's `/ffp`.
 *
 * Joining a swarm is the one thing in the catalog that announces this machine to strangers, so it
 * happens only on the viewer's click, and on the same terms as opening the torrent: the VPN question
 * first (`askAboutVpn`) and the one session the player keeps (`sessionPrefs`), never a second one.
 *
 * **Nothing here is the torrent the page follows.** `addTorrent` writes `torrent.info`, raises the
 * resolve state and starts mpv; a probe does none of it — it goes to the host directly, so a film
 * playing or opening behind the catalog is not overtaken by a look at another release.
 *
 * **The torrent is held for the read and no longer.** The session keeps a torrent running only while
 * its hash is in the page's keep set (`trackTorrentPlayback`, +page.svelte); `holding` is that hash
 * for exactly as long as the host reads the file's head, and once it is gone the reconciler pauses the
 * torrent, so the file does not go on downloading behind a list. "Watch" afterwards adds the same
 * hash again and finds it in the session.
 *
 * **A release that was only looked at leaves nothing behind.** The start screen lists the torrents
 * on disk, and the head this reads is written to the release's folder — so a look put the release
 * among the viewer's torrents as if it had been watched. Once the read is over, a release that was
 * not on disk before the look, and that nothing has opened since, is removed the way the start
 * screen's delete removes one (`torrentForget`: out of the session, then the folder). One that was
 * already there is the viewer's and stays.
 */

import { tick } from 'svelte';

import { torrentAdd, torrentForget, torrentList, torrentProbe } from '$host/torrents';

import { baseName } from '../format';
import { player } from '../player.svelte';
import { parseTorrentUrl } from '../source';
import { type TorrentOnDisk, withDeadline } from './disk';
import { torrentSubtitles, torrentVideos } from './files';
import { askAboutVpn } from './prefs.svelte';
import { sessionPrefs } from './session';
import { type TorrentInfo, torrent } from './state.svelte';
import { mainVideo, type TrackProbe } from './tracks';

export interface ProbeResult extends TrackProbe {
  /// Which file was read: in a season, one episode speaks for the rest.
  fileName: string;
  /// Subtitle files the release carries beside the video, by name; none of them is read.
  subtitleFiles: number;
}

class Probes {
  /// The info hashes being read right now, once per read under way: what `held()` adds to the keep set.
  holding = $state<string[]>([]);
}

export const probes = new Probes();

/// By info hash, for the run: a release looked at twice is answered at once. Never stored — it says
/// what somebody was looking at.
const results = new Map<string, ProbeResult>();

/** Where a probe failed, for the sentence: `add:` the swarm or the route, `read:` the file. */
export class ProbeError extends Error {
  constructor(
    readonly stage: 'add' | 'read',
    readonly reason: string,
  ) {
    super(`${stage}:${reason}`);
  }
}

/**
 * The tracks of the release `source` (a magnet). Throws a `ProbeError`: `add` with the reason the
 * torrent could not be added for (`resolve_timeout`, a route the session cannot honour), `read` with
 * `no_video`, `timeout` (the swarm did not hand the head over) or the host's own word.
 */
export async function probeTorrentTracks(source: string): Promise<ProbeResult> {
  await askAboutVpn();
  const before = await onDisk();
  let info: TorrentInfo;
  try {
    info = await torrentAdd<TorrentInfo>({ source, prefs: sessionPrefs() });
  } catch (e) {
    throw new ProbeError('add', String(e instanceof Error ? e.message : e));
  }
  const hash = info.info_hash;
  try {
    const known = results.get(hash);
    if (known) return known;
    const video = mainVideo(torrentVideos(info));
    if (!video) throw new ProbeError('read', 'no_video');
    return await read(info, video);
  } finally {
    if (!before.has(hash.toLowerCase())) void leaveNothing(hash);
  }
}

async function read(info: TorrentInfo, video: { url: string; path: string }): Promise<ProbeResult> {
  const hash = info.info_hash;
  probes.holding = [...probes.holding, hash];
  try {
    // The keep set follows `holding` in an effect; let it reach the session before the first read,
    // or the server's first request finds the torrent outside the set and pauses it again.
    await tick();
    const tracks = await torrentProbe<TrackProbe>({ url: video.url });
    const result: ProbeResult = {
      ...tracks,
      fileName: baseName(video.path),
      subtitleFiles: torrentSubtitles(info, video.path).length,
    };
    results.set(hash, result);
    return result;
  } catch (e) {
    const reason = String(e instanceof Error ? e.message : e);
    throw new ProbeError('read', reason.startsWith('timeout') ? 'timeout' : reason);
  } finally {
    // One occurrence: a second look at the same release may still be reading.
    const at = probes.holding.indexOf(hash);
    if (at >= 0) probes.holding = probes.holding.filter((_, i) => i !== at);
  }
}

/// The info hashes with a folder on disk, lower-cased (an older layout may spell them upper-case).
async function onDisk(): Promise<Set<string>> {
  const rows = await torrentList<TorrentOnDisk[]>().catch(() => [] as TorrentOnDisk[]);
  return new Set(rows.flatMap((r) => (r.info_hash ? [r.info_hash.toLowerCase()] : [])));
}

/// Whether the viewer has gone on to the release itself: mpv plays one of its files, it is the
/// torrent the page follows (a "Watch" resolved it, the file picker is up), or an open is resolving
/// a torrent it cannot yet name — which may be this one, so nothing is removed under it.
function opened(hash: string): boolean {
  const h = hash.toLowerCase();
  const playing = player.filePath ? parseTorrentUrl(player.filePath) : null;
  return playing?.infoHash.toLowerCase() === h || torrent.info?.info_hash.toLowerCase() === h || torrent.resolving;
}

/// Remove a looked-at release that was not on disk before the look, unless something holds it now.
async function leaveNothing(hash: string) {
  const h = hash.toLowerCase();
  if (probes.holding.some((x) => x.toLowerCase() === h) || opened(hash)) return;
  const rows = await torrentList<TorrentOnDisk[]>().catch(() => [] as TorrentOnDisk[]);
  const row = rows.find((r) => r.info_hash?.toLowerCase() === h);
  // Asked again after the wait: a "Watch" may have come in while the list was read.
  if (!row || probes.holding.some((x) => x.toLowerCase() === h) || opened(hash)) return;
  await withDeadline(torrentForget<number>({ path: row.path })).catch((e) =>
    console.warn('[catalog] a looked-at release could not be removed:', e),
  );
}
