// The calls of `host/subtitle-search.ts`: each is started with a number and answered by the module's
// `done` event, with version 1's arguments in the module's order; a failed download keeps the kind of
// its failure, every other failure is its message; and what a host without the module answers. The
// module here is a stand-in with the shape of `native:subtitles`; the real one is tested in Rust
// (`src-skathi/src/opensubtitles.rs`, `subtitles_module.rs`). Nothing here reaches OpenSubtitles.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (payload: never) => void;
const handlers: Record<string, Handler> = {};
const started: { name: string; job: number; args: unknown[] }[] = [];
const deleted: string[] = [];
const module = new Proxy(
  {
    on: (event: string, handler: Handler) => {
      handlers[event] = handler;
      return () => {};
    },
    subsDeleteFile: (path: string, sha256: string) => {
      if (!path.endsWith('.srt')) return Promise.reject(new Error('not a subtitle file'));
      if (sha256 !== 'ours') return Promise.reject(new Error('changed'));
      deleted.push(path);
      return Promise.resolve();
    },
  } as Record<string, unknown>,
  {
    get(target, name: string) {
      if (name in target) return target[name];
      return (job: number, ...args: unknown[]) => {
        started.push({ name, job, args });
      };
    },
  },
);
let present = true;
vi.mock('./native', () => ({
  get subtitles() {
    return present ? module : null;
  },
}));

const host = await import('./subtitle-search');
const { calls } = await import('./calls');
type Answer = { id: number; ok: boolean; value?: unknown; error?: string; kind?: string; reset?: string | null };
const done = (answer: Answer) => (handlers.done as (a: Answer) => void)(answer);
const last = () => started[started.length - 1];
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  started.length = 0;
  deleted.length = 0;
  present = true;
});

describe('a subtitle search call', () => {
  it('is started with its arguments in order and resolves with the answer of its number', async () => {
    const account = host.subsAccount({ refresh: true });
    const login = host.subsLogin({ username: 'me', password: 'pw', rememberPassword: false });
    await tick();
    expect(started.map((s) => s.name)).toEqual(['subsAccount', 'subsLogin']);
    expect(started[0].args).toEqual([true]);
    expect(started[1].args).toEqual(['me', 'pw', false]);
    const signedIn = { signed_in: true, username: 'me', remembered_password: false, allowed_downloads: 20, remaining_downloads: 20, level: null, keychain_failed: false };
    done({ id: started[1].job, ok: true, value: signedIn });
    done({ id: started[0].job, ok: true, value: { signed_in: false } });
    await expect(login).resolves.toEqual(signedIn);
    await expect(account).resolves.toEqual({ signed_in: false });
  });

  it('hands the search its query as one object, with what the page does not know as null', async () => {
    const search = host.subsSearch({ path: '/films/a.mkv', query: null, languages: 'en,ru', season: 1, episode: 3 });
    await tick();
    expect(last()).toMatchObject({ name: 'subsSearch', args: [{ path: '/films/a.mkv', query: null, languages: 'en,ru', season: 1, episode: 3 }] });
    const result = { items: [], match_kind: 'hash', hash_tried: true, hash_blocked: false, total: 0 };
    done({ id: last().job, ok: true, value: result });
    await expect(search).resolves.toEqual(result);
  });

  it("rejects with the host's words, which the page looks into for a missing key", async () => {
    const search = host.subsSearch({ path: null, query: 'film', languages: '', season: null, episode: null });
    await tick();
    done({ id: last().job, ok: false, error: 'no API key', kind: 'other', reset: null });
    await expect(search).rejects.toBe('no API key');
    const logout = host.subsLogout();
    await tick();
    expect(last()).toMatchObject({ name: 'subsLogout', args: [] });
    done({ id: last().job, ok: false, error: '401: Unauthorized' });
    await expect(logout).rejects.toBe('401: Unauthorized');
  });

  it('downloads by file id into the video\'s folder, and a spent allowance is a quota with its renewal', async () => {
    const ok = host.subsDownload({ fileId: 42, videoPath: '/films/a.mkv', language: 'en' });
    await tick();
    expect(last()).toMatchObject({ name: 'subsDownload', args: [42, '/films/a.mkv', 'en'] });
    const downloaded = { path: '/films/a.en.srt', remaining: 4, reset: null, sha256: 'ab'.repeat(32) };
    done({ id: last().job, ok: true, value: downloaded });
    await expect(ok).resolves.toEqual(downloaded);

    const spent = host.subsDownload({ fileId: 43, videoPath: null, language: 'en' });
    await tick();
    done({ id: last().job, ok: false, error: '406: allowance spent', kind: 'quota', reset: '5 hours' });
    await expect(spent).rejects.toEqual({ kind: 'quota', message: '406: allowance spent', reset: '5 hours' });

    const other = host.subsDownload({ fileId: 44, videoPath: null, language: 'en' });
    await tick();
    done({ id: last().job, ok: false, error: 'timed out' });
    await expect(other).rejects.toEqual({ kind: 'other', message: 'timed out', reset: null });
  });

  it('is counted under its name', async () => {
    const before = calls['subtitleSearch.account'] ?? 0;
    void host.subsAccount({ refresh: false });
    await tick();
    expect(calls['subtitleSearch.account']).toBe(before + 1);
    done({ id: last().job, ok: true, value: null });
  });

  it('deletes a subtitle file at once if it is still the one downloaded, and a refusal is its message', async () => {
    await expect(host.subsDeleteFile({ path: '/films/a.en.srt', sha256: 'theirs' })).rejects.toBe(host.SUB_CHANGED);
    expect(deleted).toEqual([]);
    await host.subsDeleteFile({ path: '/films/a.en.srt', sha256: 'ours' });
    expect(deleted).toEqual(['/films/a.en.srt']);
    await expect(host.subsDeleteFile({ path: '/films/a.mkv', sha256: 'ours' })).rejects.toBe('not a subtitle file');
  });

  it('drops an answer nobody waits for', async () => {
    done({ id: -1, ok: true, value: 'stray' });
    const search = host.subsSearch({ path: null, query: 'x', languages: '', season: null, episode: null });
    await tick();
    const empty = { items: [], match_kind: 'title', hash_tried: false, hash_blocked: false, total: 0 };
    done({ id: last().job, ok: true, value: empty });
    await expect(search).resolves.toEqual(empty);
  });
});

describe('a host without the module', () => {
  it('knows no account and refuses everything else', async () => {
    present = false;
    await expect(host.subsAccount({ refresh: true })).resolves.toBeNull();
    await expect(host.subsSearch({ path: null, query: 'x', languages: '', season: null, episode: null })).rejects.toBe('no subtitle search in this host');
    await expect(host.subsLogin({ username: 'a', password: 'b', rememberPassword: false })).rejects.toBe('no subtitle search in this host');
    await expect(host.subsDownload({ fileId: 1, videoPath: null, language: 'en' })).rejects.toBe('no subtitle search in this host');
    await expect(host.subsDeleteFile({ path: '/a.srt', sha256: 'ours' })).rejects.toBe('no subtitle search in this host');
    expect(started).toEqual([]);
  });
});
