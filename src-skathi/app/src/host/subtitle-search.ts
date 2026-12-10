// Feature `subtitleSearch`: OpenSubtitles, into the host's `native:subtitles`
// (`src-skathi/src/subtitles_module.rs`, over `opensubtitles.rs`): the account, the search, a
// download, and deleting a file it downloaded. The answers are version 1's commands' results, field
// for field (snake_case, as version 1's page reads them), so `lib/subs.svelte.ts` reads them unchanged.
//
// How a call is answered: as in `host/catalog.ts`. Each but the delete is a request to somebody
// else's server, so each is *started*: the module's function takes a number and returns at once, and
// the answer comes as the module's `done` event, `{id, ok, value | error}`; `job` below is that pair
// as a promise. A failure is its message (the API's own words, or `no API key`), except a download's:
// that one is `SubsFailure`, because the page tells a spent daily allowance from a failure by `kind`.
import { call } from './calls';
import { subtitles } from './native';

type Module = NonNullable<typeof subtitles>;

/** One subtitle found (opensubtitles.rs `SubtitleHit`). */
export interface SubHit {
  file_id: number;
  file_name: string;
  language: string;
  release: string;
  movie: string;
  year: number | null;
  parent: string;
  season: number | null;
  episode: number | null;
  downloads: number;
  hash_match: boolean;
  hearing_impaired: boolean;
  from_trusted: boolean;
  ai_translated: boolean;
  fps: number | null;
  uploader: string;
}

/** The OpenSubtitles account as the host knows it (opensubtitles.rs `AccountInfo`). */
export interface SubsAccount {
  signed_in: boolean;
  username: string | null;
  remembered_password: boolean;
  allowed_downloads: number | null;
  remaining_downloads: number | null;
  level: string | null;
  keychain_failed: boolean;
}

/** A search's answer (opensubtitles.rs `SearchResult`). */
export interface SubsSearchResult {
  items: SubHit[];
  match_kind: 'hash' | 'title';
  hash_tried: boolean;
  hash_blocked: boolean;
  total: number;
}

/** A download's answer (opensubtitles.rs `DownloadResult`): where it landed, the day's allowance, and the file's SHA-256, which deleting it later checks. */
export interface SubsDownloaded {
  path: string;
  remaining: number | null;
  reset: string | null;
  sha256: string;
}

/** What a failed download is rejected with: the message, and whether it was the day's allowance. */
export interface SubsFailure {
  /** `quota`: the day's downloads are spent (HTTP 406); `other`: anything else. */
  kind: 'quota' | 'other';
  message: string;
  /** When the allowance renews, in the API's words. */
  reset: string | null;
}

type Answer = { id: number; ok: boolean; value?: unknown; error?: string; kind?: string; reset?: string | null };

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (answer: Answer) => void }>();
// From a random start, not 0: a call the page made before a reload answers into the new page's numbering.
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
    else asked.reject(answer);
  });
}

/** What a host without the module (a stock workload) refuses a call with. */
const ABSENT = 'no subtitle search in this host';

const message = (answer: Answer) => String(answer.error ?? 'failed');

/**
 * A call the host answers later. `neutral` is what a host without the module answers: a value, or
 * `ABSENT` as a refusal. `failure` is what a failed answer is rejected with: its message, unless the
 * call says otherwise. The promise is carried out of `call` in an object, so that a rejection that is
 * not a string reaches the page as it is (`call` turns what it catches into text).
 */
function job<R>(
  id: string,
  start: (module: Module, job: number) => void,
  neutral: unknown = ABSENT,
  failure: (answer: Answer) => unknown = message,
): Promise<R> {
  return call(id, () => {
    const module = subtitles;
    if (!module) return { answer: neutral === ABSENT ? Promise.reject(ABSENT) : Promise.resolve(neutral as R) };
    listen(module);
    const n = ++nextJob;
    const answer = new Promise<R>((resolve, reject) => {
      waiting.set(n, { resolve: resolve as (value: unknown) => void, reject: (a) => reject(failure(a)) });
      try {
        start(module, n);
      } catch (e) {
        waiting.delete(n);
        reject(failure({ id: n, ok: false, error: e instanceof Error ? e.message : String(e) }));
      }
    });
    return { answer };
  }).then((started) => started.answer);
}

/** The account as known here; with `refresh`, its live allowance asked of the server. Null where the host has no module. */
export function subsAccount(arg: { refresh: boolean }): Promise<SubsAccount | null> {
  return job('subtitleSearch.account', (m, n) => m.subsAccount(n, arg.refresh), null);
}
export function subsLogin(arg: { username: string; password: string; rememberPassword: boolean }): Promise<SubsAccount> {
  return job('subtitleSearch.login', (m, n) => m.subsLogin(n, arg.username, arg.password, arg.rememberPassword));
}
/** The signed-out account; a refusal when the system's store kept the sign-in (signing out again retries). */
export function subsLogout(): Promise<SubsAccount> {
  return job('subtitleSearch.logout', (m, n) => m.subsLogout(n));
}
export function subsSearch(arg: { path: string | null; query: string | null; languages: string; season: number | null; episode: number | null }): Promise<SubsSearchResult> {
  const query = { path: arg.path, query: arg.query, languages: arg.languages, season: arg.season, episode: arg.episode };
  return job('subtitleSearch.search', (m, n) => m.subsSearch(n, query));
}
/** Rejects with `SubsFailure`. */
export function subsDownload(arg: { fileId: number; videoPath: string | null; language: string }): Promise<SubsDownloaded> {
  return job('subtitleSearch.download', (m, n) => m.subsDownload(n, arg.fileId, arg.videoPath, arg.language), ABSENT, (a): SubsFailure => ({
    kind: a.kind === 'quota' ? 'quota' : 'other',
    message: message(a),
    reset: typeof a.reset === 'string' ? a.reset : null,
  }));
}
/**
 * Deletes a subtitle file this player downloaded, if it still is: `sha256` is the download's. The host
 * refuses any other kind of file, and a file that changed since with `SUB_CHANGED`.
 */
export function subsDeleteFile(arg: { path: string; sha256: string }): Promise<void> {
  return call('subtitleSearch.deleteFile', () => {
    if (!subtitles) return Promise.reject(ABSENT);
    return subtitles.subsDeleteFile(arg.path, arg.sha256);
  });
}

/** What deleting a downloaded subtitle is refused with when the file at its path is no longer the one downloaded. */
export const SUB_CHANGED = 'changed';
