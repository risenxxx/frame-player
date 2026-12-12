/**
 * The play queue: mpv's playlist, the folder that fills it, and the posters the
 * end-of-file screen shows for the neighbouring entries.
 *
 * Two things here are not obvious and both are load-bearing.
 *
 * **The end of a file is a moment we own.** `keep-open=always` in the player's
 * initial options stops mpv at the end of *every* entry, not just the last one
 * (which is all `yes` does), so advancing is ours to do — with a countdown the
 * viewer can cancel, and with the wrap that `loop-playlist` would otherwise
 * perform invisibly.
 *
 * **A queue is only ever built from a single opened file.** Dropping five files
 * is an explicit selection and stays exactly that; opening one episode is the
 * case where the rest of the folder is wanted.
 */

import { audioTrackNumbers, containerTitles as containerTitlesHost, folderEntries } from '$host/files';
import { posterFrame } from '$host/thumbs';
import { command, getProperty, setProperty } from '$host/mpv';

import { beforeClose } from './before-close';
import { cast } from './cast/state.svelte';
import { raiseCurtain } from './curtain.svelte';
import { baseName, displayName, extensionOf, normalizePath, samePath } from './format';
import { latest } from './latest';
import { queueInserts } from './queue-growth';
import { type TrackNumber, albumOrder, naturalOrder } from './music';
import {
  AUDIO_EXTENSIONS,
  VIDEO_EXTENSIONS,
  isAudioPath,
  isNetworkSource,
  player,
  pointAtExternalTracks,
  readList,
} from './player.svelte';

export interface PlaylistEntry {
  index: number;
  /// The path as mpv holds it, which is what we handed to `loadfile`.
  path: string;
  /// What to show. A real name when there is one — mpv's, or the container's
  /// read ahead — otherwise the file name tidied by `displayName`.
  title: string;
  /// True when the title came from the file rather than from its name. Only
  /// the others are worth opening, and only once.
  named: boolean;
}

/// Upper bound on the queue built from a folder, counting the opened file.
/// A season is tens of files; a downloads folder can hold thousands, and every
/// entry is a `loadfile` command plus a row in the panel.
const QUEUE_LIMIT = 300;

/// Where in an unseen file to grab the poster for the end-of-file card. Far
/// enough in to be past a black frame or a distributor logo, and short enough
/// that any real episode reaches it.
const POSTER_AT = 60;

/// Posters are blobs; keeping every one ever decoded would leak a URL per file
/// visited. Only the neighbours of the current entry are ever shown.
const POSTER_CACHE = 6;

const PREFS_KEY = 'frameplayer.playlist';

class PlaylistState {
  entries = $state<PlaylistEntry[]>([]);
  /// Blob URLs by path, for the end-of-file cards.
  posters = $state<Record<string, string>>({});
  /// Queue the rest of the folder when a single file is opened.
  queueFolder = $state(true);
  /// Roll on to the next entry by itself when a file ends.
  autoAdvance = $state(true);
  /// Take the "Skip intro" (and recap) offer by itself after a short
  /// countdown, as the credits are with `autoAdvance`.
  autoSkipIntro = $state(false);

  get hasQueue(): boolean {
    return player.playlistCount > 1;
  }
}

export const playlist = new PlaylistState();

export function loadPlaylistPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { queueFolder?: boolean; autoAdvance?: boolean; autoSkipIntro?: boolean };
    if (typeof saved.queueFolder === 'boolean') playlist.queueFolder = saved.queueFolder;
    if (typeof saved.autoAdvance === 'boolean') playlist.autoAdvance = saved.autoAdvance;
    if (typeof saved.autoSkipIntro === 'boolean') playlist.autoSkipIntro = saved.autoSkipIntro;
  } catch {
    // corrupt entry — the defaults stay
  }
}

export function setPlaylistPref(key: 'queueFolder' | 'autoAdvance' | 'autoSkipIntro', value: boolean) {
  playlist[key] = value;
  // Off: a look already reading the folder must not add to the queue after it.
  // The queue already built stays the folder's (`queueFromFolder`).
  if (key === 'queueFolder' && !value) forgetFolder(true);
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ queueFolder: playlist.queueFolder, autoAdvance: playlist.autoAdvance, autoSkipIntro: playlist.autoSkipIntro }),
    );
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

// ---- Reading the queue ----------------------------------------------------

/// Same guard as the track and chapter lists: a read is dozens of sequential
/// round-trips, and several things ask for one.
const queueReads = latest();

/// The read started last: the one whose list is published.
let lastRead: Promise<void> = Promise.resolve();

