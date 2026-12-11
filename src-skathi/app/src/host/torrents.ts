// Features `torrents` and `feeds`: every call the page's torrent code makes, into the host's
// `native:torrents` (`src-skathi/src/torrent_module.rs`): the torrent session, the files on disk, the
// swarm's preferences and the release feeds, as version 1 has them. The answers are version 1's, field
// for field, so the page's torrent code (`lib/torrent/`, `lib/open.svelte.ts`, `lib/feed.ts`) reads
// them unchanged.
//
// How a call is answered. Nothing here can be answered without waiting (the session's state is behind
// an async lock an add holds while it awaits the swarm; the rest is the network or the disk), so every
// call is *started*: the module's function takes a number and returns at once, the work runs on the
// host's network runtime, and the answer comes as the module's `done` event, `{id, ok, value | error}`.
// `job` below is that pair as a promise, the way `host/cast.ts` answers a load.
import { call } from './calls';
import { dataDir, PATH_SEP } from './paths';
import { torrents } from './native';

/** One file of a torrent. */
export interface FileRef {
  infoHash: string;
  index: number;
}

type Module = NonNullable<typeof torrents>;

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
// From a random start, not 0: the session outlives a page reload, and a call the old page started
// (a resolve can run for a minute) answers into the new page's numbering. Exact as a double well
// past any count of calls.
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

function listen(module: Module): void {
  if (listening) return;
  listening = true;
  module.on('done', (answer) => {
    const asked = waiting.get(answer.id);
    if (!asked) return;
    waiting.delete(answer.id);
    if (answer.ok) asked.resolve(answer.value ?? null);
    else asked.reject(String(answer.error ?? 'failed'));
  });
}

/** What a host without the module (a stock workload) says when asked to fetch something. */
const ABSENT = 'no torrent session in this host';

/**
 * A call the host answers later. `neutral` is what a host without the module answers: a value, or
 * `ABSENT` as a refusal for the calls whose answer the page reads fields of.
 */
