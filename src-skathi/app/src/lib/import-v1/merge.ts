/**
 * Version 1's stored values into version 2's, pure: which keys are taken, and how each meets what is
 * already here (`docs/v2-beta-release.md`, "Merging two sources").
 *
 * - **An allowlist.** Only the keys in `RULES` are read, each by a rule that says what of it is
 *   taken. A key version 1 has and this table does not is dropped and named (never its value): a
 *   store of watched paths this file has not learned must not slip in past the privacy filter.
 * - **This player's privacy settings win.** With the history off here (or off in version 1) nothing
 *   about a particular video comes over; a folder excluded here or there filters every store that is
 *   keyed by what was watched, and stays excluded.
 * - **Newest wins, entry by entry**, where entries carry a time; one without a time is taken only
 *   where there is none here.
 * - **A deletion is not undone.** What was forgotten here (`forgotten.ts`) does not come back from a
 *   later import, unless version 1's entry is newer than the forgetting.
 * - **A setting is taken only where this player still has its default.**
 *
 * A leaf: it runs before the page's modules read their stores (`pending.ts`), so it imports nothing
 * that reads one.
 */
import { pathUnder } from '../format';
import { FORGOTTEN_KEY, forgottenAt, parseForgotten } from './forgotten';

export const PREFIX = 'frameplayer.';

/** What the screen offers as one checkbox each. Files (the fonts) are the host's and not here. */
export const GROUPS = ['history', 'tracks', 'keys', 'settings'] as const;
export type Group = (typeof GROUPS)[number];

/** Stored values by their full key (`frameplayer.volume`). */
export type Stored = Record<string, string>;

type Json = Record<string, unknown>;

type Rule = { group: Group } & (
  | {
      /** A plain string. `fallback` is what an absent key means here; `ok` what a value may be. */
      kind: 'scalar';
      fallback: string | null;
      ok: (value: string) => boolean;
      /**
       * Another key this one is half of: it comes only while that one is still the default here, so
       * an address from version 1 is never paired with a key the viewer entered in this player.
       */
      pair?: string;
      /** A credential for what `pair` names: it comes only together with version 1's value of that. */
      secret?: boolean;
    }
  | {
      /** A JSON object of settings, taken field by field: `fields` maps a name to this player's default. */
      kind: 'fields';
      fields: Json;
      /** The version a record of this key carries (`v`), for one that is made by the import. */
      version?: number;
      /** Version 1's object as this player keeps it. */
      shape?: (theirs: Json, ours: Json) => Json;
    }
  | {
      /** A map of entries that carry a time (`ts`), keyed by what was watched: the newer entry wins. */
      kind: 'stamped';
      limit?: number;
      /** Whether an entry is one this player's loader can read; without it any object is. */
      valid?: (entry: Json) => boolean;
    }
  | {
      /** A map of entries without a time: one comes over only where there is none here. */
      kind: 'map';
      /** Keyed by what was watched: the history's switch, the excluded folders and the forgotten apply. */
      watched: boolean;
      shape?: (theirs: unknown) => Json;
    }
  | {
      /** A list of strings: this player's first, then version 1's that are not in it. */
      kind: 'list';
      limit: number;
      watched: boolean;
    }
  | {
      /** A JSON value taken whole where there is none here. */
      kind: 'whole';
    }
);

const oneOf =
  (...values: string[]) =>
  (value: string) =>
    values.includes(value);
const short = (value: string) => value.length <= 2048;
const number = (value: string) => value.trim() !== '' && Number.isFinite(Number(value));

/** Version 1 kept the downloaded subtitles as a list of paths; here each has its file's hash, or null. */
function subsMap(theirs: unknown): Json {
  if (Array.isArray(theirs)) return Object.fromEntries(theirs.filter((p) => typeof p === 'string').map((p) => [p, null]));
  return theirs && typeof theirs === 'object' ? (theirs as Json) : {};
}

