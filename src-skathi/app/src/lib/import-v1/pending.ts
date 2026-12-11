/**
 * An import that was asked for, waiting for the next start.
 *
 * The page's modules read their stores once, as they are evaluated, and write them back whole (the
 * window's settings at every close): values written under a running page would be read by nobody
 * and then overwritten. So the import step keeps what it took from version 1 under one key and
 * restarts the player, and `applyPending` — the first thing `main.ts` runs, before any module that
 * reads a store — merges it into the stores as they are then. An import that could not restart
 * lands at the next start all the same.
 *
 * A leaf: nothing here, or under it, reads a store while it is evaluated.
 */
import { GROUPS, PREFIX, RULES, allowed, merge, screened, takenBy, unknownKeys, type Group, type Stored } from './merge';

const PENDING_KEY = 'frameplayer.importPending';
/** The last import: when, from what kind of copy, which groups, how much. No value of version 1's. */
export const IMPORTED_KEY = 'frameplayer.imported';

export interface Imported {
  at: number;
  /** `installed` or `portable`. */
  kind: string;
  groups: Group[];
  /** How many things each group brought. */
  taken: Partial<Record<Group, number>>;
  /** Version 1's keys this player does not take, by name. */
  left: string[];
}

interface Pending {
  kind: string;
  groups: Group[];
  entries: Stored;
  left: string[];
}

/**
 * Keep version 1's entries for the next start: only the keys that may come over, for these groups,
 * and nothing the privacy settings keep out (`screened`): this is this player's storage already.
 */
export function stashPending(kind: string, theirs: Stored, groups: ReadonlySet<Group>, ours: (key: string) => string | null) {
  const pending: Pending = { kind, groups: GROUPS.filter((g) => groups.has(g)), entries: screened(allowed(theirs, groups), ours), left: unknownKeys(theirs) };
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
}

/**
 * The viewer forgot something while an import waits (a restart that did not happen): it goes from
 * what waits too, which would otherwise keep the path until the next start. `forgotten` says which
 * videos (one that was removed, a folder that was excluded); with none, the whole history was cleared.
 */
export function forgetInPending(forgotten?: (id: string) => boolean, only?: string) {
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as Partial<Pending> | null;
    if (!pending || typeof pending.entries !== 'object' || !pending.entries) return;
    for (const [name, rule] of Object.entries(RULES)) {
      const perVideo = rule.kind === 'stamped' || ((rule.kind === 'map' || rule.kind === 'list') && rule.watched);
      const key = PREFIX + name;
      // `only`: one store (a recent link removed is not its video forgotten).
      if (!perVideo || (only && name !== only) || typeof pending.entries[key] !== 'string') continue;
      if (!forgotten) {
        delete pending.entries[key];
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(pending.entries[key]);
      } catch {
        // Not something the merge could take either, and the rest is still to be gone through.
        delete pending.entries[key];
        continue;
      }
      if (Array.isArray(value)) pending.entries[key] = JSON.stringify(value.filter((item) => typeof item !== 'string' || !forgotten(item)));
      else if (value && typeof value === 'object') {
        pending.entries[key] = JSON.stringify(Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([item]) => !forgotten(item))));
      }
    }
    localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // Nothing waits, or it cannot be read: `applyPending` drops it.
  }
}

/** The import applied at this start, for the page to say so; null when there was none. */
let applied: Imported | null = null;
/** The folders that import excluded: kept here only, for the page to have the host's caches purged. */
let excluded: string[] = [];
export function excludedAtStart(): string[] {
  return excluded;
}
export function appliedAtStart(): Imported | null {
  return applied;
}

export function lastImport(): Imported | null {
  try {
    const record = JSON.parse(localStorage.getItem(IMPORTED_KEY) ?? 'null') as Imported | null;
    return record && typeof record === 'object' && typeof record.at === 'number' ? record : null;
  } catch {
    return null;
  }
}

/** Merge a waiting import into the stores. Never throws: a start must not depend on it. */
export function applyPending(now = Date.now()): Imported | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    // Gone first: an entry that cannot be applied must not be tried at every start.
    localStorage.removeItem(PENDING_KEY);
    const pending = JSON.parse(raw) as Partial<Pending> | null;
    if (!pending || typeof pending.entries !== 'object' || !pending.entries || !Array.isArray(pending.groups)) return null;
    const groups = new Set(GROUPS.filter((g) => pending.groups?.includes(g)));
    const result = merge(pending.entries, (key) => localStorage.getItem(key), groups);
    for (const [key, value] of Object.entries(result.writes)) localStorage.setItem(key, value);
    excluded = result.excluded;
    const taken: Imported['taken'] = {};
    for (const group of groups) taken[group] = takenBy(result, group);
    applied = {
      at: now,
      kind: typeof pending.kind === 'string' ? pending.kind : 'installed',
      groups: [...groups],
      taken,
      left: Array.isArray(pending.left) ? pending.left.filter((k) => typeof k === 'string') : [],
    };
    localStorage.setItem(IMPORTED_KEY, JSON.stringify(applied));
    if (applied.left.length) console.info('import: keys of version 1 not taken:', applied.left.join(', '));
    return applied;
  } catch (e) {
    console.warn('import: the waiting import was not applied:', e);
    return null;
  }
}
