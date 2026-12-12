/**
 * Watch history, the "continue watching" list, and the privacy rules around them.
 *
 * By default the player remembers where you stopped. It can be turned off
 * entirely, and individual folders can be excluded — inside them NOTHING is
 * written: no position, no snapshot for restoring after an update, no thumbnail
 * storyboard on disk. That last one is enforced in Rust, hence `set_private_paths`;
 * privacy has to hold in all three places or it leaks.
 */

import { isDemoSource } from './demo.svelte';
import { pathsExist, setPrivatePaths } from '$host/files';
import { oembedTitle } from '$host/system';
import {
  clearThumbCache,
  forgetPoster,
  forgetThumbs,
  forgetThumbsUnder,
  posterFrame,
  posterFrameWide,
  posterSaved,
  prunePosters,
  purgeLinkPosters,
} from '$host/thumbs';
import { torrentOfflineFile } from '$host/torrents';
import { open } from '$host/dialogs';

import { baseName, displayName, pathUnder } from './format';
import { t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { type Attempt, latest } from './latest';
import { isNetworkSource, isSong, player, skipKind, type TrackWish } from './player.svelte';
import { noteCleared, noteForgotten, unnoteForgotten } from './import-v1/forgotten';
import { forgetInPending } from './import-v1/pending';
import { neighbours, type RecentItem } from './recents';
import { creditsOf } from './skip-detect.svelte';
import { closingCreditsStart } from './closing-credits';
import { isLocalFile, parseTorrentUrl, sourceId, torrentFolderKey } from './source';
import { storedMode, type UpscaleMode } from './upscale-plan';

/// Seconds to rewind when resuming, so playback starts just before where the
/// viewer left off rather than exactly on it.
export const RESUME_OFFSET = 3;

/// How many entries are looked for on disk before the list is published. They
/// are more than the home screen shows; the rest is checked after it is up.
const CHECK_FIRST = 36;

const HISTORY_KEY = 'frameplayer.history';
const POSITIONS_KEY = 'frameplayer.positions';
const RESUME_KEY = 'frameplayer.resume';
const TRACKS_KEY = 'frameplayer.tracks';

/// `linkPosters`: whether a link's card gets a frame taken while it played
/// (frame-poster.ts). Its own switch because it is the one picture the player
/// keeps that it did not decode from a file on this disk. Absent means on.
/// `seenLimit`: how many files "Recently watched" keeps (`SEEN_LIMITS`). Absent means the default.
type HistoryPrefs = { enabled: boolean; excluded: string[]; linkPosters?: boolean; seenLimit?: number };

/// What "Recently watched" may keep, in Settings → History; the second is the default.
export const SEEN_LIMITS = [10, 30, 50, 100] as const;
const SEEN_DEFAULT = 30;

export type { RecentItem };

class History {
  prefs = $state<HistoryPrefs>({ enabled: true, excluded: [] });
  recent = $state<RecentItem[]>([]);
  /// The card that was just removed and can be put back, by its name.
  removedName = $state<string | null>(null);
}

export const history = new History();

// ---- Chosen tracks, per file ---------------------------------------------
// A separate store from the watch positions on purpose: those are deleted once
// a file is finished (past 97%), and "which dub I watch this show in" should
// outlive finishing an episode. Only *explicit* choices are recorded — mirroring
// back whatever mpv auto-selected would freeze it against later alang/slang
// changes for no benefit.

/// Legacy shape: plain mpv ids, written before the choice learned to describe
/// itself. Still read so a remembered dub is not silently lost on upgrade —
/// an id is meaningless in another file, but it is exact in the one it came
/// from, which is where it was stored.
type TrackChoice = { aid?: string; sid?: string; ts: number };

type TrackEntry = {
  audio?: TrackWish;
  sub?: TrackWish;
  /// The second subtitle (`secondary-sid`). Remembered exactly like the first —
  /// a description, per source and per folder — because a viewer learning a
  /// language wants the pair back in the next episode, not one of them.
  sub2?: TrackWish;
  /// Subtitle and audio delay, in seconds. Same store as the track choice
  /// because it answers the same question — "how does this file need to be
  /// played" — and has the same lifetime: a badly muxed rip needs its half
  /// second every time it is opened, long after the position is forgotten.
  subDelay?: number;
  audioDelay?: number;
  /// `secondary-sub-delay`: the second subtitle is usually another release's
  /// file and off by its own amount.
  sub2Delay?: number;
  /// mpv's `sub-speed`: subtitle fps / video fps, for a subtitle made for a
  /// different frame rate. Here for the same reason as the delays, and per
  /// source for the same reason too.
  subSpeed?: number;
  /// The black bars removed from this file's picture (crop.svelte.ts), as a
  /// cache of the rectangle this file came to. What the viewer *chose* is
  /// `cropMode`, kept for the playlist; the rectangle is never shared, because
  /// one file's bars inherited by another cut picture off.
  crop?: SavedCrop;
  /// In the folder store only: the crop mode chosen anywhere in this playlist
  /// ('none' included, so turning it off on one episode turns it off for all).
  cropMode?: string;
  /// Brightness, contrast, saturation, gamma and hue (picture-adjust.svelte.ts). In
  /// the file store when it applies to one file, in the folder store when it
  /// applies to the playlist.
  adjust?: Adjust;
  /// The upscaler (upscale.svelte.ts), in the same two stores as `adjust` and
  /// for the same reason; 'off' is kept in the file store only where the
  /// playlist would otherwise show through.
  upscale?: UpscaleMode;
  ts: number;
};

/// mpv's five equalizer properties, each -100..100.
export type Adjust = { brightness: number; contrast: number; saturation: number; gamma: number; hue: number };

/// A record written before hue existed has four fields; reading it as five
/// keeps every consumer from seeing `undefined` where a slider wants a number.
function fullAdjust(a: Partial<Adjust> | null | undefined): Adjust | null {
  return a ? { brightness: 0, contrast: 0, saturation: 0, gamma: 0, hue: 0, ...a } : null;
}

/// How a crop was chosen, and the rectangle it came to. The rectangle is stored
/// rather than recomputed so reopening a file does not decode it again; the
/// frame size beside it is what places the hover preview on the kept part.
export type SavedCrop = { mode: string; rect: string; fw: number; fh: number };

function tracksLoad(): Record<string, TrackChoice> {
  try {
    return JSON.parse(localStorage.getItem(TRACKS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberTrackChoice(path: string, kind: 'audio' | 'sub', value: string) {
  if (isPrivatePath(path)) return;
  try {
    const map = tracksLoad();
    const entry: TrackChoice = { ...map[path], ts: Date.now() };
    if (kind === 'audio') entry.aid = value;
    else entry.sid = value;
    map[path] = entry;
    const keys = Object.keys(map);
    if (keys.length > 300) {
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - 300)) delete map[k];
    }
    localStorage.setItem(TRACKS_KEY, JSON.stringify(map));
  } catch {
    // localStorage unavailable — not critical
  }
}

export function trackChoiceFor(path: string): TrackChoice | null {
  if (isPrivatePath(path)) return null;
  const entry = tracksLoad()[sourceId(path)];
  // Only the legacy shape has these; the new one stores descriptors.
  return entry && (entry.aid || entry.sid) ? entry : null;
}

// ---- Titles of network sources --------------------------------------------
//
// One cache, keyed by source id, filled from two places. mpv gives a title for
// free once a video plays (yt-dlp resolves it), and that covers everything ever
// watched. What it cannot cover is a link sitting in a list having never played
// — or one whose load failed — and there the site's own oEmbed endpoint is
// asked instead. Both write here, so the rest of the UI has one place to look.

const TITLES_KEY = 'frameplayer.titles';
const TITLES_LIMIT = 200;

function titlesLoad(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TITLES_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function titleFor(src: string): string | null {
  return titlesLoad()[sourceId(src)] ?? null;
}

export function rememberTitle(src: string, title: string) {
  if (!title.trim() || isPrivatePath(src) || isDemoSource(src)) return;
  try {
    const map = titlesLoad();
    const id = sourceId(src);
    if (map[id] === title) return;
    map[id] = title;
    const keys = Object.keys(map);
    // No timestamps here — a title never goes stale, so the oldest inserted is
    // as good a thing to drop as any, and the order Object.keys returns is
    // insertion order.
    if (keys.length > TITLES_LIMIT) {
      for (const k of keys.slice(0, keys.length - TITLES_LIMIT)) delete map[k];
    }
    localStorage.setItem(TITLES_KEY, JSON.stringify(map));
  } catch {
    // localStorage unavailable — not critical
  }
}

/**
 * Ask the site what the video is called, and remember the answer.
 *
 * Only when nothing is known already, and never for a local file: this is a
 * request that tells someone what is being watched, so it goes only to the site
 * already serving the video and only when there is something to gain.
 *
 * `standIn` says which names are not titles at all (the caller knows the file
 * name mpv puts in a title's place): a remembered one is passed over, and the
 * site is asked instead.
 */
export async function resolveTitle(
  src: string,
  standIn: (title: string) => boolean = () => false,
): Promise<string | null> {
  if (!isNetworkSource(src) || isPrivatePath(src)) return null;
  const known = titleFor(src);
  if (known && !standIn(known)) return known;
  const title = await oembedTitle<string | null>({ url: src }).catch(() => null);
  if (!title || standIn(title)) return null;
  rememberTitle(src, title);
  return title;
}

// ---- Subtitles we downloaded ----------------------------------------------
//
// A record of the files this player put on disk, and the only thing that
// distinguishes them from a subtitle the viewer made, corrected or dragged in.
// It exists for one action: removing a subtitle track. Detaching one we
// downloaded has to delete the file as well, because it was deliberately named
// so `sub-auto=fuzzy` picks it up — leave it and the removal quietly undoes
// itself the next time the episode is opened. A file we did not create is never
// deleted, so an unrecorded path simply detaches.
//
// Privacy-gated like the position store: the path is named after the video, so
// keeping it says what was watched.

const DOWNLOADED_SUBS_KEY = 'frameplayer.subs';
const DOWNLOADED_SUBS_LIMIT = 200;

/**
 * Path → the file's SHA-256 as downloaded, newest first: the hash is what lets
 * the host tell the file still at that path from one the viewer put there since,
 * which is then only detached. A bare list of paths (version 1's shape) reads as
 * paths with no hash, and is written back as the map.
 */
function downloadedSubs(): Record<string, string | null> {
  try {
    const stored = JSON.parse(localStorage.getItem(DOWNLOADED_SUBS_KEY) ?? '{}');
    if (Array.isArray(stored)) {
      return Object.fromEntries(stored.filter((x) => typeof x === 'string').map((x: string) => [x, null]));
    }
    if (!stored || typeof stored !== 'object') return {};
    return Object.fromEntries(
      Object.entries(stored as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v : null]),
    );
  } catch {
    return {};
  }
}

export function rememberDownloadedSub(path: string, sha256: string) {
  if (!history.prefs.enabled || isPrivatePath(path)) return;
  try {
    const rest = Object.entries(downloadedSubs()).filter(([k]) => k !== path);
    const next = Object.fromEntries([[path, sha256], ...rest].slice(0, DOWNLOADED_SUBS_LIMIT));
    localStorage.setItem(DOWNLOADED_SUBS_KEY, JSON.stringify(next));
  } catch {
    // localStorage unavailable — the subtitle still works, it just cannot be
    // told apart from the viewer's own later on.
  }
}

/** The SHA-256 of the file this player downloaded to `path`, or null: not ours, or recorded without one. */
export function downloadedSubIdentity(path: string): string | null {
  return downloadedSubs()[path] ?? null;
}

export function forgetDownloadedSub(path: string) {
  try {
    const next = downloadedSubs();
    delete next[path];
    localStorage.setItem(DOWNLOADED_SUBS_KEY, JSON.stringify(next));
  } catch {
    // nothing to do
  }
}

// ---- Recent links ---------------------------------------------------------

const LINKS_KEY = 'frameplayer.links';
/// Declared here rather than in torrent/remembered.ts because `IDENTIFIED_STORES`
/// has to name it and the dependency runs torrent → history, never back.
export const TORRENTS_KEY = 'frameplayer.torrents';
const LINKS_LIMIT = 8;

/// Links, most recent first. Kept apart from the watch positions because they
/// answer a different question: not "where did I stop" but "what did I paste" —
/// a link is worth offering again even when it was closed after ten seconds,
/// which is exactly when nothing reaches the position store.
export function recentLinks(): string[] {
  if (!history.prefs.enabled) return [];
  try {
    const list = JSON.parse(localStorage.getItem(LINKS_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberLink(url: string) {
  if (!history.prefs.enabled) return;
  try {
    // Compared by identity, so the same video pasted from a share button and
    // from the address bar does not fill the list twice.
    const id = sourceId(url);
    const next = [url, ...recentLinks().filter((x) => sourceId(x) !== id)].slice(0, LINKS_LIMIT);
    localStorage.setItem(LINKS_KEY, JSON.stringify(next));
  } catch {
    // localStorage unavailable — not critical
  }
}

export function forgetLinks() {
  try {
    localStorage.removeItem(LINKS_KEY);
  } catch {
    // nothing to do
  }
}

// ---- Chosen tracks, per file and per folder -------------------------------
//
// Two scopes, and the second is the point: watching episode 1 with the Russian
// dub should mean episode 2 opens with it too, and the file-keyed store can
// never say that — the next episode is a path it has never seen.
//
// The folder is the scope rather than "everywhere", because a folder is what a
// season is, and it is already what the play queue is built from. A global
// memory would carry an anime's Japanese track onto an unrelated film; a
// per-queue one would not survive a restart. A folder of assorted downloads
// degrades to roughly "the last thing I picked", which is a fair answer there.
//
// **A torrent has a folder too, and reading it as a stream cost this exactly
// where it is wanted most.** An episode plays from
// `http://127.0.0.1:<port>/t/<hash>/<index>/<name>`, so `isNetworkSource` is
// true for it and both halves of the folder scope were skipped — every episode
// of a season an island, a dub picked on the first forgotten by the second, and
// mpv's own `alang` quietly taking the first track of the right language
// instead (on a release carrying seven Russian dubs, reliably the wrong one).
// The guard is right about a *site* and wrong about a torrent: an info hash is
// the most exact folder there is, one torrent being one season, and
// `parseTorrentUrl` already reads it out of the URL.
//
// So the question is "which folder is this in", asked once. It used to be
// spelled out at both call sites, which is what let them be a pair that could
// disagree — and a scope guarded on two sides is only ever as good as the
// looser one.

const FOLDER_TRACKS_KEY = 'frameplayer.tracks.folder';

/**
 * The folder scope a source belongs to, or null for one that has none.
 *
 * A local path gives its directory, case-insensitively — like the privacy roots
 * and for the same reason: the same folder comes back spelled differently
 * depending on how the file was opened. A torrent gives `torrent:<hash>/`,
 * which is the folder its episodes sit in. Any other URL gives null, because a
 * site is not a folder: taking one would put every video on it into a single
 * `youtube.com/watch` bucket deciding the dub for all of them.
 *
 * **The trailing slash on the torrent key is load-bearing rather than
 * cosmetic**: it makes the key its own `torrent:<hash>/` prefix, which is the
 * question `purgeTorrentHistory` asks — so forgetting a torrent takes the dub
 * chosen for that season with it, and the purge needed no widening to reach a
 * store that until now could never hold anything it was looking for.
 */
function folderScopeKey(path: string): string | null {
  const torrent = parseTorrentUrl(path);
  // `parseTorrentUrl` lower-cases the hash, exactly as `sourceId` does.
  if (torrent) return torrentFolderKey(torrent.infoHash);
  if (isNetworkSource(path)) return null;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return (cut > 0 ? path.slice(0, cut) : path).toLowerCase();
}

function entriesLoad(key: string): Record<string, TrackEntry> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    return {};
  }
}

/// True when it was written.
function entriesSave(key: string, map: Record<string, { ts: number }>, limit: number): boolean {
  try {
    const keys = Object.keys(map);
    if (keys.length > limit) {
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - limit)) delete map[k];
    }
    localStorage.setItem(key, JSON.stringify(map));
    return true;
  } catch {
    // localStorage unavailable — not critical
    return false;
  }
}

/**
 * Record an explicit pick, for this file and for its folder.
 *
 * Both, because they answer different questions: the file remembers exactly
 * what was playing here, the folder remembers what to look for next door. Only
 * explicit picks get here — mirroring back whatever mpv auto-selected would
 * freeze it against later `alang`/`slang` changes for no benefit.
 */
export function rememberTrack(path: string, kind: 'audio' | 'sub' | 'sub2', wish: TrackWish) {
  if (isPrivatePath(path)) return;
  const scopes: [string, string, number][] = [[TRACKS_KEY, sourceId(path), 300]];
  const folder = folderScopeKey(path);
  if (folder) scopes.push([FOLDER_TRACKS_KEY, folder, 200]);
  for (const [key, id, limit] of scopes) {
    const map = entriesLoad(key);
    map[id] = { ...map[id], [kind]: wish, ts: Date.now() };
    entriesSave(key, map, limit);
  }
}

/**
 * Record a delay the viewer dialled in. Per source only — never per folder:
 * a mux error belongs to one file, and applying one episode's correction to
 * the next would be inventing a fault the next one may not have.
 */
export function rememberDelay(path: string, kind: 'sub' | 'audio' | 'sub2', seconds: number) {
  if (isPrivatePath(path)) return;
  const map = entriesLoad(TRACKS_KEY);
  const id = sourceId(path);
  const field = kind === 'sub' ? 'subDelay' : kind === 'sub2' ? 'sub2Delay' : 'audioDelay';
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  // Zero is the default, so it is stored as "nothing to say" rather than as a
  // value — otherwise resetting a delay would leave a record behind for ever.
  if (seconds === 0) delete entry[field];
  else entry[field] = seconds;
  map[id] = entry;
  entriesSave(TRACKS_KEY, map, 300);
}

/// Delays recorded for this source, zero meaning none. Zero is also what must
/// be applied when there is no record: mpv keeps `sub-delay` across a file
/// change (measured), so an unset one is the previous file's still in force.
export function delaysFor(path: string): { sub: number; audio: number; sub2: number } {
  if (isPrivatePath(path)) return { sub: 0, audio: 0, sub2: 0 };
  const entry = entriesLoad(TRACKS_KEY)[sourceId(path)];
  return { sub: entry?.subDelay ?? 0, audio: entry?.audioDelay ?? 0, sub2: entry?.sub2Delay ?? 0 };
}

/// Record the subtitle stretch chosen for this source. 1 deletes the record,
/// for the reason zero does for a delay.
export function rememberSubSpeed(path: string, factor: number) {
  if (isPrivatePath(path)) return;
  const map = entriesLoad(TRACKS_KEY);
  const id = sourceId(path);
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (factor === 1) delete entry.subSpeed;
  else entry.subSpeed = factor;
  map[id] = entry;
  entriesSave(TRACKS_KEY, map, 300);
}

/// The stretch recorded for this source, 1 meaning none — which, like a zero
/// delay, has to be applied rather than assumed: mpv keeps `sub-speed` across
/// a `loadfile` (measured on 0.41).
export function subSpeedFor(path: string): number {
  if (isPrivatePath(path)) return 1;
  return entriesLoad(TRACKS_KEY)[sourceId(path)]?.subSpeed ?? 1;
}

/// Record the crop chosen for this source; null deletes it.
export function rememberCrop(path: string, crop: SavedCrop | null) {
  if (isPrivatePath(path)) return;
  const map = entriesLoad(TRACKS_KEY);
  const id = sourceId(path);
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (crop) entry.crop = crop;
  else delete entry.crop;
  map[id] = entry;
  entriesSave(TRACKS_KEY, map, 300);
}

export function cropFor(path: string): SavedCrop | null {
  if (isPrivatePath(path)) return null;
  return entriesLoad(TRACKS_KEY)[sourceId(path)]?.crop ?? null;
}

/// Whether this source has a playlist scope at all: a folder, or a torrent.
export function hasPlaylistScope(path: string): boolean {
  return !!folderScopeKey(path);
}

/// Record the crop mode for this source's playlist. No-op for a link, which
/// has none.
export function rememberCropMode(path: string, mode: string) {
  if (isPrivatePath(path)) return;
  const key = folderScopeKey(path);
  if (!key) return;
  const map = entriesLoad(FOLDER_TRACKS_KEY);
  map[key] = { ...map[key], cropMode: mode, ts: Date.now() };
  entriesSave(FOLDER_TRACKS_KEY, map, 200);
}

export function cropModeFor(path: string): string | null {
  if (isPrivatePath(path)) return null;
  const key = folderScopeKey(path);
  return key ? (entriesLoad(FOLDER_TRACKS_KEY)[key]?.cropMode ?? null) : null;
}

// ---- Picture adjustments ---------------------------------------------------
// Three scopes, narrowest first: this file, its playlist (the folder, or the
// torrent), every file. The global one has a key of its own because it belongs
// to no source at all.

const ADJUST_KEY = 'frameplayer.picture';

export type AdjustScope = 'file' | 'folder' | 'all';

/// What each scope holds for this source, and whether it has a folder scope at
/// all (a link does not).
export function adjustScopes(path: string): {
  file: Adjust | null;
  folder: Adjust | null;
  all: Adjust | null;
  hasFolder: boolean;
} {
  const folderKey = folderScopeKey(path);
  const priv = isPrivatePath(path);
  return {
    file: priv ? null : fullAdjust(entriesLoad(TRACKS_KEY)[sourceId(path)]?.adjust),
    folder: priv || !folderKey ? null : fullAdjust(entriesLoad(FOLDER_TRACKS_KEY)[folderKey]?.adjust),
    all: loadAdjustAll(),
    hasFolder: !!folderKey,
  };
}

export function loadAdjustAll(): Adjust | null {
  try {
    const raw = localStorage.getItem(ADJUST_KEY);
    return raw ? fullAdjust(JSON.parse(raw) as Partial<Adjust>) : null;
  } catch {
    return null;
  }
}

/// Write one scope for this source; null deletes it. A file under a private
/// root keeps nothing in the per-source stores, as with every other record.
/// `path` is not read for `all`.
export function writeAdjust(path: string, scope: AdjustScope, value: Adjust | null) {
  if (scope === 'all') {
    try {
      if (value) localStorage.setItem(ADJUST_KEY, JSON.stringify(value));
      else localStorage.removeItem(ADJUST_KEY);
    } catch {
      // not critical: the choice simply will not survive a restart
    }
    return;
  }
  if (isPrivatePath(path)) return;
  const [key, id, limit] =
    scope === 'file'
      ? [TRACKS_KEY, sourceId(path), 300]
      : [FOLDER_TRACKS_KEY, folderScopeKey(path), 200];
  if (!id) return;
  const map = entriesLoad(key);
  if (!value && !map[id]?.adjust) return;
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (value) entry.adjust = value;
  else delete entry.adjust;
  map[id] = entry;
  entriesSave(key, map, limit as number);
}

// ---- The upscaler -----------------------------------------------------------
// Two scopes, this file and its playlist, in the stores the picture
// adjustments use. There is no global one: whether a picture is worth
// enlarging is a property of a source, and a season shares one.

export type UpscaleScope = 'file' | 'folder';

/// What each scope holds for this source, and whether it has a folder scope at
/// all (a link does not).
export function upscaleScopes(path: string): {
  file: UpscaleMode | null;
  folder: UpscaleMode | null;
  hasFolder: boolean;
} {
  const folderKey = folderScopeKey(path);
  const priv = isPrivatePath(path);
  return {
    file: priv ? null : storedMode(entriesLoad(TRACKS_KEY)[sourceId(path)]?.upscale),
    folder: priv || !folderKey ? null : storedMode(entriesLoad(FOLDER_TRACKS_KEY)[folderKey]?.upscale),
    hasFolder: !!folderKey,
  };
}

/// Write one scope for this source; null deletes it. Nothing is kept for a
/// file under a private root.
export function writeUpscale(path: string, scope: UpscaleScope, value: UpscaleMode | null) {
  if (isPrivatePath(path)) return;
  const [key, id, limit] =
    scope === 'file'
      ? [TRACKS_KEY, sourceId(path), 300]
      : [FOLDER_TRACKS_KEY, folderScopeKey(path), 200];
  if (!id) return;
  const map = entriesLoad(key);
  if (!value && !map[id]?.upscale) return;
  const entry: TrackEntry = { ...map[id], ts: Date.now() };
  if (value) entry.upscale = value;
  else delete entry.upscale;
  map[id] = entry;
  entriesSave(key, map, limit as number);
}

/// What to look for in this file: what was picked here before, or failing that
/// what was picked in this folder.
export function trackWishFor(path: string, kind: 'audio' | 'sub' | 'sub2'): TrackWish | null {
  if (isPrivatePath(path)) return null;
  const own = entriesLoad(TRACKS_KEY)[sourceId(path)]?.[kind];
  if (own) return own;
  const folder = folderScopeKey(path);
  if (!folder) return null;
  return entriesLoad(FOLDER_TRACKS_KEY)[folder]?.[kind] ?? null;
}

/// `title` is what the player itself displayed — mpv's `media-title`, i.e. the
/// container's own metadata, or the real name yt-dlp resolved for a link. Kept
/// because the start screen has nothing else to go on: from a path alone the
/// best possible answer is a tidied file name, and for a URL it is a video id.
/// Keyed by `sourceId`, not by path — see source.ts. `src` is what to hand
/// `loadfile` to open it again, which for a local file is the key itself; that
/// identity is what lets every record written before this change be read
/// without a migration.
export function positionsLoad(): Record<
  string,
  { pos: number; dur: number; ts: number; title?: string; src?: string }
> {
  try {
    return JSON.parse(localStorage.getItem(POSITIONS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

// ---- Pinned ---------------------------------------------------------------
//
// A record of its own rather than a mark on a position: a finished video's
// position is deleted, and what was pinned stays. In a key of its own because
// the positions are in a format version 1 reads and writes. It names what was
// watched as plainly as a position does, so it is one of `IDENTIFIED_STORES`,
// nothing private is written to it, and nothing private is read out of it.

const PINS_KEY = 'frameplayer.pins';
const PINS_LIMIT = 60;

type Pin = { ts: number; dur: number; title?: string; src: string };

function pinsLoad(): Record<string, Pin> {
  try {
    const map: unknown = JSON.parse(localStorage.getItem(PINS_KEY) ?? '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? (map as Record<string, Pin>) : {};
  } catch {
    return {};
  }
}

/** Pin these, or let them go. */
export function setPinned(items: readonly RecentItem[], on: boolean) {
  try {
    const map = pinsLoad();
    for (const item of items) {
      if (!on) delete map[item.id];
      else if (!isPrivatePath(item.path) && !isDemoSource(item.path)) {
        map[item.id] = { ts: item.ts, dur: item.dur, title: item.title ?? undefined, src: item.path };
      }
    }
    entriesSave(PINS_KEY, map, PINS_LIMIT);
  } catch {
    // localStorage unavailable — not critical
  }
  const pins = pinsLoad();
  const positions = positionsLoad();
  const next = upNextLoad();
  for (const item of history.recent) {
    item.pinned = item.id in pins;
    item.seenOnly = !item.pinned && !(item.id in positions) && !(item.id in next);
  }
  // An entry that was there for its pin alone leaves, and its saved poster with it, which also
  // refuses one still being decoded for its card (`dropPoster`). The file playing keeps its own, and
  // one "Recently watched" holds stays there.
  const alone = (item: RecentItem) => item.seenOnly === true && item.seen === undefined;
  const playing = player.filePath ? sourceId(player.filePath) : null;
  const gone = history.recent.filter(alone).map((item) => item.id).filter((id) => id !== playing);
  dropRecent(alone);
  for (const id of gone) dropPoster(id);
}

// ---- Recently watched -----------------------------------------------------
//
// Every file played past the start, finished ones included, as the list
// "Recently watched" shows it: one record per source id, the newest
// `seenLimit` of them and no more. The positions cannot be that list — a
// finished film's is deleted, which is the point of them. It names what was
// watched as plainly as a position does, so it is one of `IDENTIFIED_STORES`
// and nothing private is written to it.

const SEEN_KEY = 'frameplayer.seen';

type Seen = { ts: number; pos: number; dur: number; title?: string; src: string; done?: boolean };

function seenLoad(): Record<string, Seen> {
  return mapAt(SEEN_KEY) as Record<string, Seen>;
}

/** How many files "Recently watched" keeps. */
export function seenLimit(): number {
  const n = history.prefs.seenLimit;
  return SEEN_LIMITS.includes(n as (typeof SEEN_LIMITS)[number]) ? (n as number) : SEEN_DEFAULT;
}

/** Keep this many; what is over it goes now, not at the next write. */
export function setSeenLimit(n: number) {
  history.prefs.seenLimit = n;
  saveHistoryPrefs();
  entriesSave(SEEN_KEY, seenLoad(), seenLimit());
  void loadRecent();
}

// ---- The next file of a queue ---------------------------------------------
//
// A file of a queue watched to its end leaves "continue watching" (its
// position is deleted), and with it the way back to the series: the next file
// has no position until it has played for a while. This store is that card —
// the file after the finished one, from its beginning — until the next file
// is watched past its start (then its own position stands for it), finished,
// or removed. `up-next.ts` decides which file is the next one.

const UP_NEXT_KEY = 'frameplayer.upnext';
const UP_NEXT_LIMIT = 30;

type UpNext = { ts: number; title?: string; src: string };

function upNextLoad(): Record<string, UpNext> {
  return mapAt(UP_NEXT_KEY) as Record<string, UpNext>;
}

/** Offer `next` in "continue watching", from its beginning: `finished`, before it in the queue, was watched to its end. */
/// True when the card was written.
export function rememberUpNext(finished: string, next: string, title?: string): boolean {
  if (isPrivatePath(finished) || isPrivatePath(next) || isDemoSource(next)) return false;
  const id = sourceId(next);
  // Already started: its own position is the card. Already finished: nothing to come back to.
  if (id in positionsLoad() || seenLoad()[id]?.done) return false;
  const map = upNextLoad();
  // The finished one may have been an offered next file itself.
  delete map[sourceId(finished)];
  map[id] = { ts: Date.now(), title: title || map[id]?.title, src: next };
  // Written, and not the one the limit took (a clock set back makes it the oldest).
  return entriesSave(UP_NEXT_KEY, map, UP_NEXT_LIMIT) && id in map;
}

/// A `Record` kept in localStorage, or an empty one for anything unreadable.
function mapAt(key: string): Record<string, unknown> {
  try {
    const map: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? (map as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadHistoryPrefs() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) history.prefs = { enabled: true, excluded: [], ...JSON.parse(raw) };
  } catch {
    // corrupt entry — the defaults stay
  }
  pushPrivatePaths();
}

function saveHistoryPrefs() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.prefs));
  } catch {
    // not critical
  }
  pushPrivatePaths();
}

/// Hand the list to Rust, where it decides whether to create a thumbnail cache
/// file at all. History switched off is private wholesale, not by folder.
function pushPrivatePaths() {
  void setPrivatePaths({
    paths: history.prefs.excluded,
    all: !history.prefs.enabled,
  }).catch(() => {});
}

/// Mirror of the Rust `is_private` check: matching on a path component boundary
/// (otherwise "/Movies" would swallow "/Movies2"), case-insensitive.
export function isPrivatePath(path: string): boolean {
  if (!history.prefs.enabled) return true;
  return history.prefs.excluded.some((root) => pathUnder(path, root));
}

/// Whether an excluded folder lies inside this one. For a folder standing in for a file whose own
/// path is not known yet (a torrent's, before the file is on disk): the file may be under that
/// exclusion, which `isPrivatePath(folder)` cannot see.
export function hasPrivateInside(folder: string): boolean {
  return history.prefs.enabled && history.prefs.excluded.some((root) => pathUnder(root, folder));
}

/**
 * Past this, a video counts as finished: its position record is deleted, so it
 * leaves "continue watching" rather than sitting there at 99 %.
 *
 * That deletion is *why* a finished episode leaves no trace, and the torrent
 * store keeps its own record of watched episodes precisely to fill the gap —
 * through `finishedAt`, the same test, since two that must agree would drift.
 * The closing credits end a film earlier than this (`finishedAt`).
 */
export const FINISHED_FRACTION = 0.97;

/// Where the closing credits of the file playing begin, or null — for another
/// file, or one whose credits are not known (closing-credits.ts).
function creditsFrom(path: string): number | null {
  if (path !== player.filePath) return null;
  // Only this file's chapters: right after a file opens the list is still the
  // previous one's, whose credits would end this film wherever it resumes.
  const own = player.chaptersOf === path ? player.chapters : [];
  const chapters = own.map((c) => ({ time: c.time, credits: skipKind(c) === 'credits' }));
  return closingCreditsStart(chapters, player.duration, creditsOf(path)?.start ?? null);
}

/// Whether this place in this file counts as having watched it: past 97 %, or
/// in the closing credits — a chapter named so, or credits found by their song
/// or picture. Stopped there, a "continue watching" card would open on the cast
/// list, and nobody comes back for that. The torrent store's "watched" mark
/// asks the same question (torrent/poll.svelte.ts).
export function finishedAt(
  path: string,
  pos: number,
  dur: number,
  credits: number | null = creditsFrom(path),
): boolean {
  return (dur > 0 && pos / dur > FINISHED_FRACTION) || (credits !== null && pos >= credits);
}

/// Whether this place counts as having started watching: the 15 seconds below,
/// or 5 % of a short file.
function startedAt(pos: number, dur: number): boolean {
  return pos >= (dur > 0 ? Math.min(15, dur * 0.05) : 15);
}

/// Whether `persistPosition` keeps an entry for this place in this file — the
/// one test, so a poster (frame-poster.ts) is not taken for an entry the
/// history is about to drop. `credits` is where the closing credits begin,
/// looked up for the file playing unless the caller kept it from earlier.
export function positionKept(
  path: string,
  pos: number,
  dur: number,
  credits: number | null = creditsFrom(path),
): boolean {
  // The "started watching" threshold is 15 seconds, but no more than 5% of
  // the duration. A flat 15 s on its own made short clips unrecordable in
  // principle: a 17-second clip had a two-second window between "not started"
  // (15 s) and "already finished" (97% = 17 s), and anything under 15.5 s
  // never entered the history at all. Long files are unaffected: 5% of a
  // two-hour film is 6 minutes, so the threshold stays those same 15 s.
  const watched = startedAt(pos, dur);
  const finished = finishedAt(path, pos, dur, credits);
  // A song starts from the top every time and is not something to "continue
  // watching": an album played through would otherwise fill the start screen
  // with half-heard tracks, and the next play of each would open mid-verse.
  // Records written before this rule are dropped as the song plays.
  return watched && !finished && !isSong(path, dur);
}

/// Who wants to hear that a file was finished as its position was written: the
/// torrent store's "watched" mark, which otherwise hears it only from its
/// once-a-second poll — and a pause in the credits followed by closing the
/// window can fall between two polls, leaving the episode with neither a
/// position nor the mark. `torrent/poll.svelte.ts` registers itself; it
/// imports this module, so the call cannot go the other way.
const finishedHooks: ((path: string) => void)[] = [];

export function onFinished(hook: (path: string) => void) {
  finishedHooks.push(hook);
}

/// Played past its start: on top of "Recently watched", and no longer an offered next file (its own
/// position, or its end, says what it is now). A song is not something to come back to, as below.
function noteSeen(id: string, path: string, pos: number, dur: number, title: string | undefined, done: boolean) {
  const next = upNextLoad();
  if (id in next) {
    delete next[id];
    entriesSave(UP_NEXT_KEY, next, UP_NEXT_LIMIT);
  }
  if (isSong(path, dur)) return;
  const map = seenLoad();
  map[id] = { ts: Date.now(), pos, dur, title: title || map[id]?.title, src: path, done };
  entriesSave(SEEN_KEY, map, seenLimit());
}

export function persistPosition(
  path: string,
  pos: number,
  dur: number,
  title?: string,
  credits: number | null = creditsFrom(path),
) {
  // A demo is nobody's file: neither its place nor its made-up title is kept.
  if (isPrivatePath(path) || isDemoSource(path)) return;
  try {
    const map = positionsLoad();
    const id = sourceId(path);
    const before = Object.keys(map);
    const finished = finishedAt(path, pos, dur, credits);
    if (finished) for (const hook of finishedHooks) hook(path);
    if (startedAt(pos, dur)) noteSeen(id, path, pos, dur, title, finished);
    if (!positionKept(path, pos, dur, credits)) delete map[id];
    // The title is only overwritten by a real one: mpv reports `media-title` a
    // beat after the file opens, and a null in the meantime must not erase what
    // an earlier viewing recorded.
    else map[id] = { pos, dur, ts: Date.now(), title: title || map[id]?.title, src: path };
    const keys = Object.keys(map);
    if (keys.length > 300) {
      keys.sort((a, b) => map[a].ts - map[b].ts);
      for (const k of keys.slice(0, keys.length - 300)) delete map[k];
    }
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(map));
    // An entry that leaves — finished, a song, past the cap — takes its saved
    // poster with it, unless a pin keeps the card: nothing else would ever ask
    // for that file again.
    const pins = pinsLoad();
    const seen = seenLoad();
    for (const gone of before) {
      if (!(gone in map) && !(gone in pins) && !(gone in seen)) dropPoster(gone);
    }
  } catch {
    // localStorage unavailable — not critical
  }
}

/// Who wants to hear that a saved poster went with its entry: the capture from
/// the picture on screen, which then takes the next frame as if none had been
/// kept (`frame-poster.ts` registers itself; it imports this module, so the
/// call cannot go the other way).
const posterForgottenHooks: ((id: string) => void)[] = [];

export function onPosterForgotten(hook: (id: string) => void) {
  posterForgottenHooks.push(hook);
}

/// Delete one entry's saved poster, and say so.
function dropPoster(id: string) {
  posterInvalidated(id);
  // Its card may stay until the list is next read: no read of it is started or shown meanwhile.
  posterDeleting.add(id);
  void forgetPoster({ id })
    .catch(() => {})
    .finally(() => {
      posterDeleting.delete(id);
      retryPosters();
    });
  for (const hook of posterForgottenHooks) hook(id);
}

/// Delete every saved poster no card can show any more: the backstop for an
/// entry removed by a path that did not know about posters (`clearRecent`, a
/// pin let go, a record moved by "Locate", one from before they existed). Kept:
/// the positions, the pins, the file playing (its poster may be being taken
/// right now) and a removal that can still be undone.
function prunePostersNow() {
  const keep = [...Object.keys(positionsLoad()), ...Object.keys(pinsLoad()), ...Object.keys(seenLoad()), ...Object.keys(upNextLoad())];
  if (player.filePath) keep.push(sourceId(player.filePath));
  if (removed) keep.push(...removed.paths.map(sourceId));
  void prunePosters({ keep }).catch(() => {});
}

/// Last position seen, so it can still be committed once the file is already
/// gone from mpv (a playlist switch blanks the mirrors first).
/// The credits' start goes with it for the same reason: the chapters and the
/// found credits are the next file's by the time it is committed.
let lastKnownPos: { path: string; pos: number; dur: number; title: string | null; credits: number | null } | null =
  null;
let lastPosSaveTs = 0;

/** Updates lastKnownPos on every call, writes to the store at most every 5 s. */
export function maybeRecordPosition(force = false) {
  if (!player.filePath || player.duration <= 0 || isDemoSource(player.filePath)) return;
  lastKnownPos = {
    path: player.filePath,
    pos: player.timePos,
    dur: player.duration,
    // What the title bar is showing, which for a link is the name yt-dlp
    // resolved and for a container its own metadata.
    title: player.mediaTitle,
    credits: creditsFrom(player.filePath),
  };
  const now = performance.now();
  if (!force && now - lastPosSaveTs < 5000) return;
  lastPosSaveTs = now;
  persistPosition(
    player.filePath,
    player.timePos,
    player.duration,
    player.mediaTitle ?? undefined,
    lastKnownPos.credits,
  );
}

/** Commit whatever was last seen — on file change and on window close. */
export function flushPosition() {
  if (!lastKnownPos) return;
  persistPosition(
    lastKnownPos.path,
    lastKnownPos.pos,
    lastKnownPos.dur,
    lastKnownPos.title ?? undefined,
    lastKnownPos.credits,
  );
  lastKnownPos = null;
}

/**
 * Snapshot of "what to open after the restart" (same file, same position).
 * Written BEFORE an update install: on Windows the NSIS installer kills the
 * process inside downloadAndInstall, and code after it never runs.
 */
/// Note this one keeps a PATH, not a source id: it is not a lookup key but the
/// thing handed to `loadfile` after the restart. The id answers "which video is
/// this"; the path answers "how do I open it", and here only the second is
/// wanted.
export function saveResumeSnapshot() {
  // A private file must not survive the restart: the snapshot sits in
  // localStorage in plain text and restores itself, unasked.
  if (player.filePath && !isPrivatePath(player.filePath) && !isDemoSource(player.filePath)) {
    localStorage.setItem(
      RESUME_KEY,
      JSON.stringify({ path: player.filePath, pos: player.timePos, paused: player.paused }),
    );
  } else {
    localStorage.removeItem(RESUME_KEY);
  }
}

export function dropResumeSnapshot() {
  localStorage.removeItem(RESUME_KEY);
}

/// The list reloads on every return to the start screen, and posters from the
/// previous pass must not append themselves to it.
const recentReads = latest();

/// Where to decode this entry's poster from, or null for "there is none".
///
/// A torrent episode stores a loopback URL, so the plain path check skipped it
/// and its card showed the link mark for ever. The file is on disk under the
/// info hash and the cached `.torrent` beside it names the file —
/// `torrent_offline_file` answers from those two **without adding the torrent**,
/// joining the DHT or connecting to a peer, which is what kept this off the
/// start screen before. It answers only for a complete file: the holes in an
/// incomplete one read back as zeros, so a poster decoded from one would be a
/// black rectangle presented as a frame of the film.
async function posterSource(item: RecentItem): Promise<string | null> {
  const torrent = parseTorrentUrl(item.path);
  if (torrent) {
    const local = await torrentOfflineFile<{ path: string; complete: boolean } | null>({ infoHash: torrent.infoHash, index: torrent.index },
    ).catch(() => null);
    return local?.path ?? null;
  }
  return isNetworkSource(item.path) || item.missing ? null : item.path;
}

/// Take entries off the list, with their pictures.
function dropRecent(gone: (item: RecentItem) => boolean) {
  const dropped = history.recent.filter(gone);
  if (!dropped.length) return;
  for (const item of dropped) {
    posterInvalidated(item.id);
    posterDone.delete(item.id);
    if (item.poster) URL.revokeObjectURL(item.poster);
  }
  history.recent = history.recent.filter((item) => !gone(item));
}

/**
 * Builds the "continue watching" list: everything the history holds, everything
 * pinned and the next file of a queue finished — and, marked `seenOnly`, what
 * only "Recently watched" holds. Newest first. What stands where on the screen is
 * recents.ts's.
 *
 * A file that is not there keeps its place, marked as missing: it can be found
 * again by hand (`relocateRecent`), and an unplugged drive comes back.
 */
export async function loadRecent() {
  const run = recentReads.begin();
  if (!history.prefs.enabled) {
    dropRecent(() => true);
    return;
  }
  const positions = positionsLoad();
  const pins = pinsLoad();
  const upNext = upNextLoad();
  const seen = Object.entries(seenLoad())
    .sort(([, a], [, b]) => b.ts - a.ts)
    .slice(0, seenLimit());
  const seenOf = new Map(seen);
  prunePostersNow();
  const was = new Map(history.recent.map((r) => [r.id, r]));
  const entry = (id: string, v: { pos: number; dur: number; ts: number; title?: string; src?: string }): RecentItem => ({
    id,
    // What to open. Records from before source ids were keyed by the path
    // itself, so the key is the fallback and nothing needs rewriting.
    path: v.src ?? id,
    name: v.title || displayName(v.src ?? id),
    title: v.title ?? null,
    pos: v.pos,
    dur: v.dur,
    ts: v.ts ?? 0,
    poster: null,
    pinned: id in pins,
    missing: was.get(id)?.missing ?? false,
    ...(seenOf.has(id) ? { seen: seenOf.get(id)!.ts, done: seenOf.get(id)!.done === true } : {}),
  });
  const next: RecentItem[] = [
    ...Object.entries(positions).map(([id, v]) => entry(id, v)),
    ...Object.entries(pins)
      .filter(([id]) => !(id in positions))
      .map(([id, v]) => entry(id, { ...v, pos: 0 })),
    // The next file of a queue, from its beginning. Its length is not known until it plays.
    // One finished since it was offered is in "Recently watched" alone, as what it is.
    ...Object.entries(upNext)
      .filter(([id]) => !(id in positions) && !(id in pins) && !seenOf.get(id)?.done)
      .map(([id, v]) => ({ ...entry(id, { ...v, pos: 0, dur: 0 }), next: true })),
    // In "Recently watched" alone: finished, or played once and not in the list above.
    ...seen
      .filter(([id]) => !(id in positions) && !(id in pins) && !(id in upNext && !seenOf.get(id)?.done))
      .map(([id, v]) => ({ ...entry(id, v), seenOnly: true })),
  ]
    // Both the identity and how it is opened: either may lie in an excluded folder.
    .filter((r) => !isPrivatePath(r.path) && !isPrivatePath(r.id))
    .sort((a, b) => b.ts - a.ts);
  // **Verified before it is published**, as far as the screen can show: a card
  // that turns grey a moment after it appeared is a screen that moves. Only
  // local files can be asked about, and only they need it: a URL does not rot
  // the way a renamed file does.
  // "Continue watching" is looked for first: it is what the screen opens on.
  const locals = next.filter((r) => isLocalFile(r.path)).sort((a, b) => Number(!!a.seenOnly) - Number(!!b.seenOnly));
  await markMissing(locals.slice(0, CHECK_FIRST));
  if (run.stale) return;
  // Pictures already decoded stay on screen: the list is rebuilt on every
  // return to the start screen, and nothing about most of it has changed. Read
  // here, not before the wait: one may have arrived during it.
  const shown = new Map(history.recent.map((r) => [r.id, r]));
  for (const r of next) {
    const old = shown.get(r.id);
    if (!old) continue;
    r.poster = old.poster;
    shown.delete(r.id);
    // Another moment of it: the picture stays until the new one is decoded.
    if (Math.abs(posterAt(old) - posterAt(r)) >= 1) posterDone.delete(r.id);
  }
  for (const [id, gone] of shown) {
    posterInvalidated(id);
    posterDone.delete(id);
    if (gone.poster) URL.revokeObjectURL(gone.poster);
  }
  history.recent = next;
  // **The returned promise ends here, with the list published and no picture in
  // it yet.** That is what lets the caller at launch await this before showing
  // the window. The pictures are asked for by what is on screen (`wantPosters`).
  const rest = locals.slice(CHECK_FIRST).map((r) => r.id);
  if (rest.length) {
    void markMissing(history.recent.filter((r) => rest.includes(r.id)));
  }
}

async function markMissing(items: RecentItem[]) {
  if (!items.length) return;
  const ok = await pathsExist({ paths: items.map((r) => r.path) }).catch(() => items.map(() => true));
  items.forEach((item, i) => (item.missing = !ok[i]));
}

/**
 * What a card asks of its picture: its width in device pixels (`posterWidth`), and whether a frame
 * decoded for it may be wider than a storyboard cell (`wide`: the large cards; the others take the
 * storyboard's frame, which needs no decode once the file has one). A saved poster is fitted to the
 * width either way. The width is `posterWidth`'s (home-layout.ts).
 */
export interface PosterAsk {
  id: string;
  width: number;
  wide: boolean;
}

/// What has been decoded or tried, at which width and how; an entry not here, or asked differently,
/// is asked for again (its old picture stays until the new one is there).
const posterDone = new Map<string, { width: number; wide: boolean }>();
const posterReads = latest();
/// What a picture filed from the screen is read at (`posterRenewed`): the last width a card asked.
const posterAsked = new Map<string, { width: number; wide: boolean }>();
/// Moves on each time a poster is filed from the picture on screen
/// (`posterRenewed`): a read begun before then is of an older picture and must
/// not replace the new one when it lands.
const posterRevision = new Map<string, number>();

/// Moves on each time link posters are switched (`toggleLinkPosters`).
let linkSwitches = 0;

/// The card's entry went, or its saved poster did: a read begun before then is of a picture that
/// is no longer to be shown (`posterAllowed`).
/// Saved posters being deleted (`dropPoster`), and whether a Clear History is under way
/// (`clearHistory`): while either lasts the cards are still on screen and their files may still be
/// on disk, so no read is started for them and none is shown (`posterAllowed`).
const posterDeleting = new Set<string>();
let clearing = false;
/// How many folders were excluded, and how many purges are under way (`addExcludedFolder`). A
/// torrent's saved poster is filed and purged under the file it was downloaded to, which its card
/// does not carry, so an exclusion drops every read begun before it and shows none while it runs;
/// the cards ask again when the list is read after it.
let exclusions = 0;
let excluding = 0;

function posterInvalidated(id: string) {
  posterRevision.set(id, (posterRevision.get(id) ?? 0) + 1);
}

/** What a poster read is checked against when it lands, taken when it begins (`posterAllowed`). */
interface PosterToken {
  revision: number;
  switches: number;
  clears: number;
  exclusions: number;
}

function posterToken(id: string): PosterToken {
  return { revision: posterRevision.get(id) ?? 0, switches: linkSwitches, clears, exclusions };
}

/**
 * Whether a picture read for `item` may go on its card now. The reads are tasks and a worker can
 * hold a picture while what it was read for goes, so every way a poster stops being showable is
 * asked here, at publication, by both `wantPosters` and `posterRenewed`:
 *
 * - **the entry** — forgotten, cleared from the list, a pin let go, finished, a torrent forgotten,
 *   left the list on a refresh, or its poster deleted or filed anew: its revision moved
 *   (`posterInvalidated`, `posterRenewed`);
 * - **the history cleared** (`clearHistory`): `clears` moved, at the start of the clear, and
 *   nothing at all is shown while it runs (`clearing`): a read begun during it has the new count;
 * - **a saved poster being deleted** (`dropPoster`, its card still listed): `posterDeleting`;
 * - **its source private** — a folder excluded, the history switched off: the list's own test
 *   (`isPrivatePath`, as `loadRecent` asks it), true from the moment either is recorded; and, as
 *   a torrent card's source is the file it was downloaded to, which the card does not carry, any
 *   exclusion drops every read begun before it and shows nothing while its purge runs
 *   (`exclusions`, `excluding`);
 * - **link posters** — off now, or switched since the read began (`linkSwitches`): a frame filed as
 *   the switch went off is on disk until its capture deletes it again (frame-poster.ts), and a
 *   read can find it in between and hold it past a switch back on.
 */
function posterAllowed(item: RecentItem, token: PosterToken): boolean {
  if (clearing || excluding || posterDeleting.has(item.id)) return false;
  if ((posterRevision.get(item.id) ?? 0) !== token.revision || token.clears !== clears) return false;
  if (token.exclusions !== exclusions) return false;
  if (isPrivatePath(item.path) || isPrivatePath(item.id)) return false;
  const link = isNetworkSource(item.path) && !parseTorrentUrl(item.path);
  return !link || (linkPostersOn() && token.switches === linkSwitches);
}

function posterCovers(done: { width: number; wide: boolean } | undefined, ask: { width: number; wide: boolean }): boolean {
  return !!done && done.width === ask.width && (done.wide || !ask.wide);
}

/**
 * The pictures of what is on screen, one at a time rather than in a batch: each
 * one decodes a frame in the worst case, and starting a dozen decoders for the
 * start screen is exactly the greed already cured in the storyboard. A call
 * replaces the one before it.
 *
 * **A missing poster does not remove the entry.** It fails for every network
 * source — a YouTube link, a torrent episode — and dropping those on that basis
 * meant they could never stay in the list at all.
 *
 * Each card says the width it is drawn at (`PosterAsk`): the cards of a tall window's panel are
 * larger than a small frame, and none is given a picture larger than it shows.
 */
export async function wantPosters(asks: readonly PosterAsk[]) {
  const run = posterReads.begin();
  for (const ask of asks) {
    posterAsked.set(ask.id, { width: ask.width, wide: ask.wide });
    if (!(await readPoster(ask))) continue;
    if (run.stale) return;
  }
}

/// One card's picture (`wantPosters`, `retryPoster`); false when nothing was read.
async function readPoster(ask: PosterAsk): Promise<boolean> {
  const { id } = ask;
  if (posterCovers(posterDone.get(id), ask)) return false;
  const item = history.recent.find((r) => r.id === id);
  // Nothing that could not be shown is read (`posterAllowed`, asked again when it lands).
  if (!item || item.missing || !posterAllowed(item, posterToken(id))) return false;
  const mark = { width: ask.width, wide: ask.wide };
  posterDone.set(id, mark);
  const token = posterToken(id);
  // Asked again before each decode starts: one started after a clear or a deletion would file a
  // poster for an entry that is gone (the host refuses only the writes begun before it).
  const stillAllowed = () => {
    const now = history.recent.find((r) => r.id === id);
    return !!now && posterAllowed(now, token);
  };
  const buf = await posterOf({ ...item }, ask, stillAllowed);
  // Asked again at another width meanwhile (a later call; the reads are tasks and land in any
  // order): that read's picture is the one to keep, whichever finishes last.
  const superseded = posterDone.get(id) !== mark;
  const live = history.recent.find((r) => r.id === id);
  const allowed = !!live && posterAllowed(live, token);
  if (buf && buf.byteLength > 8 && live && !superseded && allowed) {
    if (live.poster) URL.revokeObjectURL(live.poster);
    live.poster = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
  }
  // Decoded for an entry that has left the list, or dropped (`posterAllowed`): whatever is asked
  // under its id next starts over. A card still listed is asked again now: the list may have
  // been read, and the screen asked, while this read still held its place.
  if (!allowed && !superseded) {
    posterDone.delete(id);
    if (live) retryPoster(id);
  }
  return true;
}

/// Cards whose read was dropped while a clear, a purge or a deletion was under way: asked again
/// when it ends (`retryPosters`).
const posterRetries = new Set<string>();

/**
 * Ask again for the picture of a card whose read was dropped (`posterAllowed`), at the width it
 * last asked, if it may have one now. While a clear, an exclusion's purge or its poster's deletion
 * runs, it waits for that to end instead: a read started then would be dropped again.
 */
function retryPoster(id: string) {
  const ask = posterAsked.get(id);
  if (!ask) return;
  if (clearing || excluding || posterDeleting.has(id)) {
    posterRetries.add(id);
    return;
  }
  void readPoster({ id, ...ask });
}

function retryPosters() {
  const ids = [...posterRetries];
  posterRetries.clear();
  for (const id of ids) retryPoster(id);
}

/// A new poster was filed for `id` from the picture on screen (frame-poster.ts):
/// a card already showing gets it now, and the next `wantPosters` reads it
/// rather than keeping what it decoded before. The close that took it raised
/// the start screen first, so its card may well have been drawn already.
export async function posterRenewed(id: string) {
  posterInvalidated(id);
  posterDone.delete(id);
  // At the width its card last asked; a card not drawn yet asks again when it is.
  const ask = posterAsked.get(id);
  if (!ask) return;
  // Asked as a card's read is before it starts (`readPoster`): while a clear, a purge or a deletion
  // runs, it waits for that to end (`retryPoster`) rather than carry a picture across it.
  const card = history.recent.find((r) => r.id === id);
  if (!card) return;
  if (!posterAllowed(card, posterToken(id))) {
    retryPoster(id);
    return;
  }
  const token = posterToken(id);
  const buf = await posterSaved({ id, width: ask.width }).catch(() => null);
  // Asked for by a card since (`wantPosters`, which reads this same file at that card's width):
  // the later read stands. Filed again, or gone, meanwhile: `posterAllowed`.
  if (posterDone.has(id)) return;
  const live = history.recent.find((r) => r.id === id);
  if (!buf || buf.byteLength <= 8 || !live) return;
  if (!posterAllowed(live, token)) {
    retryPoster(id);
    return;
  }
  if (live.poster) URL.revokeObjectURL(live.poster);
  live.poster = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
  // A saved poster is as good as a wide decode: it was filed at the widest size.
  posterDone.set(id, { width: ask.width, wide: true });
}

/// Where a card's frame is decoded from when no picture was saved: where it was left — but not the
/// closing credits of a finished one, nor the black first frame of a next file nobody has played.
function posterAt(item: RecentItem): number {
  if (item.next) return item.dur > 0 ? Math.min(POSTER_UNSEEN, item.dur / 4) : POSTER_UNSEEN;
  if (item.done && item.dur > 0) return item.dur * 0.3;
  return item.pos;
}

/// As the end screen's card of a file not seen yet (playlist.svelte.ts): past a black frame or a logo.
const POSTER_UNSEEN = 60;

async function posterOf(
  item: RecentItem,
  ask: { width: number; wide: boolean },
  allowed: () => boolean,
): Promise<ArrayBuffer | null> {
  // A poster captured while the file played beats anything decodable now: it
  // exists for entries whose file is incomplete, gone or unreadable, and it
  // was chosen for looking like a picture rather than for sitting at a
  // particular second.
  const saved = await posterSaved({ id: item.id, width: ask.width }).catch(() => null);
  if (saved) return saved;
  const source = await posterSource(item);
  // Asked again here: the folder may have been excluded since the list was read.
  if (!source || isPrivatePath(source) || !allowed()) return null;
  // With the entry's id the host files what it decodes as this entry's saved poster, read above at
  // the next launch, and remembers a file that gives none (an incomplete download) until it changes.
  const pos = posterAt(item);
  const small = () =>
    allowed() ? posterFrame({ path: source, pos, id: item.id }).catch(() => null) : Promise.resolve(null);
  if (!ask.wide) return small();
  return posterFrameWide({ path: source, pos, width: ask.width, id: item.id }).catch(small);
}

/**
 * Remove one video from the history, along with its thumbnails on disk.
 *
 * **The argument is how to open it; what gets deleted is what it *is*.** This
 * used to delete `map[path]` from two stores by hand, and every store here is
 * keyed by `sourceId` — which equals the path for a local file and for nothing
 * else. So a local card went and the other two kinds came back at the next
 * `loadRecent`: a torrent episode always (its path is a loopback URL, its key is
 * `torrent:<hash>/<index>`) and a link whenever `sourceId` had canonicalised it,
 * which a share URL with `?si=` always has. It looked like a delete that worked
 * because the card also leaves `history.recent` below, so nothing re-read
 * localStorage until the next visit to the start screen — or, as it was
 * reported, until the next launch.
 *
 * Going through `purgeStores` rather than fixing the two `delete`s is what makes
 * that hold for a store added later, and it closes a leak the hand-written pair
 * had: the remembered titles were not touched, and that store is keyed by
 * identity, so for a local file it is a list of everything ever watched. The
 * other stores answer this predicate correctly by themselves — a torrent is
 * filed under `torrent:<hash>/`, so forgetting one episode cannot forget the
 * season, the folder track memory is keyed by the folder, and the downloaded
 * subtitles by their own paths.
 */
/// `reload`: read the list again after (a read under way would publish the card again). Off for
/// `forgetRecents`, which reads it once its way back is registered, so that the read's poster prune
/// keeps the pictures an undo brings back.
export function forgetRecent(path: string, reload = true) {
  const id = sourceId(path);
  // The pending position goes too, or the next `flushPosition` writes the entry
  // straight back — which is what forgetting the file that was just sent to the
  // trash would otherwise come to.
  if (lastKnownPos && sourceId(lastKnownPos.path) === id) lastKnownPos = null;
  const restore = purgeStores((other) => other === id);
  // Thumbnails are addressed in Rust by a hash of the file path, so this half
  // is the one thing that legitimately still speaks in paths.
  void forgetThumbs({ path }).catch(() => {});
  // A torrent episode is played from a loopback URL, but its storyboard and its
  // opening's fingerprint were made from the file on disk, under that path.
  const torrent = parseTorrentUrl(path);
  if (torrent) {
    void torrentOfflineFile<{ path: string } | null>({ infoHash: torrent.infoHash, index: torrent.index })
      .then((local) => (local?.path ? forgetThumbs({ path: local.path }) : undefined))
      .catch(() => {});
  }
  dropRecent((r) => r.id === id);
  // A read of the list begun before this must not publish the card again: a new one replaces it.
  if (reload) void loadRecent();
  else recentReads.begin();
  // So that a later import from version 1 does not bring it back; taken back with the removal.
  noteForgotten(id);
  forgetInPending((other) => other === id);
  return () => {
    restore();
    unnoteForgotten(id);
  };
}

/// How long a removal can be taken back.
const UNDO_MS = 8000;

/// What the last removal took out of the stores, and whose it was.
let removed: { restore: () => void; paths: string[] } | null = null;
let removedTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Remove cards from the history, and keep the way back for a few seconds.
 *
 * **The removal is done at once**, not when the offer runs out: a player closed
 * in between must have forgotten what it was told to forget. What is kept is in
 * memory, and only to be put back.
 */
export function forgetRecents(items: readonly RecentItem[], name: string) {
  const undo = items.map((item) => forgetRecent(item.path, false));
  forgetUndo();
  removed = { restore: () => undo.forEach((put) => put()), paths: items.map((i) => i.path) };
  history.removedName = name;
  removedTimer = setTimeout(() => forgetUndo(), UNDO_MS);
  void loadRecent();
}

/**
 * Nothing to put back any more. The removal is final from here, so the saved
 * posters of what it took go now — not at the removal, or an undo would bring
 * a card back without its picture (a link's cannot be decoded again).
 */
export function forgetUndo(restoring = false) {
  clearTimeout(removedTimer);
  if (removed && !restoring) {
    for (const path of removed.paths) dropPoster(sourceId(path));
  }
  removed = null;
  history.removedName = null;
}

export function undoForget() {
  const was = removed;
  // Excluded in the meantime, or the history switched off: then it stays gone.
  const restoring = !!was && !was.paths.some(isPrivatePath);
  forgetUndo(restoring);
  if (!was || !restoring) return;
  was.restore();
  void loadRecent();
}

/**
 * "Locate": the file is here now. Everything filed under the old path is filed
 * under the new one, and so are its neighbours' records when the folder moved
 * whole. False when the new place is one nothing may be recorded about; then
 * nothing is changed.
 */
export async function relocateRecent(item: RecentItem, to: string): Promise<boolean> {
  if (!isLocalFile(to) || isPrivatePath(to)) return false;
  const moves: [string, string][] = [[item.id, to]];
  const others = neighbours(
    history.recent.filter((r) => r.missing).map((r) => r.id),
    item.id,
    to,
  ).filter(([, next]) => !isPrivatePath(next));
  if (others.length) {
    const there = await pathsExist({ paths: others.map(([, next]) => next) }).catch(() => others.map(() => false));
    moves.push(...others.filter((_, i) => there[i]));
  }
  for (const [from, next] of moves) {
    for (const key of [POSITIONS_KEY, PINS_KEY, SEEN_KEY, UP_NEXT_KEY, TRACKS_KEY, TITLES_KEY]) moveEntry(key, from, next);
  }
  await loadRecent();
  return true;
}

function moveEntry(key: string, from: string, to: string) {
  const map = jsonAt(key, '{}') as Record<string, unknown>;
  if (!(from in map) || from === to) return;
  const entry = map[from];
  // A record the new path already has is the later one.
  if (!(to in map)) {
    map[to] = entry && typeof entry === 'object' && 'src' in entry ? { ...entry, src: to } : entry;
  }
  delete map[from];
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // not critical
  }
}

/**
 * Forget everything, on request.
 *
 * Driven by the same list as the two selective purges, and that is a fix rather
 * than tidying: this used to name three keys by hand and cleared three of the
 * six. What survived was the remembered titles — keyed by source id, which for a
 * local file *is* the path, so that store on its own is a list of everything
 * ever watched — along with the per-folder track memory and the paths of every
 * subtitle the player had downloaded.
 */
/**
 * Only the "Continue watching" list: the positions, the pins and the next files offered that it is
 * made of, nothing else — "Recently watched" is not that list and stays. Track choices, delays, picture settings and the previews stay, which is
 * the difference from `clearHistory` — a viewer tidying the start screen has
 * not asked to lose the subtitle track picked for every episode of a show.
 */
export function clearRecent() {
  // The position being played goes too, or the next flush writes it back.
  lastKnownPos = null;
  // A read of the list begun before this must not publish what is erased.
  recentReads.begin();
  forgetUndo();
  for (const key of [POSITIONS_KEY, PINS_KEY, UP_NEXT_KEY]) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.warn(`clearing ${key} failed:`, e);
    }
  }
  // The saved posters were pictures of those entries: each is forgotten as a removed entry's is,
  // which also refuses a poster still being decoded for its card (`dropPoster`). The file playing
  // keeps its own (`prunePostersNow`).
  // Those "Recently watched" holds stay with it.
  const playing = player.filePath ? sourceId(player.filePath) : null;
  // Read from the store, not the cards: a file may have been recorded since the list was read.
  const seen = seenLoad();
  const gone = history.recent.map((item) => item.id).filter((id) => id !== playing && !(id in seen));
  dropRecent(() => true);
  for (const id of gone) dropPoster(id);
  prunePostersNow();
  void loadRecent();
  showOsd(t('osd.recent_cleared'));
}