/** Version 1's single `videoClick` as the two this player keeps (`video-click.ts`, `migrateVideoClick`). */
function windowShape(theirs: Json, ours: Json): Json {
  const out = { ...theirs };
  // The window's fit is one choice of three kept as two flags: one the viewer made here (the
  // video's size, or free) is not half replaced by version 1's.
  // A record here from before today's default is read the same way: its fit is not a choice, and
  // it becomes one of today's version when something is taken into it.
  const v = typeof ours.v === 'number' ? ours.v : 0;
  if (Object.keys(ours).length && v < 3) delete ours.fitToVideo;
  if (v < 2) delete ours.remember;
  if (ours.videoSize === true) delete out.fitToVideo;
  if (ours.fitToVideo === false) delete out.videoSize;
  // Version 1 itself reads this one only from a record written while its default was today's
  // (`PREFS_VERSION` 3): an older `false` is the old default, not a choice.
  if (typeof out.v !== 'number' || out.v < 3) delete out.fitToVideo;
  if (out.clickOne === undefined && out.clickTwo === undefined) {
    if (out.videoClick === 'pause') Object.assign(out, { clickOne: 'pause', clickTwo: 'none' });
    else if (out.videoClick === 'fullscreen') Object.assign(out, { clickOne: 'none', clickTwo: 'none' });
  }
  return out;
}

/**
 * Every key that comes over. Not here on purpose: `resume` (version 1's own one-shot for its
 * restart), `torrents` (a torrent comes with its data, which is moved separately), `thumbs` (its
 * default changed sides), `handler` (a portable copy's registration, whose default is the opposite
 * here), `tv-devices` (a diagnostic trace), `announce` (version 1's own news).
 */
/** A position as the start screen reads it: its numbers are numbers and its title and source are text, where it has them. */
function isPosition(entry: Json): boolean {
  const text = (value: unknown) => value === undefined || value === null || typeof value === 'string';
  const number = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isFinite(value));
  return number(entry.pos) && number(entry.dur) && text(entry.src) && text(entry.title);
}

