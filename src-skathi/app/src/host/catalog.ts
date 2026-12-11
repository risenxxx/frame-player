// Feature `catalog`: every call the page's catalog code makes, into the host's `native:catalog`
// (`src-skathi/src/catalog_module.rs`, over `catalog.rs`): the metadata proxy (trending, search, a
// title's details), the remote configuration, the release search and a release's `.torrent`. The
// answers are version 1's commands' results, field for field (snake_case, as version 1's page reads
// them), and an error is the same short string (`indexer_key`, `indexer_unreachable`, …), so
// `lib/catalog.svelte.ts` reads them unchanged.
//
// How a call is answered: as in `host/torrents.ts`. Each is a request to somebody else's server, so
// each is *started*: the module's function takes a number and returns at once, and the answer comes
// as the module's `done` event, `{id, ok, value | error}`; `job` below is that pair as a promise.
import { call } from './calls';
import { catalog } from './native';

type Module = NonNullable<typeof catalog>;

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
// From a random start, not 0: a call the page made before a reload (a release search can wait 45 s)
// answers into the new page's numbering.
let nextJob = Math.floor(Math.random() * 2 ** 40);
let listening = false;

function listen(module: Module): void {
  if (listening) return;
  listening = true;
  module.on('done', (answer) => {
    const asked = waiting.get(answer.id);
    if (!asked) return;
    waiting.delete(answer.id);
    if (answer.ok) asked.resolve(answer.value ?? null);
    else asked.reject(String(answer.error ?? 'failed'));
  });
}

/** What a host without the module (a stock workload) refuses a call that has to be answered with. */
const ABSENT = 'no catalog in this host';

/**
 * A call the host answers later. `neutral` is what a host without the module answers: a value, or
 * `ABSENT` as a refusal for the calls whose answer the page reads fields of.
 */
function job<R>(
  id: string,
  start: (module: Module, job: number) => void,
  neutral: unknown = null,
  /** How long the page waits for `done` before it gives up with `no_answer`; unset, it waits. */
  timeoutMs?: number,
): Promise<R> {
  return call(id, () => {
    const module = catalog;
    if (!module) return neutral === ABSENT ? Promise.reject(ABSENT) : (neutral as R);
    listen(module);
    const n = ++nextJob;
    return new Promise<R>((resolve, reject) => {
      let timer = 0;
      const settle = (f: () => void) => {
        clearTimeout(timer);
        waiting.delete(n);
        f();
      };
      waiting.set(n, {
        resolve: (value) => settle(() => resolve(value as R)),
        reject: (message) => settle(() => reject(message)),
      });
      // A late `done` finds nothing waiting and is dropped, as one for a page that reloaded.
      if (timeoutMs !== undefined) timer = setTimeout(() => settle(() => reject(NO_ANSWER)), timeoutMs);
      try {
        start(module, n);
      } catch (e) {
        settle(() => reject(e instanceof Error ? e.message : String(e)));
      }
    });
  });
}

/** What a call the host did not answer in time is refused with. */
export const NO_ANSWER = 'no_answer';

/** What the release search is asked. */
interface ReleaseQuery {
  base: string;
  key: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  season: number | null;
}

/** `catalog.json` beside the update feed: `{indexer, disabled, notice}`; empty on any failure. */
export function catalogConfig<R>(arg: { url: string }): Promise<R> {
  return job('catalog.config', (m, n) => m.catalogConfig(n, arg.url));
}
/** Whether the metadata proxy answers. */
export function catalogReady<R = boolean>(arg: { proxy: string }): Promise<R> {
  return job('catalog.ready', (m, n) => m.catalogReady(n, arg.proxy), false);
}
export function catalogTrending<R>(arg: { proxy: string; locale: string }): Promise<R> {
  return job('catalog.trending', (m, n) => m.catalogTrending(n, arg.proxy, arg.locale), []);
}
export function catalogSearch<R>(arg: { proxy: string; query: string; locale: string }): Promise<R> {
  return job('catalog.search', (m, n) => m.catalogSearch(n, arg.proxy, arg.query, arg.locale), []);
}
export function catalogDetails<R>(arg: { proxy: string; kind: string; id: number; locale: string }): Promise<R> {
  return job('catalog.details', (m, n) => m.catalogDetails(n, arg.proxy, arg.kind, arg.id, arg.locale), ABSENT);
}
export function catalogReleases<R>(arg: ReleaseQuery): Promise<R> {
  return job('catalog.releases', (m, n) => m.catalogReleases(n, arg), []);
}
export function catalogFindUpdate<R>(
  arg: ReleaseQuery & {
    knownUrl: string | null;
    knownHash: string;
    knownName: string | null;
    knownQuality: number | null;
  },
): Promise<R> {
  const { knownUrl, knownHash, knownName, knownQuality, ...query } = arg;
  return job('catalog.findUpdate', (m, n) => m.catalogFindUpdate(n, query, { url: knownUrl, hash: knownHash, name: knownName, quality: knownQuality }));
}
/** A release's `.torrent` link fetched: `{magnet}`, or `{info_hash, name}` with the metadata cached. */
export function catalogTorrent<R>(arg: { url: string }): Promise<R> {
  return job('catalog.torrent', (m, n) => m.catalogTorrent(n, arg.url), ABSENT);
}

/**
 * The announcement feed (`announce.rs`, in `native:catalog` with the other requests to a server):
 * `{serial, base, entries, devOrigin, refused}`, the entries for this player out of a verified feed.
 * `version` is the payload's, which the host's own crate does not know. A host without the module
 * answers null: nothing is drawn.
 */
export interface Announcements {
  serial: number;
  base: string;
  entries: unknown[];
  devOrigin: string | null;
  refused?: boolean;
}
/** The verified copy on disk, without a request. */
export function announceCached(arg: { version: string }): Promise<Announcements | null> {
  return job('announce.cached', (m, n) => m.announceCached(n, arg.version));
}
/** The feed read from the host; called only while "News and invitations" is on. */
export function announceFetch(arg: { version: string }): Promise<Announcements | null> {
  return job('announce.fetch', (m, n) => m.announceFetch(n, arg.version));
}
/** An image, a poster or a subtitle file an entry names: its bytes, checked by the host. */
export async function announceMedia(arg: { url: string; sha256: string | null }): Promise<Uint8Array> {
  const b64 = await job<string>('announce.media', (m, n) => m.announceMedia(n, arg.url, arg.sha256), ABSENT);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/**
 * A problem report or a feature request, sent to the player's own intake (`feedback.rs`, in
 * `native:catalog` because that is the module whose calls are requests to a server). `body` is the
 * JSON the dialog built from what the viewer read; the answer is the short id they can quote, and an
 * error one of `too_many`, `too_large`, `refused`, `unreachable`, `unconfirmed`, or `no_answer` when
 * the host said nothing in `FEEDBACK_WAIT_MS`.
 */
export function feedbackSend(arg: { body: string }): Promise<{ id: string }> {
  return job('feedback.send', (m, n) => m.feedbackSend(n, arg.body), ABSENT, FEEDBACK_WAIT_MS);
}

/**
 * The host gives a report 45 s (`feedback.rs`, packing and the whole request) and answers with its
 * own word; the page waits a little longer, so that a send is never "Sending…" for ever even when
 * no answer comes at all.
 */
export const FEEDBACK_WAIT_MS = 60_000;