/// Read mpv's playlist into `playlist.entries`. Resolves once a list at least
/// as new as this call is published: a read overtaken by a later one waits
/// for that one (`latest` drops the older list).
export async function loadPlaylist(): Promise<void> {
  let read = readPlaylist();
  lastRead = read;
  await read;
  while (lastRead !== read) {
    read = lastRead;
    await read;
  }
}

async function readPlaylist() {
  const run = queueReads.begin();
  const list = await readList('playlist', async (base, index) => {
    const path = await getStr(`${base}/filename`);
    if (!path) return null;
    // mpv fills `playlist/N/title` from `media-title`, and only for entries it
    // has actually opened — so everything ahead of the playhead is unnamed
    // until it plays. `containerTitles` is the same answer fetched early.
    const title = await getStr(`${base}/title`);
    const known = title || containerTitles.get(path) || null;
    // `displayName`, not a bare basename: a path is written for sorting, not
    // for reading. Not `fileStem` either, which sanitises for use as a FILE
    // name and would turn "Show: Part 1" into "Show_ Part 1" on screen.
    return {
      index,
      path,
      title: known || displayName(path),
      named: !!known,
    } satisfies PlaylistEntry;
  }).catch(() => [] as PlaylistEntry[]);
  if (run.stale) return;
  playlist.entries = list;
  // The queue that replaced the old one is read: unless its folder is being queued, it is chosen.
  if (queueOrigin === 'pending' && !building) queueOrigin = 'chosen';
  scheduleTitleRead();
}

// ---- Reading titles out of the files --------------------------------------

/// Container titles found so far, by path. Session-only: the read is cheap
/// enough not to be worth a store, and a store would be one more place the
/// privacy rules have to be enforced.
const containerTitles = new Map<string, string>();

/// Paths already looked at, so a file with no title tag is not reopened every
/// time the playlist changes.
const titlesTried = new Set<string>();

let titleTimer: ReturnType<typeof setTimeout> | undefined;

/// Delay before naming the queue. The read is fast (measured 0.10 ms per file
/// against a warm cache) but it is still I/O, and the seconds right after a
/// file opens belong to the file that is opening.
const TITLE_READ_DELAY = 1200;

function scheduleTitleRead() {
  clearTimeout(titleTimer);
  // A queue of one is the ordinary case and has nothing to list, so it does not
  // pay for this at all.
  if (playlist.entries.length < 2) return;
  titleTimer = setTimeout(() => void readQueueTitles(), TITLE_READ_DELAY);
}

/// Read now rather than on the timer — the panel is open and the names are
/// being looked at. Anything already tried is skipped, so this is free once
/// the delayed pass has run.
export function ensureQueueTitles() {
  clearTimeout(titleTimer);
  void readQueueTitles();
}

async function readQueueTitles() {
  const paths = playlist.entries
    .filter((e) => !e.named && !titlesTried.has(e.path) && !isNetworkSource(e.path))
    .map((e) => e.path);
  if (!paths.length) return;
  for (const path of paths) titlesTried.add(path);
  const titles = await containerTitlesHost({ paths }).catch(
    () => [] as (string | null)[],
  );
  let found = false;
  titles.forEach((title, i) => {
    if (!title) return;
    containerTitles.set(paths[i], title);
    found = true;
  });
  if (!found) return;
  // Rewritten in place rather than re-read: mpv has nothing new to say, and a
  // full `loadPlaylist` is dozens of round-trips for a change we already have.
  playlist.entries = playlist.entries.map((e) => {
    const title = e.named ? null : containerTitles.get(e.path);
    return title ? { ...e, title, named: true } : e;
  });
}

async function getStr(prop: string): Promise<string | null> {
  const value = await getProperty(prop, 'string').catch(() => null);
  return value?.trim() || null;
}

// ---- Neighbours -----------------------------------------------------------

/**
 * The entry `offset` steps away, wrapping when the queue repeats.
 *
 * The wrap is computed here rather than left to mpv: with `keep-open=always`
 * mpv never advances on its own, so `loop-playlist` never fires and "repeat
 * all" would otherwise do nothing at all.
 */
/**
 * How long the end screen counts down before starting the next entry.
 *
 * Here rather than in either place that reads it, because both must agree: the
 * page arms a timer with it and the card draws a progress sweep of exactly that
 * duration. Two copies would drift and the bar would finish early or late.
 */
export const ADVANCE_MS = 5000;

