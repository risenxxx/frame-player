/**
 * What "continue watching" is made of, as arithmetic: which entries are one
 * series, what stands where on the home screen, what a search finds, and what a
 * moved file says about its neighbours. No storage, no host; `history.svelte.ts`
 * does the reading and the writing.
 */

import { baseName, displayName, normalizePath, parseEpisode, type EpisodeRef } from './format';

export type RecentItem = {
  /// The source identity (`sourceId`). Carried beside `path` because the two
  /// answer different questions and only agree for local files: a torrent's
  /// `path` is a loopback URL whose port dies with the session, so opening the
  /// card has to go through the id — see `openRecent` in open.svelte.ts.
  id: string;
  path: string;
  name: string;
  /// The title the player showed, when it showed one (`name` is never empty).
  title: string | null;
  pos: number;
  dur: number;
  ts: number;
  poster: string | null;
  pinned: boolean;
  /// The file was looked for and is not there.
  missing: boolean;
  /// The next file of a queue whose file before it was watched to the end, offered from its
  /// beginning (`rememberUpNext`).
  next?: boolean;
  /// When it was last watched, for "Recently watched"; absent when it is not in that list.
  seen?: number;
  /// Watched to its end, as "Recently watched" recorded it.
  done?: boolean;
  /// In "Recently watched" alone, not in "continue watching".
  seenOnly?: boolean;
};

/** One card: a film, a link, or the episodes of one series. */
export interface RecentGroup {
  key: string;
  /// Newest first.
  items: RecentItem[];
  /// What the card opens: the newest entry that is there.
  head: RecentItem;
  /// The series' name; null for anything that is not an episode of one.
  series: string | null;
  episode: EpisodeRef | null;
  pinned: boolean;
  /// Nothing in it can be opened.
  missing: boolean;
}

/** Case, the two letters Russian writes as one, and the accents. */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .normalize('NFC');
}

/** `S01E04`: the same in every language. */
export function episodeCode(ref: Pick<EpisodeRef, 'season' | 'episode'>): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `S${two(ref.season)}E${two(ref.episode)}`;
}

/// A folder that only says which season it is.
const SEASON_FOLDER =
  /^(?:(?:season|series|сезон|s)[ ._-]*\d{1,2}|\d{1,2}[ ._-]*(?:season|сезон)|第\s*\d{1,2}\s*季)$/i;

/// The release group some releases begin with: `[Group] Show S01E01`.
const GROUP_TAG = /^(?:\[[^\]]*\]\s*)+/;

const TORRENT_ID = /^torrent:([0-9a-f]{40})\//i;

function isUrl(path: string): boolean {
  return /^[a-z][a-z0-9+.-]+:\/\//i.test(path);
}

/** The folder of a local path, as it is spelled. */
export function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut > 0 ? path.slice(0, cut) : '';
}

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Which series an entry belongs to, or null when it is not an episode.
 *
 * The scope is a folder, as it is for the remembered tracks: two shows of one
 * name in two folders are two shows. A folder named after the season alone is
 * not the scope, the one over it is, so a show kept a folder to a season is one
 * card. A torrent is its own folder. A link has none, so it is never grouped.
 */
export function seriesOf(
  item: Pick<RecentItem, 'id' | 'path'>,
): { key: string; title: string; episode: EpisodeRef } | null {
  const torrent = TORRENT_ID.exec(item.id);
  if (!torrent && isUrl(item.path)) return null;
  const episode = parseEpisode(torrent ? decoded(item.path) : item.path);
  if (!episode) return null;
  let title = episode.title.replace(GROUP_TAG, '').trim();
  if (torrent) {
    if (!title) return null;
    return { key: `torrent:${torrent[1].toLowerCase()}/\n${fold(title)}`, title, episode };
  }
  let root = folderOf(item.path);
  if (SEASON_FOLDER.test(baseName(root))) root = folderOf(root);
  if (!title) title = baseName(root).replace(/[._]+/g, ' ').trim();
  if (!title) return null;
  return { key: `${normalizePath(root)}\n${fold(title)}`, title, episode };
}

