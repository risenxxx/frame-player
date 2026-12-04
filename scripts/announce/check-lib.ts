/**
 * What `check` refuses, as a function — so `assemble` and `sign` refuse the
 * same things before they write or sign anything.
 *
 * The entry reader is the player's own (`src/lib/announce/feed.ts`), run with
 * a problems list: whatever a player would skip, drop or fall back on is a
 * problem here, so a published feed is one every player draws whole. On top
 * of it: the feed's header, `for` (which the player reads in Rust), the size,
 * and the three languages.
 */
import LIMITS from '../../shared/announce/limits.json';
import { readEntry, type Problem } from '../../src/lib/announce/feed';

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkFor(f: unknown, path: string, problems: Problem[], now = Date.now()) {
  const p = (sub: string, message: string) => problems.push({ path: `${path}.${sub}`, message });
  if (!isObj(f)) return problems.push({ path, message: 'missing' });
  const list = (key: string, allowed: string[], required: boolean) => {
    const v = f[key];
    if (v === undefined) return required && p(key, 'required');
    if (!Array.isArray(v) || v.length === 0 || !v.every((x) => allowed.includes(x as string)))
      p(key, `a list of ${allowed.join(' / ')}`);
  };
  list('player', ['v1', 'v2'], true);
  list('platform', ['macos', 'windows'], false);
  for (const key of ['minVersion', 'maxVersion'])
    if (f[key] !== undefined && !(typeof f[key] === 'string' && VERSION.test(f[key] as string))) p(key, 'x.y.z');
  const times: Record<string, number> = {};
  for (const key of ['from', 'until']) {
    const v = f[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || !TIME.test(v) || Number.isNaN(Date.parse(v))) p(key, 'ISO 8601 with a zone, e.g. 2026-12-10T09:00:00Z');
    else times[key] = Date.parse(v);
  }
  if (times.from !== undefined && times.until !== undefined && times.from >= times.until) p('until', 'not after "from"');
  if (times.until !== undefined && times.until <= now) p('until', 'already in the past — the entry would never show');
  if (f.rollout !== undefined && !(typeof f.rollout === 'number' && f.rollout >= 0 && f.rollout <= 100)) p('rollout', '0 to 100');
  if (f.notIfInstalled !== undefined && f.notIfInstalled !== 'frameplayer2') p('notIfInstalled', '"frameplayer2" is the only product a player looks for');
}

export interface CheckOptions {
  base: string;
  devOrigin?: string | null;
  now?: number;
}

/** Every problem with a whole feed. Empty means it may be signed. */
export function checkFeed(raw: unknown, bytes: number, opts: CheckOptions): Problem[] {
  const problems: Problem[] = [];
  if (bytes > LIMITS.feedBytes) problems.push({ path: 'feed', message: `larger than ${LIMITS.feedBytes} bytes` });
  if (!isObj(raw)) return [{ path: 'feed', message: 'not a JSON object' }];
  if (raw.format !== 1) problems.push({ path: 'format', message: 'must be 1' });
  if (!(Number.isInteger(raw.serial) && (raw.serial as number) > 0)) problems.push({ path: 'serial', message: 'a positive integer' });
  if (!Array.isArray(raw.entries)) return [...problems, { path: 'entries', message: 'a list' }];
  if (raw.entries.length > LIMITS.entries) problems.push({ path: 'entries', message: `more than ${LIMITS.entries}` });
  const ids = new Set<string>();
  raw.entries.forEach((e, i) => {
    problems.push(...checkEntry(e, `entries[${i}]`, opts));
    const id = isObj(e) ? e.id : undefined;
    if (typeof id === 'string') {
      if (ids.has(id)) problems.push({ path: `entries[${i}].id`, message: `"${id}" twice` });
      ids.add(id);
    }
  });
  return problems;
}

export function checkEntry(e: unknown, path: string, opts: CheckOptions): Problem[] {
  const problems: Problem[] = [];
  const entry = readEntry(e, { base: opts.base, devOrigin: opts.devOrigin ?? null, problems });
  if (!entry && !problems.length) problems.push({ path, message: 'cannot be drawn' });
  if (isObj(e)) checkFor(e.for, `${path}.for`, problems, opts.now);
  return problems;
}