export function neighbour(offset: number): PlaylistEntry | null {
  const count = playlist.entries.length;
  if (count === 0) return null;
  const target = player.playlistPos + offset;
  if (target >= 0 && target < count) return playlist.entries[target] ?? null;
  if (player.loopMode !== 'all') return null;
  return playlist.entries[((target % count) + count) % count] ?? null;
}

/** Switch to a queue entry and play it. */
export async function playEntry(entry: PlaylistEntry) {
  // The previous picture goes dark before mpv is told, not while it is
  // already opening the next one — see curtain.svelte.ts.
  // A queue built from one folder shares one answer, but a selection dropped
  // from several does not — so the entry's own folder is asked for alongside.
  // The poster of the file being left is taken meanwhile (before-close.ts).
  await Promise.all([raiseCurtain(), pointAtExternalTracks(entry.path), beforeClose()]);
  await command('playlist-play-index', [String(entry.index)]).catch(() => {});
  // `keep-open` paused us at the end of the previous file, and pause survives a
  // file change — without this the next episode opens on a still frame.
  await setProperty('pause', false).catch(() => {});
}

// ---- Posters --------------------------------------------------------------

/**
 * Decode one frame of a file that is not open, for the end-of-file card.
 *
 * One decode at a time and only for a card about to be shown: this is the same
 * budget the start screen keeps, for the same reason — a keyframe decode
 * competes with playback (see the storyboard notes in .claude/rules/thumbnails.md).
 */
let posterInFlight = false;

export async function ensurePoster(path: string) {
  // A poster is decoded out of the file; a stream has none to decode, and
  // asking would mean pulling the video down a second time.
  if (isNetworkSource(path)) return;
  if (playlist.posters[path] || posterInFlight) return;
  posterInFlight = true;
  try {
    const buf = await posterFrame({ path, pos: POSTER_AT });
    if (buf.byteLength <= 8) return;
    // The first 8 bytes are the PTS header the thumb service prefixes.
    const url = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
    playlist.posters = { ...playlist.posters, [path]: url };
    prunePosters();
  } catch {
    // no poster — the card shows its name and nothing else
  } finally {
    posterInFlight = false;
  }
}

function prunePosters() {
  const paths = Object.keys(playlist.posters);
  if (paths.length <= POSTER_CACHE) return;
  const next = { ...playlist.posters };
  for (const path of paths.slice(0, paths.length - POSTER_CACHE)) {
    URL.revokeObjectURL(next[path]);
    delete next[path];
  }
  playlist.posters = next;
}

export function dropPosters() {
  for (const url of Object.values(playlist.posters)) URL.revokeObjectURL(url);
  playlist.posters = {};
}

// ---- Building a queue from the folder -------------------------------------

/**
 * Put `entries` around the one at `at`, which is already loading.
 *
 * The opened entry keeps its natural position rather than becoming entry zero:
 * the ones that sort before it are inserted ahead of it, so "previous episode"
 * means what it says. `insert-at` is mpv 0.38+; on anything older the insert
 * fails and the queue is simply forward-only, which is worth having anyway.
 *
 * The list is truncated *around* `at` rather than from the end: in a folder of
 * thousands — or a torrent holding an entire series — the episodes that matter
 * are its neighbours.
 */
async function queueAround(entries: string[], at: number, what: string) {
  if (at < 0 || entries.length < 2) return;

  const half = Math.floor(QUEUE_LIMIT / 2);
  const from = Math.max(0, Math.min(at - half, entries.length - QUEUE_LIMIT));
  const chosen = entries.slice(from, from + QUEUE_LIMIT);
  if (chosen.length < entries.length) {
    console.info(`[playlist] ${what} has ${entries.length} videos, queued ${chosen.length}`);
  }

  const here = at - from;
  for (const path of chosen.slice(here + 1)) {
    await command('loadfile', [path, 'append']).catch(() => {});
  }
  for (const [i, path] of chosen.slice(0, here).entries()) {
    try {
      await command('loadfile', [path, 'insert-at', String(i)]);
    } catch {
      // mpv older than 0.38: keep what was appended and stop trying.
      break;
    }
  }
  // Awaited: the end of a short file asks for the queue once this returns
  // (`growFolderQueue`), and must see the entries it added.
  await loadPlaylist();
}

/// Read the opened file's folder: the files of its kind (a song's songs, an
/// episode's videos — a folder holding a film and its soundtrack is two
/// queues, not one). Empty when the folder could not be read.
async function folderOfKind(openedPath: string, audio: boolean): Promise<string[]> {
  const siblings = await folderEntries({ path: openedPath }).catch(() => [] as string[]);
  const kind = audio ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  return siblings.filter((p) => kind.includes(extensionOf(p)));
}

