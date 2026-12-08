/**
 * The file a cast load is about, fixed before its first wait.
 *
 * A start waits — for the television to answer, for a torrent's lead, for
 * ffmpeg — and the queue can move under it in the meantime. Anything read from
 * the player *after* such a wait describes whatever mpv holds by then, which
 * may be the next file: its title, its tracks, its private flag. So a load is
 * admitted once, with the path, the private flag and its number taken
 * together, and everything it sends afterwards comes from that record. A load
 * whose number is no longer the newest, or whose file mpv has left, sends
 * nothing more.
 *
 * Pure, so tested; the session's counter lives in `state.svelte.ts`.
 */

import { displayName } from '../format';

export interface Admitted {
  /// The load's number. A newer load, or the end of the session, takes a
  /// newer one, and from then on this load is stale.
  seq: number;
  /// The file mpv held when the load began.
  path: string;
  /// Decided for that file before any wait, and never re-read after one. It
  /// may only become stricter (a resolved source under a private root).
  hidden: boolean;
  /// What the television may show for this exact file: null for a private
  /// one, otherwise its title, else its file name. Null until it is read.
  title: string | null;
}

export function admit(seq: number, path: string, hidden: boolean): Admitted {
  return { seq, path, hidden, title: null };
}

/// The title a television is given: nothing for a private file, the title mpv
/// gave *this* file when there is one, else the file's own name.
export function castTitle(hidden: boolean, path: string, mediaTitle: string | null): string | null {
  if (hidden) return null;
  const title = mediaTitle?.trim();
  return title || displayName(path) || null;
}

/// A title read for a file counts only when mpv held that file both before
/// and after the read; anything else may be the next file's.
export function titleFromRead(
  a: Admitted,
  before: string | null,
  title: string | null,
  after: string | null,
): string | null {
  if (a.hidden) return null;
  return castTitle(false, a.path, before === a.path && after === a.path ? title : null);
}

/// Whether a load may still send: it is the newest, and mpv is still on its
/// file. Checked after every wait and before every command to the television.
export function stillCurrent(a: Admitted, newest: number, playerPath: string | null): boolean {
  return a.seq === newest && playerPath === a.path;
}