export const RULES: Record<string, Rule> = {
  // The history, and what is kept per video.
  // 300 is what both players keep at a write: an entry beyond it would be gone at the next one.
  positions: { group: 'history', kind: 'stamped', limit: 300, valid: isPosition },
  titles: { group: 'history', kind: 'map', watched: true },
  links: { group: 'history', kind: 'list', limit: 8, watched: true },
  subs: { group: 'history', kind: 'map', watched: true, shape: subsMap },
  tracks: { group: 'tracks', kind: 'stamped', limit: 300 },
  'tracks.folder': { group: 'tracks', kind: 'stamped', limit: 200 },
  picture: { group: 'tracks', kind: 'whole' },
  audioOffsets: { group: 'tracks', kind: 'map', watched: false },
  // Hotkeys: the changed ones only, by action; this player's loader drops an action it has not got.
  keys: { group: 'keys', kind: 'map', watched: false },
  // Settings.
  history: { group: 'settings', kind: 'fields', fields: { enabled: true, linkPosters: true } },
  volume: { group: 'settings', kind: 'scalar', fallback: '100', ok: number },
  loop: { group: 'settings', kind: 'scalar', fallback: 'off', ok: oneOf('off', 'all', 'one', 'inf') },
  amplify: { group: 'settings', kind: 'scalar', fallback: 'on', ok: oneOf('on', 'off') },
  normalise: { group: 'settings', kind: 'scalar', fallback: 'off', ok: oneOf('on', 'off') },
  sdrcolor: { group: 'settings', kind: 'scalar', fallback: 'mpv', ok: oneOf('mpv', 'system') },
  frameStep: { group: 'settings', kind: 'fields', fields: { reverse: true } },
  seek: {
    group: 'settings',
    kind: 'fields',
    fields: { short: 5, long: 10, wheel: 'volume', wheelStep: 5, speedMod: 'alt', wheelPrefs: undefined },
  },
  playlist: { group: 'settings', kind: 'fields', fields: { queueFolder: true, autoAdvance: true } },
  subLift: { group: 'settings', kind: 'scalar', fallback: '1', ok: oneOf('1', '0') },
  sub2Place: { group: 'settings', kind: 'whole' },
  locale: { group: 'settings', kind: 'scalar', fallback: null, ok: oneOf('ru', 'en', 'zh') },
  // Not the geometry (another window, in another player's pixels), not `remember`, `alwaysOnTop` or
  // the fullscreen mask: how the window behaves around a film, which is the viewer's habit.
  window: {
    group: 'settings',
    kind: 'fields',
    shape: windowShape,
    version: 3,
    fields: {
      fitToVideo: true,
      videoSize: false,
      snapMini: true,
      autoHide: 'always',
      hideDelay: 1200,
      cursorHide: 'controls',
      pinch: 'resize',
      clickOne: 'pause',
      clickTwo: 'fullscreen',
      pauseShowsBar: true,
    },
  },
  timeRemaining: { group: 'settings', kind: 'scalar', fallback: '0', ok: oneOf('1', '0') },
  seekbarThickness: { group: 'settings', kind: 'scalar', fallback: 'normal', ok: oneOf('normal', 'thick', 'thicker') },
  torrent: {
    group: 'settings',
    kind: 'fields',
    fields: { seeding: false, portForward: false, vpnAsk: true, proxy: '', encryption: 'on', route: { kind: 'auto' } },
  },
  catalog: { group: 'settings', kind: 'scalar', fallback: null, ok: oneOf('off') },
  indexer: { group: 'settings', kind: 'scalar', fallback: '', ok: short, pair: 'indexerApiKey' },
  indexerApiKey: { group: 'settings', kind: 'scalar', fallback: '', ok: short, pair: 'indexer', secret: true },
  tmdb: { group: 'settings', kind: 'scalar', fallback: 'https://tmdb.frameplayer.app', ok: short },
  tmdbCdn: { group: 'settings', kind: 'scalar', fallback: null, ok: oneOf('blocked') },
  releaseSort: { group: 'settings', kind: 'scalar', fallback: null, ok: oneOf('seeders', 'size') },
  releaseHideDead: { group: 'settings', kind: 'scalar', fallback: null, ok: oneOf('on') },
  releaseFloor: { group: 'settings', kind: 'scalar', fallback: null, ok: oneOf('720', '1080', '2160') },
  castMode: { group: 'settings', kind: 'scalar', fallback: 'auto', ok: oneOf('auto', 'prepare', 'hls') },
  castCacheCap: { group: 'settings', kind: 'scalar', fallback: '20', ok: oneOf('0', '5', '20', '50') },
  'tv-hosts': { group: 'settings', kind: 'list', limit: 8, watched: false },
  'airplay-mode': { group: 'settings', kind: 'scalar', fallback: 'auto', ok: oneOf('auto', 'tracks', 'original') },
  'airplay-refusals': { group: 'settings', kind: 'map', watched: false },
  relay: { group: 'settings', kind: 'scalar', fallback: 'relay.frameplayer.app', ok: short },
  syncName: { group: 'settings', kind: 'scalar', fallback: '', ok: (v) => v.length <= 32 },
};

const HISTORY_KEY = `${PREFIX}history`;
/** This player's per-video stores that nothing is brought into, and that an excluded folder still empties. */
const PURGED_ONLY = ['pins'];

function object(raw: string | null | undefined): Json | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
}