/// Those files in the queue's order: an album's by its tags, a season's by name.
async function inQueueOrder(found: string[], audio: boolean): Promise<string[]> {
  if (found.length < 2) return found;
  return audio
    ? albumOrder(found, await audioTrackNumbers({ paths: found }).catch(() => []), baseName)
    : [...found].sort((a, b) => naturalOrder.compare(baseName(a), baseName(b)));
}

/// The folder the queue was built from, kept so that files appearing in it
/// later join the queue: a season still downloading in another program, with
/// the first episodes already being watched. `known` is every file of the
/// kind seen in the folder since the watch began, normalised (`normalizePath`):
/// one that left the folder and came back is not new.
interface FolderWatch {
  opened: string;
  audio: boolean;
  known: Set<string>;
}
let watched: FolderWatch | null = null;
let watchTimer: ReturnType<typeof setInterval> | undefined;
/// Each `queueFolder`, so one that finishes after a later open does nothing.
let folderGen = 0;
/// The look in progress and the watch it is for, so a second asker (the end
/// of a file) waits for its answer — only while that watch is still the one.
let growing: { w: FolderWatch; answer: Promise<boolean> } | null = null;
/// Told whenever a look added files (the end screen, which may be waiting on
/// the last file of the folder for a next one). Set by `onFolderGrew`.
let grew: (() => void) | null = null;

export function onFolderGrew(f: () => void) {
  grew = f;
}
/// The first build of the queue, while it runs: a short file can end before it.
let building: Promise<void> | null = null;

/// How often the queued folder is read again. A directory listing, filtered
/// in memory; the tags of an album are read only when something new is there.
const FOLDER_LOOK_MS = 10_000;

/// How the queue came about: built from the folder of the one file opened, chosen (several files, a
/// torrent's, a playlist), or not known yet — another open has begun and `playlist.entries` may still
/// be the queue it replaces. Kept apart from the watch: "Queue the folder" switched off stops the
/// watch, and the queue it built stays as it is.
export type QueueOrigin = 'folder' | 'chosen' | 'pending';
let queueOrigin: QueueOrigin = 'chosen';

export function queueFrom(): QueueOrigin {
  return queueOrigin;
}

/// The queue is no longer the folder's (another file or a selection opened). `keepQueue`: only the
/// look stops, the queue it built stays (the setting switched off).
export function forgetFolder(keepQueue = false) {
  if (!keepQueue) queueOrigin = 'pending';
  folderGen++;
  watched = null;
  clearInterval(watchTimer);
  watchTimer = undefined;
}

/** Queue the rest of the folder behind a file that is already loading. */
export function queueFolder(openedPath: string): Promise<void> {
  const b = buildFolderQueue(openedPath).finally(() => {
    if (building !== b) return;
    building = null;
    // No folder to queue (a link, the setting off, a folder that does not hold the file).
    if (queueOrigin === 'pending') queueOrigin = 'chosen';
  });
  building = b;
  return b;
}

async function buildFolderQueue(openedPath: string) {
  forgetFolder();
  const gen = folderGen;
  if (!playlist.queueFolder) return;
  // A stream has no folder to look in. (`folder_entries` would take the URL for
  // a path, read a directory that does not exist and fail — harmlessly, but
  // there is no reason to ask.)
  if (isNetworkSource(openedPath)) return;
  const audio = isAudioPath(openedPath);
  const found = await folderOfKind(openedPath, audio);
  if (!found.length || gen !== folderGen) return;
  const videos = await inQueueOrder(found, audio);
  if (gen !== folderGen) return;
  // `samePath`, never `===`: the two sides come from different places — a
  // stored record or mpv's `path` against a directory read in Rust — and on
  // Windows one mixed `E:/Videos\ep1.mkv` costs the whole queue in silence.
  // `findIndex` answers −1, the caller returns without a word, and the player
  // looks like it decided this folder holds no other episodes.
  const at = videos.findIndex((p) => samePath(p, openedPath));
  if (at < 0) {
    // The folder was read and the file we just opened is not in it — a path
    // shape neither side expected, and previously the queue simply never
    // appeared. Say so: this is the only way the next report arrives with the
    // two strings that disagree.
    console.warn('[playlist] opened file not found in its own folder', {
      openedPath,
      example: videos[0],
    });
    return;
  }
  // Watched even when it holds this file alone: the rest may be on its way.
  watched = { opened: openedPath, audio, known: new Set(found.map(normalizePath)) };
  queueOrigin = 'folder';
  // Not while paused mid-file: a listing every 10 s of a paused film is what
  // keeps an external or network disk from sleeping (7.5 operations a second
  // measured on a folder of 3000 files), and the first tick after play resumes
  // catches up. It keeps looking at the end — mpv pauses there too, and the end
  // screen of the last file waits on these looks for the next one to arrive —
  // and during a cast, which holds mpv paused on the file it handed over while
  // the television plays: the cast advances along this same queue.
  watchTimer = setInterval(() => {
    if (!player.paused || player.eofReached || cast.active) void growFolderQueue();
  }, FOLDER_LOOK_MS);
  await queueAround(videos, at, 'folder');
}