/** How many times the history was cleared: a poster save started before a clear is not kept after it. */
let clears = 0;
export function historyClears(): number {
  return clears;
}

export async function clearHistory() {
  clearing = true;
  clears++;
  try {
    await clearEverything();
  } finally {
    clearing = false;
    retryPosters();
  }
  showOsd(t('osd.history_cleared'));
}

async function clearEverything() {
  // A read of the list begun before this, waiting on its file checks, must not publish what is erased.
  recentReads.begin();
  forgetUndo();
  lastKnownPos = null;
  forgetLinks();
  for (const store of IDENTIFIED_STORES) {
    try {
      localStorage.removeItem(store.key);
    } catch (e) {
      console.warn(`clearing ${store.key} failed:`, e);
    }
  }
  // Nothing version 1 holds from before this moment comes back with a later import.
  noteCleared();
  forgetInPending();
  await clearThumbCache().catch(() => {});
  dropRecent(() => true);
}

// ---- The stores, as a list rather than as three lists ---------------------

/**
 * Every localStorage store that holds something about a *particular video*, and
 * where inside it that video's identity sits.
 *
 * Four separate operations have to walk this set — excluding a folder,
 * forgetting a torrent, forgetting one card, and clearing the history outright —
 * and each of them used to enumerate the stores by hand. Hand-written lists of
 * the same thing are one list too many even before they disagree, and they did
 * twice: **`clear history` cleared three of the six**, leaving the remembered
 * titles (which for a local file are keyed by the path, so that store *is* a
 * list of everything watched), the per-folder track memory and the
 * downloaded-subtitle paths sitting in localStorage after the viewer had asked
 * for all of it to go — and `forgetRecent` named two stores, deleted from both
 * by the wrong kind of string, and left the titles behind as well.
 *
 * **Every identity here is `sourceId`-shaped, never a path that happens to
 * work.** Positions carry `src` beside the key because the two answer different
 * questions — the id is "which video", `src` is "how do I open it" — and they
 * coincide only for a local file; a purge must ask the first question, or it
 * asks the transport where the film went.
 *
 * `frameplayer.links` is deliberately absent: a URL has no folder and no
 * position, so nothing in it can belong to one. It is cleared by name in
 * `clearHistory` alongside these. `frameplayer.history` is the preferences
 * themselves, which are not about a video at all.
 */
