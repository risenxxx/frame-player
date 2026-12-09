/**
 * A second name for each of our own services, and which of the two to try first.
 *
 * Some networks cut a connection to the edge our services sit behind after the
 * first few kilobytes, or never let it open. Each of those services therefore
 * has a mirror: another name that reaches **the same backend** by another way.
 * Nothing about a request changes with the name — a room joined through one is
 * the same room through the other, so two members on different names are in
 * one room.
 *
 * Only the built-in addresses have one. An address the viewer wrote in the
 * settings is theirs and is used as it is, unless it is exactly the built-in
 * one written out, which is the same service — our host with a port or a path
 * of its own is not (`builtIn`).
 *
 * The choice is remembered in memory for `REMEMBER_MS`: a viewer whose network
 * cuts the primary pays its timeout once, not on every call; after that window
 * the primary is tried first again, so a block that lifts is noticed. Pure, and
 * tested (`mirror.test.ts`).
 */

/// The primary's host → its mirror's.
export const MIRRORS: Readonly<Record<string, string>> = {
  'relay.frameplayer.app': 'relay-mirror.frameplayer.app',
  'tmdb.frameplayer.app': 'tmdb-mirror.frameplayer.app',
};

/// How long a verdict ("the mirror works here") holds before the primary is tried first again.
export const REMEMBER_MS = 30 * 60_000;

/// Per primary host: whether the mirror goes first, and until when.
const verdicts = new Map<string, { mirror: boolean; until: number }>();

/** Forget every verdict. For the tests. */
export function resetMirrors() {
  verdicts.clear();
}

/// The paths a built-in address has: the relay's socket (`socketUrl` gives
/// `/ws`) and its page, the proxy's root. Anything else on our host is an
/// endpoint the viewer set up, not the service.
const BUILT_IN_PATHS: Readonly<Record<string, readonly string[]>> = {
  'relay.frameplayer.app': ['/', '/ws'],
  'tmdb.frameplayer.app': ['/'],
};

/**
 * The pair `base` is the built-in address of — its primary host, and whether
 * `base` is the mirror — or null when it is anything else. Exact: a secure scheme, our host, the default
 * port, a built-in path and nothing more (no credentials, query or fragment).
 * The same host with a port or a path of its own is the viewer's endpoint and
 * is used as it is: nothing says the mirror leads to it.
 */
function builtIn(base: string): { primary: string; mirror: boolean } | null {
  const raw = base.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'wss:') return null;
  if (url.port || url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase();
  const primary = host in MIRRORS ? host : (Object.keys(MIRRORS).find((p) => MIRRORS[p] === host) ?? '');
  if (!primary || !BUILT_IN_PATHS[primary]?.includes(url.pathname)) return null;
  return { primary, mirror: host !== primary };
}

/// `base` with its host (the first occurrence, which is the authority) replaced.
function withHost(base: string, from: string, to: string): string {
  const at = base.toLowerCase().indexOf(from);
  return at < 0 ? base : base.slice(0, at) + to + base.slice(at + from.length);
}

/**
 * The addresses to try for `base`, in order: the one remembered to work first.
 * A built-in primary gives two (itself and its mirror); anything else, the
 * mirror written out by hand included, gives itself alone.
 */
export function routes(base: string, now = Date.now()): string[] {
  const own = builtIn(base);
  if (!own || own.mirror) return [base];
  const host = own.primary;
  const other = withHost(base, host, MIRRORS[host]);
  const v = verdicts.get(host);
  const mirrorFirst = v !== undefined && v.until > now && v.mirror;
  return mirrorFirst ? [other, base] : [base, other];
}

/** `base` answered: it goes first for its pair for the next `REMEMBER_MS`. */
export function noteWorked(base: string, now = Date.now()) {
  const pair = builtIn(base);
  if (pair) verdicts.set(pair.primary, { mirror: pair.mirror, until: now + REMEMBER_MS });
}

/** `base` failed: the other of its pair goes first for the next `REMEMBER_MS`. */
export function noteFailed(base: string, now = Date.now()) {
  const pair = builtIn(base);
  if (pair) verdicts.set(pair.primary, { mirror: !pair.mirror, until: now + REMEMBER_MS });
}

/**
 * `base` as it should be used now: the first of `routes`. For what cannot try
 * two in turn (an `<img>`'s address, a link to hand out).
 */
export function preferred(base: string, now = Date.now()): string {
  return routes(base, now)[0];
}

/**
 * Call `call` with each address of `routes(base)` until one answers.
 *
 * `retry` says whether a failure is the network's — worth the other name — or
 * the service's own answer, which the other name would give again. Whatever
 * answers is remembered; the last failure is what the caller gets.
 */
export async function viaMirror<T>(
  base: string,
  call: (base: string) => Promise<T>,
  retry: (error: unknown) => boolean = () => true,
): Promise<T> {
  const list = routes(base);
  let last: unknown;
  for (let i = 0; i < list.length; i++) {
    try {
      const out = await call(list[i]);
      noteWorked(list[i]);
      return out;
    } catch (e) {
      last = e;
      if (i === list.length - 1 || !retry(e)) throw e;
      noteFailed(list[i]);
    }
  }
  throw last;
}