/**
 * Put the files that appeared in the queued folder since it was last read
 * into the queue, each where it sorts. True when any was added.
 *
 * Only while a file of that folder is playing: a demo or anything opened
 * without `queueFolder` has a queue of its own. A file that was there before
 * and is not queued stays out — the viewer removed it, or the queue's limit
 * left it out.
 */
export function growFolderQueue(): Promise<boolean> {
  // The queue is still being built from the folder: its answer is whether
  // that build gave this file a next one, or else whether a look after it
  // (a file that came after the build read the folder) did.
  if (building) return building.then(() => neighbour(1) !== null || growFolderQueue());
  const w = watched;
  if (growing && growing.w === w) return growing.answer;
  const now = player.filePath;
  if (!w || !playlist.queueFolder || !now || !w.known.has(normalizePath(now))) return Promise.resolve(false);
  const look = { w, answer: growFolder(w) };
  growing = look;
  void look.answer.finally(() => {
    if (growing === look) growing = null;
  });
  return look.answer;
}

async function growFolder(w: FolderWatch): Promise<boolean> {
  const found = await folderOfKind(w.opened, w.audio);
  if (watched !== w || !found.length) return false;
  const fresh = new Set(found.map(normalizePath).filter((p) => !w.known.has(p)));
  if (!fresh.size) return false;
  const ordered = await inQueueOrder(found, w.audio);
  await loadPlaylist();
  if (watched !== w) return false;
  // Places are worked out against this list, so it has to be the whole of
  // mpv's: a read that failed (empty) or missed entries is left to the next look.
  const playing = player.filePath;
  if (
    playlist.entries.length !== player.playlistCount ||
    !playing ||
    !playlist.entries.some((e) => samePath(e.path, playing))
  ) {
    return false;
  }
  // Known from here: placed now, or left out on purpose (no room).
  for (const p of fresh) w.known.add(p);
  const inserts = queueInserts(
    ordered,
    playlist.entries.map((e) => e.path),
    (p) => fresh.has(normalizePath(p)),
    QUEUE_LIMIT - playlist.entries.length,
  );
  let added = 0;
  for (const { path, at } of inserts) {
    // Something else opened meanwhile (`beforeLoad`): mpv's playlist is no
    // longer the one these places were worked out for.
    if (watched !== w) break;
    try {
      await command('loadfile', at === null ? [path, 'append'] : [path, 'insert-at', String(at)]);
      added++;
    } catch {
      // The ones after it counted on this one being in.
      break;
    }
  }
  if (added) {
    console.info(`[playlist] the folder grew: queued ${added} more`);
    await loadPlaylist();
    grew?.();
  }
  return added > 0;
}

/**
 * Queue the rest of a torrent behind the file being opened.
 *
 * A torrent holding a season *is* a playlist — the roadmap's observation, and it
 * costs nothing here because a URL is only a string: nothing is downloaded until
 * mpv actually reads one, at which point the server selects that file (see the
 * module header in torrent/mod.rs). So a twelve-episode torrent produces a
 * twelve-entry queue that still only fetches the episode being watched.
 *
 * Ordered by the *path inside the torrent*, not the torrent's own file order,
 * which is whatever the person who packed it happened to use.
 */
export async function queueTorrent(files: { path: string; url: string }[], openedUrl: string) {
  if (!playlist.queueFolder || files.length < 2) return;
  const sorted = [...files].sort((a, b) => naturalOrder.compare(a.path, b.path));
  await queueAround(
    sorted.map((f) => f.url),
    sorted.findIndex((f) => f.url === openedUrl),
    'torrent',
  );
}


/// Drop an entry. mpv renumbers what follows, so the list is re-read rather
/// than patched — and removing the entry that is playing is allowed, because
/// mpv handles it by moving on, which is what the viewer asked for.
export async function removeFromQueue(index: number) {
  await command('playlist-remove', [String(index)]).catch(() => {});
  void loadPlaylist();
}