interface IdentifiedStore {
  key: string;
  /**
   * Drop every entry whose identity matches. Never throws for one bad store.
   * Returns what puts them back where nothing has been written since, or null
   * when there was nothing to drop.
   */
  purge(matches: (id: string) => boolean): (() => void) | null;
}

function jsonAt(key: string, fallback: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? fallback);
  } catch {
    return JSON.parse(fallback);
  }
}

/// A `Record<identity, entry>`. `identityOf` exists for the one store whose key
/// is not the whole answer.
function mapStore(
  key: string,
  identityOf: (id: string, entry: unknown) => string = (id) => id,
): IdentifiedStore {
  return {
    key,
    purge(matches) {
      const map = jsonAt(key, '{}') as Record<string, unknown>;
      const taken: Record<string, unknown> = {};
      for (const [id, entry] of Object.entries(map)) {
        if (!matches(identityOf(id, entry))) continue;
        taken[id] = entry;
        delete map[id];
      }
      if (!Object.keys(taken).length) return null;
      localStorage.setItem(key, JSON.stringify(map));
      return () => {
        const now = jsonAt(key, '{}') as Record<string, unknown>;
        localStorage.setItem(key, JSON.stringify({ ...taken, ...now }));
      };
    },
  };
}

/// The downloaded subtitles' map, with a bare list of paths (version 1's shape) written back as the
/// map first: read as a map, a list is keyed by its indices, and no folder holds "0".
function downloadedSubsStore(): IdentifiedStore {
  const map = mapStore(DOWNLOADED_SUBS_KEY);
  return {
    key: DOWNLOADED_SUBS_KEY,
    purge(matches) {
      try {
        if (Array.isArray(jsonAt(DOWNLOADED_SUBS_KEY, '{}'))) {
          localStorage.setItem(DOWNLOADED_SUBS_KEY, JSON.stringify(downloadedSubs()));
        }
      } catch {
        // localStorage unavailable: nothing stored to purge either
      }
      return map.purge(matches);
    },
  };
}