function job<R>(id: string, start: (module: Module, job: number) => void, neutral: unknown = null): Promise<R> {
  return call(id, () => {
    const module = torrents;
    if (!module) return neutral === ABSENT ? Promise.reject(ABSENT) : (neutral as R);
    listen(module);
    const n = ++nextJob;
    return new Promise<R>((resolve, reject) => {
      waiting.set(n, { resolve: resolve as (value: unknown) => void, reject });
      try {
        start(module, n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
  });
}

export function torrentAdd<R>(arg: {
  source: string;
  prefs: { seeding: boolean; portForward: boolean; proxy: string; encryption: string; route: unknown };
}): Promise<R> {
  return job('torrents.add', (m, n) => m.torrentAdd(n, arg.source, arg.prefs), ABSENT);
}
export function torrentStatus<R>(arg: FileRef): Promise<R> {
  return job('torrents.status', (m, n) => m.torrentStatus(n, arg.infoHash, arg.index));
}
export function torrentBuffered<R>(arg: FileRef): Promise<R> {
  return job('torrents.buffered', (m, n) => m.torrentBuffered(n, arg.infoHash, arg.index), []);
}
export function torrentLocalPath<R>(arg: FileRef): Promise<R> {
  return job('torrents.localPath', (m, n) => m.torrentLocalPath(n, arg.infoHash, arg.index));
}
/**
 * The folder the torrent's data lies in: asked only whether it is private (`lib/cast/ladder.ts`),
 * never read from. Null when none was found on disk, or for a host without the module, which the
 * caller treats as not knowing — private.
 */
export function torrentFolder<R = string | null>(arg: { infoHash: string }): Promise<R> {
  return job('torrents.folder', (m, n) => m.torrentFolder(n, arg.infoHash));
}
export function torrentOfflineFile<R>(arg: FileRef): Promise<R> {
  return job('torrents.offlineFile', (m, n) => m.torrentOfflineFile(n, arg.infoHash, arg.index));
}
export function torrentPrefetch<R = void>(arg: FileRef): Promise<R> {
  return job('torrents.prefetch', (m, n) => m.torrentPrefetch(n, arg.infoHash, arg.index));
}
/**
 * The audio and subtitle streams of a torrent file, read through the loopback server from its head
 * (and its tail, for an MP4 indexed at the end): the catalog's "Tracks". `url` is the file's
 * `TorrentFile.url`; the torrent must be held while this runs (`lib/torrent/probe.svelte.ts`).
 * Rejects with `timeout` when the swarm did not hand the header over in time.
 */
export function torrentProbe<R>(arg: { url: string }): Promise<R> {
  return job('torrents.probe', (m, n) => m.torrentProbe(n, arg.url), ABSENT);
}
export function torrentRelease<R = void>(arg: { infoHash: string }): Promise<R> {
  return job('torrents.release', (m, n) => m.torrentRelease(n, arg.infoHash));
}
/**
 * The torrents the page has open, by info hash, said whole: what keeps the host's session up
 * (torrent/session.rs `keep`). The one plain call into the module: it only replaces a set, so it is
 * answered at once and in the order the page makes it.
 */
export function torrentKeep(arg: {
  infoHashes: string[];
  playing: { infoHash: string; index: number } | null;
}): Promise<void> {
  return call('torrents.keep', () =>
    torrents?.torrentKeep(
      arg.infoHashes.map(String),
      arg.playing?.infoHash ?? '',
      arg.playing?.index ?? -1,
    ),
  );
}
export function torrentRelocate<R = void>(arg: { oldHash: string; newHash: string }): Promise<R> {
  return job('torrents.relocate', (m, n) => m.torrentRelocate(n, arg.oldHash, arg.newHash));
}
export function torrentList<R>(): Promise<R> {
  return job('torrents.list', (m, n) => m.torrentList(n), []);
}
/** Answers the bytes freed. */
export function torrentForget<R>(arg: { path: string }): Promise<R> {
  return job('torrents.forget', (m, n) => m.torrentForget(n, arg.path), 0);
}
/** Answers the bytes freed. */
export function torrentForgetFiles<R>(arg: { path: string; names: string[] }): Promise<R> {
  return job('torrents.forgetFiles', (m, n) => m.torrentForgetFiles(n, arg.path, arg.names.map(String)), 0);
}
/** Answers the bytes freed. */
export function torrentClearCache<R>(): Promise<R> {
  return job('torrents.clearCache', (m, n) => m.torrentClearCache(n), 0);
}
/** Where new torrents go and whether that is the default (`torrents` in the host's cache folder). */
export function torrentDir<R = [string, boolean]>(): Promise<R> {
  const neutral = [[dataDir(), 'cache', 'torrents'].join(PATH_SEP), true];
  return job('torrents.dir', (m, n) => m.torrentDir(n), neutral);
}
/** `null` puts new torrents back in the default folder. */
export function torrentSetDir<R = void>(arg: { path: string | null }): Promise<R> {
  return job('torrents.setDir', (m, n) => m.torrentSetDir(n, arg.path ?? null));
}
/** Each setter answers whether a live session had to be torn down to apply it. */
export function torrentSetSeeding<R>(arg: { seeding: boolean }): Promise<R> {
  return job('torrents.setSeeding', (m, n) => m.torrentSetSeeding(n, arg.seeding), false);
}
export function torrentSetPortForward<R>(arg: { on: boolean }): Promise<R> {
  return job('torrents.setPortForward', (m, n) => m.torrentSetPortForward(n, arg.on), false);
}
export function torrentSetProxy<R>(arg: { url: string }): Promise<R> {
  return job('torrents.setProxy', (m, n) => m.torrentSetProxy(n, arg.url), false);
}
export function torrentSetEncryption<R>(arg: { mode: string }): Promise<R> {
  return job('torrents.setEncryption', (m, n) => m.torrentSetEncryption(n, arg.mode), false);
}
export function torrentSetRoute<R>(arg: { route: unknown }): Promise<R> {
  return job('torrents.setRoute', (m, n) => m.torrentSetRoute(n, arg.route), false);
}
/** What the router says about the BitTorrent port (upnp.rs `PortStatus`). */
export function torrentPortStatus<R>(arg: { on: boolean }): Promise<R> {
  return job('torrents.portStatus', (m, n) => m.torrentPortStatus(n, arg.on));
}
/** The interfaces the swarm may leave by, and where the system route goes (net_route.rs `NetView`). */
export function netInterfaces<R>(): Promise<R> {
  return job('torrents.netInterfaces', (m, n) => m.netInterfaces(n));
}

/** A release feed, read through the torrent settings' proxy when there is one (feed.rs `Feed`). */
export function feedRead<R>(arg: { url: string; proxy: string }): Promise<R> {
  return job('feeds.read', (m, n) => m.feedRead(n, arg.url, arg.proxy), ABSENT);
}
/** An item's `.torrent` fetched into the metadata cache: `{info_hash, name}`. */
export function feedTorrent<R>(arg: { url: string; proxy: string }): Promise<R> {
  return job('feeds.torrent', (m, n) => m.feedTorrent(n, arg.url, arg.proxy), ABSENT);
}
