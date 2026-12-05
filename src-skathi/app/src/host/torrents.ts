// Features `torrents` and `feeds`: every call the page's torrent code makes. None is ported.
import { dataDir, PATH_SEP } from './paths';
import { notYet, refuse } from './unavailable';

/**
 * Adding a torrent or reading a feed is refused rather than answered: the page reads fields of
 * what comes back, and `null` turned into "null is not an object" in the link box. The code is
 * turned into a sentence by `torrentFailureText` and `feedFailureText`.
 */
export const NOT_PORTED = 'not_ported';

/** One file of a torrent. */
export interface FileRef {
  infoHash: string;
  index: number;
}

export function torrentAdd<R>(_arg: {
  source: string;
  prefs: { seeding: boolean; portForward: boolean; proxy: string; encryption: string; route: unknown };
}): Promise<R> {
  return notYet('torrents', 'torrents.add', refuse(NOT_PORTED));
}
export function torrentStatus<R>(_arg: FileRef): Promise<R> {
  return notYet('torrents', 'torrents.status');
}
export function torrentBuffered<R>(_arg: FileRef): Promise<R> {
  return notYet('torrents', 'torrents.buffered');
}
export function torrentLocalPath<R>(_arg: FileRef): Promise<R> {
  return notYet('torrents', 'torrents.localPath');
}
export function torrentOfflineFile<R>(_arg: FileRef): Promise<R> {
  return notYet('torrents', 'torrents.offlineFile');
}
export function torrentPrefetch<R = void>(_arg: FileRef): Promise<R> {
  return notYet('torrents', 'torrents.prefetch');
}
export function torrentRelease<R = void>(_arg: { infoHash: string }): Promise<R> {
  return notYet('torrents', 'torrents.release');
}
export function torrentRelocate<R = void>(_arg: { oldHash: string; newHash: string }): Promise<R> {
  return notYet('torrents', 'torrents.relocate');
}
export function torrentList<R>(): Promise<R> {
  return notYet('torrents', 'torrents.list', []);
}
export function torrentForget<R>(_arg: { path: string }): Promise<R> {
  return notYet('torrents', 'torrents.forget');
}
export function torrentForgetFiles<R>(_arg: { path: string; names: string[] }): Promise<R> {
  return notYet('torrents', 'torrents.forgetFiles');
}
export function torrentClearCache<R>(): Promise<R> {
  return notYet('torrents', 'torrents.clearCache');
}
/** Where downloads would go and whether that is the default: a folder of the data directory, the default. */
export function torrentDir<R = [string, boolean]>(): Promise<R> {
  return notYet('torrents', 'torrents.dir', [dataDir() + PATH_SEP + 'torrents', true]);
}
export function torrentSetDir<R = void>(_arg: { path: string | null }): Promise<R> {
  return notYet('torrents', 'torrents.setDir');
}
export function torrentSetSeeding<R>(_arg: { seeding: boolean }): Promise<R> {
  return notYet('torrents', 'torrents.setSeeding');
}
export function torrentSetPortForward<R>(_arg: { on: boolean }): Promise<R> {
  return notYet('torrents', 'torrents.setPortForward');
}
export function torrentSetProxy<R>(_arg: { url: string }): Promise<R> {
  return notYet('torrents', 'torrents.setProxy');
}
export function torrentSetEncryption<R>(_arg: { mode: string }): Promise<R> {
  return notYet('torrents', 'torrents.setEncryption');
}
export function torrentSetRoute<R>(_arg: { route: unknown }): Promise<R> {
  return notYet('torrents', 'torrents.setRoute');
}
export function torrentPortStatus<R>(_arg: { on: boolean }): Promise<R> {
  return notYet('torrents', 'torrents.portStatus');
}
export function netInterfaces<R>(): Promise<R> {
  return notYet('torrents', 'torrents.netInterfaces', []);
}

export function feedRead<R>(_arg: { url: string; proxy: string }): Promise<R> {
  return notYet('feeds', 'feeds.read', refuse(NOT_PORTED));
}
export function feedTorrent<R>(_arg: { url: string; proxy: string }): Promise<R> {
  return notYet('feeds', 'feeds.torrent', refuse(NOT_PORTED));
}