/// One object about one video, which is dropped whole or not at all.
function singleStore(key: string, field: string): IdentifiedStore {
  return {
    key,
    purge(matches) {
      const raw = localStorage.getItem(key);
      if (raw === null) return null;
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        // Unreadable: it cannot be shown to be safe, so it goes.
        localStorage.removeItem(key);
        return null;
      }
      const id = (value as Record<string, unknown> | null)?.[field];
      if (typeof id !== 'string' || !matches(id)) return null;
      localStorage.removeItem(key);
      return () => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
      };
    },
  };
}

const IDENTIFIED_STORES: IdentifiedStore[] = [
  // **The key, not the `src` beside it.** Reading the identity out of `src` was
  // wrong in the one case where the two differ at all: for a local file the key
  // *is* the path, so a folder purge is unaffected either way, while a torrent's
  // `src` is the loopback URL its session happened to serve it from — so
  // `purgeTorrentHistory`, which asks a `torrent:<hash>/` question, matched
  // nothing and left a position behind for every episode of a deleted torrent.
  // It passed its test because the fixture seeded entries with no `src` at all,
  // which `persistPosition` never writes.
  mapStore(POSITIONS_KEY),
  mapStore(PINS_KEY),
  // Everything watched lately, finished files included, and the next file of a queue.
  mapStore(SEEN_KEY),
  mapStore(UP_NEXT_KEY),
  // Keyed by the bare info hash, so its identity is spelled the way a torrent's
  // is everywhere else. **It was missing entirely** — "forget everything" left
  // behind a magnet per torrent ever opened, which names what was watched as
  // plainly as a position does, and now also which episodes were finished. The
  // torrent purge reaches it through `forgetRememberedTorrent` as well; a
  // second, harmless, route.
  mapStore(TORRENTS_KEY, (id) => `torrent:${id}/`),
  mapStore(TRACKS_KEY),
  // Keyed by the folder rather than the file, which both predicates handle for
  // free: a folder is under itself, and a torrent's folder key *is* the
  // `torrent:<hash>/` prefix the torrent purge asks about.
  mapStore(FOLDER_TRACKS_KEY),
  mapStore(TITLES_KEY),
  downloadedSubsStore(),
  // The snapshot restores itself after an update, unasked — a video the viewer
  // has excluded must not be what comes back.
  singleStore(RESUME_KEY, 'path'),
];