/** The entries as cards, newest first. */
export function groupRecents(items: readonly RecentItem[]): RecentGroup[] {
  const groups = new Map<string, RecentGroup>();
  for (const item of [...items].sort((a, b) => b.ts - a.ts)) {
    const series = seriesOf(item);
    const key = series?.key ?? item.id;
    const known = groups.get(key);
    if (known) {
      known.items.push(item);
      known.pinned ||= item.pinned;
      // The card opens the newest entry that is there.
      if (known.missing && !item.missing) {
        known.head = item;
        known.episode = series?.episode ?? null;
        known.missing = false;
      }
      continue;
    }
    groups.set(key, {
      key,
      items: [item],
      head: item,
      series: series?.title ?? null,
      episode: series?.episode ?? null,
      pinned: item.pinned,
      missing: item.missing,
    });
  }
  return [...groups.values()].sort((a, b) => b.head.ts - a.head.ts);
}

/**
 * "Recently watched" as cards: one per file, newest first, never a series folded into one card.
 * The series and the episode are still read, for the card's name and its `S01E04`. The key is its
 * own, so that a file in both lists is two cards that do not share a menu.
 */
export function seenCards(items: readonly RecentItem[], limit: number): RecentGroup[] {
  return items
    .filter((item) => item.seen !== undefined)
    .sort((a, b) => (b.seen ?? 0) - (a.seen ?? 0))
    .slice(0, limit)
    .map((item) => {
      const series = seriesOf(item);
      return {
        key: `seen:${item.id}`,
        items: [item],
        head: item,
        series: series?.title ?? null,
        episode: series?.episode ?? null,
        pinned: item.pinned,
        missing: item.missing,
      };
    });
}

/**
 * Whether the file after a finished one in the queue is worth a "continue watching" card. A queue
 * the player built from the folder of one opened file holds whatever else is there — a downloads
 * folder's unrelated films — so there only the next episode of the same series is; a queue the
 * viewer chose (several files, a torrent's, a playlist) is followed as it is. Music is never.
 */
export function nextWorthOffering(
  finished: Pick<RecentItem, 'id' | 'path'>,
  next: Pick<RecentItem, 'id' | 'path'>,
  fromFolder: boolean,
): boolean {
  if (!fromFolder) return true;
  const a = seriesOf(finished);
  const b = seriesOf(next);
  return !!a && !!b && a.key === b.key;
}

/** Pinned ones first, each half as it was. */
export function pinnedFirst(groups: readonly RecentGroup[]): RecentGroup[] {
  return [...groups.filter((g) => g.pinned), ...groups.filter((g) => !g.pinned)];
}

/**
 * The cards in the order they stand on the home screen: the pinned, the rest, and after them what is
 * not there (a drive taken out must not push everything else out of view).
 */
export function homeOrder(groups: readonly RecentGroup[]): RecentGroup[] {
  const order = (g: RecentGroup) => (g.pinned ? 0 : g.missing ? 2 : 1);
  return [0, 1, 2].flatMap((n) => groups.filter((g) => order(g) === n));
}

/** The newest entry of a torrent that is in the list: where it stopped, and the picture of that. */
export function ofTorrent(items: readonly RecentItem[], infoHash: string | null): RecentItem | null {
  if (!infoHash) return null;
  const prefix = `torrent:${infoHash.toLowerCase()}/`;
  const own = items.filter((i) => i.id.toLowerCase().startsWith(prefix));
  return own.reduce<RecentItem | null>((best, i) => (best && best.ts >= i.ts ? best : i), null);
}

export function groupTitle(group: RecentGroup): string {
  return group.series ?? group.head.name;
}

/** What an episode is called, when its recorded title says more than its file name. */
export function episodeName(item: Pick<RecentItem, 'path' | 'title'>, series: string | null): string {
  const title = item.title?.trim();
  if (!title || !series || parseEpisode(title)) return '';
  const said = fold(title);
  if (said === fold(series) || said === fold(displayName(item.path)) || said === fold(baseName(item.path))) return '';
  return title;
}

