/// The lines the start screen's cards are read by.
import { formatTime } from '$lib/format';
import { t } from '$lib/i18n.svelte';
import { episodeCode, type RecentGroup, type RecentItem } from '$lib/recents';
import { plainLine } from '$lib/parts';
import { parseTorrentUrl } from '$lib/source';
import { rememberedTorrent } from '$lib/torrent.svelte';

/** What is left of it; a pinned one with no place in it starts from the top, a finished one says so. */
export function timeLeft(item: Pick<RecentItem, 'pos' | 'dur' | 'done'>): string {
  if (item.done) return t('start.seen_done');
  if (item.pos <= 0) return t('start.from_top');
  return item.dur > 0 ? t('start.remaining', { time: formatTime(item.dur - item.pos) }) : formatTime(item.pos);
}

/** `S01E04`, `29:40 left`: the parts of the line, drawn with a separator between them (`Parts`). */
export function leftLine(group: RecentGroup): string[] {
  // The next file of a queue: which one it is, not how much of it is left.
  if (group.head.next) return group.episode ? [episodeCode(group.episode), t('start.next_episode')] : [t('start.next_in_queue')];
  const left = timeLeft(group.head);
  return group.episode ? [episodeCode(group.episode), left] : [left];
}

/**
 * What a card is pointing at, for its tooltip.
 *
 * A torrent episode's path is a loopback address whose port is this run's and
 * whose hash is unreadable; what identifies the episode is its name inside the
 * torrent, and the torrent's own name is the context worth adding.
 */
export function cardTip(item: RecentItem): string {
  const ref = parseTorrentUrl(item.path);
  if (!ref) return item.path;
  let file = item.path.split('/').pop() ?? '';
  try {
    file = decodeURIComponent(file);
  } catch {
    // as it is
  }
  const known = rememberedTorrent(ref.infoHash);
  // A tooltip is drawn as text: the separator is a character here.
  return plainLine([known?.name, file]);
}