/**
 * Drop everything the stores hold about videos whose identity `matches`.
 *
 * The predicate is the only thing that differs between excluding a folder and
 * forgetting a torrent, which is the whole point: a store added to the list
 * above is covered by both without either being edited, and a predicate that
 * has nothing to say about a store simply matches none of its entries.
 */
function purgeStores(matches: (id: string) => boolean): () => void {
  const undo: (() => void)[] = [];
  for (const store of IDENTIFIED_STORES) {
    try {
      const put = store.purge(matches);
      if (put) undo.push(put);
    } catch (e) {
      // One unreadable store must not stop the others: a purge that silently
      // did half its work is the failure this is guarding against.
      console.warn(`purging ${store.key} failed:`, e);
    }
  }
  return () => undo.forEach((put) => put());
}

/**
 * Delete everything already recorded about the videos inside a folder.
 *
 * Excluding a folder used to mean only "stop recording, and hide what is
 * there": the entries stayed in localStorage and the frames stayed in the
 * thumbnail cache, so removing the folder from the list brought them all back.
 * That is the wrong half of a privacy control — the start screen was clean
 * while the disk was not.
 *
 * The thumbnails are Rust's to delete, because their cache is addressed by a
 * hash of the path.
 */
async function purgeFolder(dir: string) {
  forgetUndo();
  purgeStores((id) => pathUnder(id, dir));
  forgetInPending((id) => pathUnder(id, dir));
  await forgetThumbsUnder({ folder: dir }).catch((e) => {
    console.warn('purging cached thumbnails failed:', e);
  });
}

