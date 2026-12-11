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

export function initUpNext() {
  if (started) return;
  started = true;
  onFinished((path) => {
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
    rememberUpNext(path, next.path, next.named ? next.title : undefined);
  });
}