// ---- Search ---------------------------------------------------------------

export function searchWords(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** Whether every word of the query is somewhere in the text. */
export function answers(text: string, words: readonly string[]): boolean {
  const t = fold(text);
  return words.every((w) => t.includes(w));
}

/** The cards that answer a query, those whose own title does first. */
export function searchGroups(groups: readonly RecentGroup[], query: string): RecentGroup[] {
  const words = searchWords(query);
  if (!words.length) return [];
  const text = (g: RecentGroup) =>
    [
      groupTitle(g),
      ...g.items.flatMap((i) => {
        const ref = g.series ? seriesOf(i)?.episode : null;
        return [i.name, decoded(baseName(i.path)), ref ? episodeCode(ref) : ''];
      }),
    ].join(' ');
  const hits = groups.filter((g) => answers(text(g), words));
  return [
    ...hits.filter((g) => answers(groupTitle(g), words)),
    ...hits.filter((g) => !answers(groupTitle(g), words)),
  ];
}

/** A text cut where the query's words are in it, for marking them. */
export function marked(text: string, query: string): { text: string; hit: boolean }[] {
  const folded = fold(text);
  // Folding may change a length (a ligature, a composed letter); the cuts are
  // then in the wrong places, and an unmarked line is the better answer.
  if (folded.length !== text.length) return [{ text, hit: false }];
  const on = new Array<boolean>(text.length).fill(false);
  for (const word of searchWords(query)) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      on.fill(true, at, at + word.length);
    }
  }
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.hit === on[i]) last.text += text[i];
    else out.push({ text: text[i], hit: on[i] });
  }
  return out;
}

// ---- The episodes of a series ---------------------------------------------

export interface EpisodeRow {
  id: string;
  path: string;
  episode: EpisodeRef;
  name: string;
  /// Null for an episode that was found on disk and is not in the history.
  item: RecentItem | null;
  missing: boolean;
}

/**
 * The series' episodes, in order: what the history has of it and what lies in
 * the folder of the one the card opens. Nothing here says an episode was
 * watched: a finished one leaves the history, and one never started was never
 * in it.
 */
export function episodeRows(group: RecentGroup, folder: readonly string[]): EpisodeRow[] {
  const rows = new Map<string, EpisodeRow>();
  for (const item of group.items) {
    const series = seriesOf(item);
    if (!series) continue;
    rows.set(normalizePath(item.id), {
      id: item.id,
      path: item.path,
      episode: series.episode,
      name: episodeName(item, group.series),
      item,
      missing: item.missing,
    });
  }
  for (const path of folder) {
    if (rows.has(normalizePath(path))) continue;
    const series = seriesOf({ id: path, path });
    if (!series || series.key !== group.key) continue;
    rows.set(normalizePath(path), { id: path, path, episode: series.episode, name: '', item: null, missing: false });
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.episode.season - b.episode.season ||
      a.episode.episode - b.episode.episode ||
      (a.path < b.path ? -1 : 1),
  );
}

// ---- A file that was moved ------------------------------------------------

/**
 * Where the neighbours of a moved file would be now: the ones that lay in its
 * folder, under their own names, in the folder it was found in. A season is
 * moved whole more often than one episode of it is. Whether they are there is
 * the caller's to ask.
 */
export function neighbours(ids: readonly string[], from: string, to: string): [string, string][] {
  const dir = folderOf(from);
  const next = folderOf(to);
  if (!dir || !next || normalizePath(dir) === normalizePath(next)) return [];
  const sep = next.includes('\\') ? '\\' : '/';
  return ids
    .filter((id) => id !== from && !isUrl(id) && normalizePath(folderOf(id)) === normalizePath(dir))
    .map((id) => [id, `${next}${next.endsWith(sep) ? '' : sep}${baseName(id)}`]);
}

/** The name of the site a link leads to, for its tile. */
export function linkHost(path: string): string {
  try {
    return new URL(path).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