/**
 * Forget everything recorded about one torrent.
 *
 * The torrent's own data is deleted by `forgetTorrent` in torrent/disk.ts;
 * this is the history half, kept here because it is the only module that knows
 * which stores exist and how they are keyed. Every one of them files a torrent
 * under `torrent:<hash>/<index>` (see `sourceId`), so a prefix match over the
 * identity is the whole rule — where excluding a folder asks the same stores a
 * path-shaped question, this asks an id-shaped one and the stores do not care
 * which.
 *
 * The folder track scope answers it too, and used to be listed here as one of
 * the stores that could not: a torrent's folder key is `torrent:<hash>/`, i.e.
 * this prefix exactly (`torrentFolderKey` is what both sides call), so
 * forgetting a season takes the dub chosen for it. The genuinely path-keyed
 * ones — the downloaded subtitles, the resume snapshot — still match nothing,
 * which is the right answer: a torrent's snapshot holds a loopback URL.
 */
export function purgeTorrentHistory(infoHash: string) {
  const prefix = torrentFolderKey(infoHash);
  const mine = (id: string) => id.toLowerCase().startsWith(prefix);
  purgeStores(mine);
  dropRecent((item) => mine(item.id));
  // A read begun before this would publish the torrent's cards again: a new one replaces it.
  void loadRecent();
}

