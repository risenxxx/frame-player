/**
 * "Show in Finder / Explorer" for whatever a source is.
 *
 * A local file is its own path. A torrent plays from the loopback server, so
 * its source is a URL — but its bytes are a file in the torrent cache, under an
 * info-hash folder nobody would find by browsing, which is exactly why the
 * question gets asked. Every other network source has nothing on this disk.
 */

import { revealItemInDir } from '$host/app';
import { torrentFolder, torrentLocalPath, torrentOfflineFile } from '$host/torrents';
import { isLocalFile, parseTorrentUrl } from './source';

interface LocalFile {
  path: string;
  complete: boolean;
}

/// Whether `revealSource` has anything to show for this source.
export function canReveal(path: string | null): boolean {
  return !!path && (isLocalFile(path) || parseTorrentUrl(path) !== null);
}

/**
 * Show the source's file selected in its folder.
 *
 * A torrent's file is asked of the live session first, which knows it while it
 * is still downloading; then of the cached metadata, which answers without a
 * session but only for a complete file; and when neither has it — a file not
 * started yet, a session gone — the torrent's folder, which is still the place
 * the viewer was looking for.
 */
export async function revealSource(path: string): Promise<void> {
  if (isLocalFile(path)) return revealItemInDir(path);
  const ref = parseTorrentUrl(path);
  if (!ref) return;
  const file =
    (await torrentLocalPath<LocalFile | null>(ref).catch(() => null)) ??
    (await torrentOfflineFile<LocalFile | null>(ref).catch(() => null));
  if (file) return revealItemInDir(file.path);
  const folder = await torrentFolder({ infoHash: ref.infoHash }).catch(() => null);
  if (folder) return revealItemInDir(folder);
}
