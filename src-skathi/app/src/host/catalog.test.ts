// The calls of `host/catalog.ts`: each is started with a number and answered by the module's `done`
// event, with version 1's arguments in the module's order, and what a host without the module answers.
// The module here is a stand-in with the shape of `native:catalog`; the real one is tested in Rust
// (`src-skathi/src/catalog.rs`, version 1's tests).
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (payload: never) => void;
const handlers: Record<string, Handler> = {};
const started: { name: string; job: number; args: unknown[] }[] = [];
const module = new Proxy(
  {
    on: (event: string, handler: Handler) => {
      handlers[event] = handler;
      return () => {};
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
  get catalog() {
    return present ? module : null;
  },
}));

const host = await import('./catalog');
const done = (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => (handlers.done as (a: typeof answer) => void)(answer);
const last = () => started[started.length - 1];

beforeEach(() => {
  started.length = 0;
  present = true;
});

describe('a catalog call', () => {
  it('is started with its arguments in order and resolves with the answer of its number', async () => {
    const ready = host.catalogReady({ proxy: 'https://metadata.example' });
    const details = host.catalogDetails({ proxy: 'https://metadata.example', kind: 'tv', id: 1399, locale: 'en' });
    await Promise.resolve();
    expect(started.map((s) => s.name)).toEqual(['catalogReady', 'catalogDetails']);
    expect(started[1].args).toEqual(['https://metadata.example', 'tv', 1399, 'en']);
    done({ id: started[1].job, ok: true, value: { kind: 'tv', id: 1399, seasons: [1, 2] } });
    done({ id: started[0].job, ok: true, value: true });
    await expect(ready).resolves.toBe(true);
    await expect(details).resolves.toEqual({ kind: 'tv', id: 1399, seasons: [1, 2] });
  });

  it('hands the release search its query as one object, and the update check the known release as another', async () => {
    const query = { base: 'http://localhost:9117/api', key: 'k', title: 'T', originalTitle: null, year: 2020, season: null };
    const releases = host.catalogReleases(query);
    await Promise.resolve();
    expect(last()).toMatchObject({ name: 'catalogReleases', args: [query] });
    done({ id: last().job, ok: true, value: [] });
    await expect(releases).resolves.toEqual([]);

    const update = host.catalogFindUpdate({ ...query, knownUrl: 'u', knownHash: 'abc', knownName: null, knownQuality: 1080 });
    await Promise.resolve();
    expect(last()).toMatchObject({ name: 'catalogFindUpdate', args: [query, { url: 'u', hash: 'abc', name: null, quality: 1080 }] });
    done({ id: last().job, ok: true, value: null });
    await expect(update).resolves.toBeNull();
  });

  it("rejects with the host's error key as it is, which the page turns into words", async () => {
    const releases = host.catalogReleases({ base: 'x', key: '', title: 'T', originalTitle: 'T', year: null, season: null });
    await Promise.resolve();
    done({ id: last().job, ok: false, error: 'indexer_unreachable' });
    await expect(releases).rejects.toBe('indexer_unreachable');
  });
});

describe('a host without the module', () => {
  it('answers no service and empty lists, and refuses what the page reads fields of', async () => {
    present = false;
    await expect(host.catalogReady({ proxy: 'https://metadata.example' })).resolves.toBe(false);
    await expect(host.catalogConfig({ url: 'https://x.example/catalog.json' })).resolves.toBeNull();
    await expect(host.catalogTrending({ proxy: 'p', locale: 'en' })).resolves.toEqual([]);
    await expect(host.catalogTorrent({ url: 'http://x.example/a.torrent' })).rejects.toBe('no catalog in this host');
    expect(started).toEqual([]);
  });
});