/** Drop a magnet from the recent-links list — part of forgetting a torrent. */
export function forgetLink(url: string) {
  try {
    localStorage.setItem(LINKS_KEY, JSON.stringify(recentLinks().filter((u) => u !== url)));
  } catch {
    // not critical
  }
  // And from an import that waits for the next start, which would bring it back.
  forgetInPending((other) => other === url, 'links');
}

export async function addExcludedFolder() {
  const dir = await open({ directory: true, multiple: false }).catch(() => null);
  if (typeof dir !== 'string') return;
  if (!history.prefs.excluded.includes(dir)) {
    history.prefs.excluded = [...history.prefs.excluded, dir];
    exclusions++;
    saveHistoryPrefs();
    // Order matters: the folder is in the list before anything is deleted, so a
    // write racing this purge (the position timer fires every ~5 s) is already
    // refused by `isPrivatePath` rather than landing behind it.
    excluding++;
    try {
      await purgeFolder(dir);
    } finally {
      excluding--;
      retryPosters();
    }
    void loadRecent();
  }
}

export function removeExcludedFolder(dir: string) {
  history.prefs.excluded = history.prefs.excluded.filter((d) => d !== dir);
  saveHistoryPrefs();
  void loadRecent();
}

export function linkPostersOn(): boolean {
  return history.prefs.linkPosters !== false;
}

/// Off stops new frames being taken and **deletes** the ones kept, so the cards
/// go back to the link mark. Hiding them on read would leave each file on disk
/// with a frame of the film and its address in it — the wrong half of a switch.
/// A torrent's saved poster is its own feature and stays.
export async function toggleLinkPosters() {
  history.prefs.linkPosters = !linkPostersOn();
  linkSwitches++;
  saveHistoryPrefs();
  if (!linkPostersOn()) {
    await purgeLinkPosters().catch(() => {});
    // The pictures already on screen were decoded from those files, and a read still under way
    // for a link's card may have read one before it went: moving its revision on keeps that
    // read (and a renewal) from installing it when it lands (`wantPosters`, `posterRenewed`).
    for (const item of history.recent) {
      if (isNetworkSource(item.path) && !parseTorrentUrl(item.path)) {
        posterInvalidated(item.id);
        posterDone.delete(item.id);
        if (item.poster) URL.revokeObjectURL(item.poster);
        item.poster = null;
      }
    }
  }
  void loadRecent();
}

export function toggleHistory() {
  history.prefs.enabled = !history.prefs.enabled;
  forgetUndo();
  saveHistoryPrefs();
  void loadRecent();
}