function parsed(raw: string | null | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The keys of version 1's that are not taken, by name: what the import's record says it left. */
export function unknownKeys(theirs: Stored): string[] {
  return Object.keys(theirs)
    .filter((key) => key.startsWith(PREFIX) && !(key.slice(PREFIX.length) in RULES))
    .sort();
}

/** Version 1's entries cut down to the keys that may come over, for the groups asked for. */
export function allowed(theirs: Stored, groups: ReadonlySet<Group>): Stored {
  const out: Stored = {};
  for (const [key, value] of Object.entries(theirs)) {
    if (!key.startsWith(PREFIX) || typeof value !== 'string') continue;
    const name = key.slice(PREFIX.length);
    const rule = RULES[name];
    // The privacy settings travel with any group: an excluded folder stays excluded.
    if (rule && (groups.has(rule.group) || key === HISTORY_KEY)) out[key] = value;
  }
  return out;
}

export interface Merge {
  /** What to write here, by full key. */
  writes: Stored;
  /** How many things each key brought: entries, fields, or 1 for a value. Keys that brought nothing are absent. */
  taken: Record<string, number>;
  /** The folders that became excluded here: what the host cached under them is to go too. */
  excluded: string[];
}

/** How many things a group brought. */
export function takenBy(merge: Merge, group: Group): number {
  return Object.entries(merge.taken).reduce((sum, [name, n]) => sum + (RULES[name]?.group === group ? n : 0), 0);
}

/**
 * Version 1's entries without what the privacy settings of either side keep out, as they stand now:
 * what is kept in this player's storage until the next start (`pending.ts`) must not hold a video
 * under an excluded folder, or anything watched while the history is off. The merge at that start
 * asks again, with the settings as they are then.
 */
export function screened(theirs: Stored, ours: (key: string) => string | null): Stored {
  const theirPrefs = object(theirs[HISTORY_KEY]) ?? {};
  const ourPrefs = object(ours(HISTORY_KEY)) ?? {};
  const roots = [...strings(ourPrefs.excluded), ...strings(theirPrefs.excluded)];
  const historyOn = ourPrefs.enabled !== false && theirPrefs.enabled !== false;
  const forgotten = parseForgotten(ours(FORGOTTEN_KEY));
  const out: Stored = { ...theirs };
  for (const [name, rule] of Object.entries(RULES)) {
    const key = PREFIX + name;
    const raw = theirs[key];
    if (typeof raw !== 'string') continue;
    const perVideo = rule.kind === 'stamped' || (rule.kind === 'map' && rule.watched);
    if (rule.kind === 'list' && rule.watched) {
      if (!historyOn || forgotten.cleared) delete out[key];
      // A link that is a file's address is that file: not one under an excluded folder.
      else out[key] = JSON.stringify(strings(parsed(raw)).filter((item) => !underAny(item, roots)));
    } else if (perVideo) {
      const value = parsed(raw);
      if (!historyOn) delete out[key];
      else {
        // And nothing forgotten here since version 1 wrote it, as the merge will decide again.
        const stays = (id: string, entry?: unknown) => {
          if (roots.some((root) => pathUnder(id, root))) return false;
          const gone = forgottenAt(forgotten, id);
          return gone === 0 || (rule.kind === 'stamped' ? stamp(entry) : timeOf(theirs, id)) > gone;
        };
        // Version 1's list of downloaded subtitles is a list of the videos' own neighbours.
        if (Array.isArray(value)) out[key] = JSON.stringify(value.filter((id) => typeof id === 'string' && stays(id)));
        else if (value && typeof value === 'object') {
          out[key] = JSON.stringify(Object.fromEntries(Object.entries(value as Json).filter(([id, entry]) => stays(id, entry))));
        } else delete out[key];
      }
    }
  }
  return out;
}

/**
 * Version 1's values (`theirs`) against what is here (`ours`, read by full key), for these groups.
 * Nothing is written by this: the answer is what to write.
 */
export function merge(theirs: Stored, ours: (key: string) => string | null, groups: ReadonlySet<Group>): Merge {
  const writes: Stored = {};
  const taken: Record<string, number> = {};
  const put = (name: string, value: unknown, n: number) => {
    if (n <= 0) return;
    writes[PREFIX + name] = typeof value === 'string' ? value : JSON.stringify(value);
    taken[name] = n;
  };

  // The privacy settings first: everything after is filtered by them as they will be.
  const theirPrefs = object(theirs[HISTORY_KEY]) ?? {};
  const ourPrefs = object(ours(HISTORY_KEY)) ?? {};
  const prefs: Json = { ...ourPrefs };
  let prefFields = 0;
  if (groups.has('settings')) prefFields = takeFields(prefs, theirPrefs, (RULES.history as { fields: Json }).fields);
  const excluded = strings(ourPrefs.excluded);
  const added = strings(theirPrefs.excluded).filter((root) => !excluded.includes(root));
  if (added.length) prefs.excluded = [...excluded, ...added];
  // An excluded folder is not counted as a setting brought over: it is a promise kept.
  if (prefFields || added.length) {
    writes[HISTORY_KEY] = JSON.stringify(prefs);
    if (prefFields) taken.history = prefFields;
  }
  const roots = strings(prefs.excluded);
  /**
   * A folder version 1 excluded is excluded here from now on, and what this player had recorded
   * under it goes, as it does when the viewer excludes a folder here. Answers whether anything went.
   */
  const purge = (target: Json): boolean => {
    let gone = false;
    for (const id of Object.keys(target)) {
      if (!added.some((root) => pathUnder(id, root))) continue;
      delete target[id];
      gone = true;
    }
    return gone;
  };
  /** A store that brought nothing is still written when something went from it. */
  const settle = (name: string, value: Json, n: number, gone: boolean) => {
    if (n > 0) put(name, value, n);
    else if (gone) writes[PREFIX + name] = JSON.stringify(value);
  };
  const historyOn = prefs.enabled !== false && theirPrefs.enabled !== false;
  const forgotten = parseForgotten(ours(FORGOTTEN_KEY));
  /**
   * Whether something kept about this video may come over, given when version 1 wrote it (0: it
   * does not say). What was forgotten here stays forgotten unless version 1's is newer.
   */
  const mayCome = (id: string, ts: number) => {
    if (!historyOn || roots.some((root) => pathUnder(id, root))) return false;
    const gone = forgottenAt(forgotten, id);
    return gone === 0 || ts > gone;
  };

  for (const [name, rule] of Object.entries(RULES)) {
    if (name === 'history' || !groups.has(rule.group)) continue;
    const key = PREFIX + name;
    const raw = theirs[key];
    if (typeof raw !== 'string') continue;
    const mine = ours(key);
    switch (rule.kind) {
      case 'scalar': {
        const here = mine ?? rule.fallback;
        const other = rule.pair ? (RULES[rule.pair] as { fallback: string | null }) : null;
        if (other && rule.pair && (ours(PREFIX + rule.pair) ?? other.fallback) !== other.fallback) break;
        // A key is a key to an address: without version 1's own, it would go to whichever one this player is given.
        const theirOther = rule.pair ? theirs[PREFIX + rule.pair] : undefined;
        const otherOk = (RULES[rule.pair ?? ''] as { ok?: (value: string) => boolean } | undefined)?.ok;
        if (rule.secret && (theirOther === undefined || theirOther === other?.fallback || !otherOk?.(theirOther))) break;
        if (rule.ok(raw) && raw !== rule.fallback && here === rule.fallback) put(name, raw, 1);
        break;
      }
      case 'whole': {
        if (mine === null && parsed(raw) !== undefined) put(name, raw, 1);
        break;
      }
      case 'fields': {
        const source = object(raw);
        if (!source) break;
        const target = object(mine) ?? {};
        const n = takeFields(target, rule.shape ? rule.shape(source, target) : source, rule.fields);
        // A record made here is of this player's version, or its loader would pass the field over.
        if (rule.version !== undefined && (mine === null || typeof target.v !== 'number' || target.v < rule.version)) target.v = rule.version;
        put(name, target, n);
        break;
      }
      case 'stamped': {
        const source = object(raw);
        if (!source) break;
        const target = object(mine) ?? {};
        const came: string[] = [];
        for (const [id, entry] of Object.entries(source)) {
          // A record of a video is an object: anything else would be read as one at the next start.
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          if (rule.valid && !rule.valid(entry as Json)) continue;
          const ts = stamp(entry);
          if (!mayCome(id, ts)) continue;
          // An entry without a time is taken only where there is none.
          if (id in target && ts <= stamp(target[id])) continue;
          target[id] = entry;
          came.push(id);
        }
        const gone = purge(target);
        // Counted after the limit: an entry older than everything kept here has not come.
        const kept = rule.limit ? newest(target, rule.limit) : target;
        settle(name, kept, came.filter((id) => id in kept).length, gone);
        break;
      }
      case 'map': {
        const value = parsed(raw);
        const source = rule.shape ? rule.shape(value) : value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
        if (!source) break;
        const target = object(mine) ?? {};
        let n = 0;
        for (const [id, entry] of Object.entries(source)) {
          if (id in target) continue;
          // No time of its own: its video's position says when.
          if (rule.watched && !mayCome(id, timeOf(theirs, id))) continue;
          target[id] = entry;
          n++;
        }
        settle(name, target, n, rule.watched && purge(target));
        break;
      }
      case 'list': {
        if (rule.watched && (!historyOn || forgotten.cleared)) break;
        const target = strings(parsed(mine));
        const fresh = strings(parsed(raw)).filter((item) => !target.includes(item) && !(rule.watched && underAny(item, roots)));
        const room = Math.max(0, rule.limit - target.length);
        put(name, [...target, ...fresh.slice(0, room)], Math.min(fresh.length, room));
        break;
      }
    }
  }
  // The stores nothing came into are purged too: an excluded folder travels with any group.
  if (added.length) {
    const perVideo = Object.entries(RULES)
      .filter(([, rule]) => rule.kind === 'stamped' || (rule.kind === 'map' && rule.watched))
      .map(([name]) => name);
    for (const name of [...perVideo, ...PURGED_ONLY]) {
      const key = PREFIX + name;
      if (key in writes) continue;
      const target = object(ours(key));
      if (target && purge(target)) writes[key] = JSON.stringify(target);
    }
  }
  return { writes, taken, excluded: added };
}

/** Version 1's fields into `target` where it has none or still has the default. Answers how many. */
function takeFields(target: Json, source: Json, fields: Json): number {
  let n = 0;
  for (const [field, fallback] of Object.entries(fields)) {
    const value = source[field];
    if (value === undefined || value === null) continue;
    const here = field in target ? target[field] : fallback;
    // Their default is nothing to bring; ours standing means the viewer has not chosen here.
    if (same(value, fallback) || !same(here, fallback)) continue;
    target[field] = value;
    n++;
  }
  return n;
}

/** Whether a recent link is the address of a file (`file:///…`) under one of these folders. */
function underAny(link: string, roots: string[]): boolean {
  if (!/^file:/i.test(link)) return false;
  let path: string;
  try {
    path = decodeURIComponent(new URL(link).pathname).replace(/^\/([a-z]:)/i, '$1');
  } catch {
    return false;
  }
  return roots.some((root) => pathUnder(path, root));
}

function stamp(entry: unknown): number {
  const ts = (entry as { ts?: unknown } | null)?.ts;
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : 0;
}

/**
 * When version 1 last touched this video, for an entry that has no time of its own (a title, a
 * downloaded subtitle): its position's time, or 0.
 */
function timeOf(theirs: Stored, id: string): number {
  const raw = theirs[`${PREFIX}positions`];
  // Asked once per title and subtitle list: the positions are read once for all of them.
  if (raw !== timed.raw) timed = { raw, positions: object(raw) };
  return stamp(timed.positions?.[id]);
}
let timed: { raw: string | undefined; positions: Json | null } = { raw: undefined, positions: null };

/** The `limit` newest entries of a stamped map. */
function newest(map: Json, limit: number): Json {
  const entries = Object.entries(map);
  if (entries.length <= limit) return map;
  return Object.fromEntries(entries.sort((a, b) => stamp(b[1]) - stamp(a[1])).slice(0, limit));
}
