/**
 * The next file of a queue, offered in "continue watching" when the one before it was watched to
 * its end: a finished episode leaves the list (its position is deleted), and without this the
 * series went with it until the next episode had played for a while.
 *
 * Hangs off the history's "finished" moment (`onFinished`) rather than the end screen: a file is
 * finished in its closing credits as well, often closed before its last frame. The history keeps
 * the card (`rememberUpNext`); which file is the next one, and whether it is worth a card, is here
 * and in `nextWorthOffering`.
 */

import { getProperty } from '$host/mpv';

import { extensionOf, samePath } from './format';
import { onFinished, rememberUpNext } from './history.svelte';
import { AUDIO_EXTENSIONS, isAudioPath, isNetworkSource } from './player.svelte';
import { playlist, queueFrom } from './playlist.svelte';
import { nextWorthOffering } from './recents';
import { sourceId } from './source';

/// Music, a local file or a link to one: `isAudioPath` answers no for every network source, and
/// a link names its kind in its path, before the query. A local name keeps its `#` and `?`.
function isMusic(path: string): boolean {
  if (!isNetworkSource(path)) return isAudioPath(path);
  return AUDIO_EXTENSIONS.includes(extensionOf(path.split(/[?#]/)[0]));
}

let started = false;

/// The files whose next one was offered in this viewing of them. The finish is heard again with every
/// position written in the credits, and a card the viewer removed meanwhile (or a list cleared) must
/// not come back from the same viewing; opening the file again starts a new one (`upNextFileLoaded`).
const offered = new Set<string>();

/**
 * A file opened: a viewing of it begins, which may offer its next file again. Its path is asked of
 * mpv: `file-loaded` can arrive before the `path` mirror has moved.
 */
export function upNextFileLoaded() {
  void getProperty('path', 'string')
    .then((path) => {
      if (typeof path === 'string' && path) offered.delete(path);
    })
    .catch(() => {});
}

export function initUpNext() {
  if (started) return;
  started = true;
  onFinished((path) => {
    if (offered.has(path)) return;
    // By the queue's own order, not the playhead: the position of a file is written once more as
    // the queue moves on, when the playhead is already on the next one.
    const entries = playlist.entries;
    // The exact string first: a URL's path is case-sensitive, and `samePath` (for a local file's two
    // spellings) is not.
    let at = entries.findIndex((e) => e.path === path);
    if (at < 0 && !isNetworkSource(path)) at = entries.findIndex((e) => samePath(e.path, path));
    const next = at < 0 ? undefined : entries[at + 1];
    if (!next || isMusic(path) || isMusic(next.path)) return;
    // Another open is under way: the queue read may be the one it replaces, of either kind.
    const origin = queueFrom();
    if (origin === 'pending') return;
    const finished = { id: sourceId(path), path };
    if (!nextWorthOffering(finished, { id: sourceId(next.path), path: next.path }, origin === 'folder')) return;
    // Marked once a card is written: one refused now (an exclusion lifted later) may still be offered.
    if (rememberUpNext(path, next.path, next.named ? next.title : undefined)) offered.add(path);
  });
}
