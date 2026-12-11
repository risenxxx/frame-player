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
 * among the viewer's torrents as if it had been watched. Once the read is over, the folder *this
 * add created* (`TorrentInfo.created`, decided by the host before librqbit writes anything, and
 * only when it could search every download root) is removed by that path, the way the start
 * screen's delete removes one (`torrentForget`: out of the session, then the folder), unless the
 * page opened the release at any moment since the look began. Everything else stays:
 * a release already on disk, one the viewer opened meanwhile even if they closed it again, and any
 * case this cannot tell — deleting is the one mistake here that costs the viewer something.
 *
 * **One look at a time.** Each read is a live torrent with its own peers and an FFmpeg open; and the
 * VPN question must be answered before the next look decides its route. Clicks queue.
 */

import { tick } from 'svelte';

import { torrentAdd, torrentForget, torrentList, torrentProbe } from '$host/torrents';

import { baseName } from '../format';
import { player } from '../player.svelte';
import { parseTorrentUrl } from '../source';
import { type TorrentOnDisk, withDeadline } from './disk';
import { torrentSubtitles, torrentVideos } from './files';
import { whileForgetting } from './forgetting';
import { askAboutVpn } from './prefs.svelte';
import { openedSince, sessionPrefs } from './session';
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
export function probeTorrentTracks(source: string): Promise<ProbeResult> {
  const known = cached(source);
  if (known) return Promise.resolve(known);
  const run = queue.then(() => probe(source));
  queue = run.catch(() => undefined);
  return run;
}

/// The looks, one after another: see "One look at a time" above.
let queue: Promise<unknown> = Promise.resolve();

/// By the source a row opens with, for a release looked at again before its hash is known.
const bySource = new Map<string, string>();

/// What is known of `source` without joining anything: its hash from an earlier look, or the one
/// a magnet carries in its `xt`.
function cached(source: string): ProbeResult | undefined {
  const hash = bySource.get(source) ?? magnetHash(source);
  return hash ? results.get(hash) : undefined;
}

function magnetHash(source: string): string | null {
  const m = /[?&]xt=urn:btih:([0-9a-f]{40})(?:&|$)/i.exec(source);
  return m ? m[1].toLowerCase() : null;
}

async function probe(source: string): Promise<ProbeResult> {
  const known = cached(source);
  if (known) return known;
  await askAboutVpn();
  const since = openedSince();
  let info: TorrentInfo;
  try {
    info = await torrentAdd<TorrentInfo>({ source, prefs: sessionPrefs() });
  } catch (e) {
    throw new ProbeError('add', String(e instanceof Error ? e.message : e));
  }
  const hash = info.info_hash.toLowerCase();
  bySource.set(source, hash);
  try {
    const again = results.get(hash);
    if (again) return again;
    const video = mainVideo(torrentVideos(info));
    if (!video) throw new ProbeError('read', 'no_video');
    return await read(info, video);
  } finally {
    if (info.created) void leaveNothing(hash, info.created, since);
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
    results.set(hash.toLowerCase(), result);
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

/// Whether the viewer has gone on to the release itself: mpv plays one of its files, it is the
/// torrent the page follows (a "Watch" resolved it, the file picker is up), or the page opened it at
/// any moment since the look began (`since`, even if it has been closed again). Any of these keeps
/// the release for good.
function opened(hash: string, since: OpenedSince): boolean {
  const playing = player.filePath ? parseTorrentUrl(player.filePath) : null;
  return (
    playing?.infoHash.toLowerCase() === hash || torrent.info?.info_hash.toLowerCase() === hash || since.has(hash)
  );
}

type OpenedSince = ReturnType<typeof openedSince>;

const held = (hash: string) => probes.holding.some((x) => x.toLowerCase() === hash);

/// Whether the answer has to wait: another look holds the torrent, or an open is resolving a
/// torrent it cannot yet name — which may be this one.
const undecided = (hash: string) => held(hash) || torrent.resolving;

/// How often a cleanup asks again while the answer is undecided, and for how long: three minutes,
/// past every bound the causes have (a look's 60 s read, a resolve's own timeout). Past it the
/// folder stays, as if the release had been opened; the start screen lists it and can delete it.
const RETRY_MS = 2_000;
const RETRIES = 90;

/**
 * Remove the folder a look created (`folder`, the host's own path for it), unless the viewer opened
 * the release since. While the answer is undecided — another look holds it, an open is resolving —
 * the cleanup waits and asks again, before the listing and after it, for up to three minutes.
 * A disk that cannot be listed, or a listing without that exact folder, removes nothing.
 */
export async function leaveNothing(
  hash: string,
  folder: string,
  since: OpenedSince,
  retries = RETRIES,
): Promise<void> {
  for (;;) {
    if (opened(hash, since)) return;
    if (!undecided(hash)) {
      let rows: TorrentOnDisk[];
      try {
        rows = await torrentList<TorrentOnDisk[]>();
      } catch {
        return;
      }
      if (!rows.some((r) => r.path === folder)) return;
      // Asked again after the wait: a "Watch" may have come in while the list was read.
      if (opened(hash, since)) return;
      if (!undecided(hash)) {
        // Synchronously after the check: an open marks itself resolving before it waits for this.
        await whileForgetting(withDeadline(torrentForget<number>({ path: folder }))).catch((e) =>
          console.warn('[catalog] a looked-at release could not be removed:', e),
        );
        return;
      }
    }
    if (retries-- <= 0) return;
    await new Promise((r) => setTimeout(r, RETRY_MS));
  }
}
