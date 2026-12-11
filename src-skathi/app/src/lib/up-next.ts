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

import { samePath } from './format';
import { onFinished, rememberUpNext } from './history.svelte';
import { isAudioPath } from './player.svelte';
import { playlist, queueFromFolder } from './playlist.svelte';
import { nextWorthOffering } from './recents';
import { sourceId } from './source';

let started = false;

export function initUpNext() {
  if (started) return;
  started = true;
  onFinished((path) => {
    // By the queue's own order, not the playhead: the position of a file is written once more as
    // the queue moves on, when the playhead is already on the next one.
    const entries = playlist.entries;
    const at = entries.findIndex((e) => samePath(e.path, path));
    const next = at < 0 ? undefined : entries[at + 1];
    if (!next || isAudioPath(path) || isAudioPath(next.path)) return;
    const finished = { id: sourceId(path), path };
    if (!nextWorthOffering(finished, { id: sourceId(next.path), path: next.path }, queueFromFolder())) return;
    rememberUpNext(path, next.path, next.named ? next.title : undefined);
  });
}
