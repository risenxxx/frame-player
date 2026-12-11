// The calls of `host/torrents.ts`: each is started with a number and answered by the module's `done`
// event, with version 1's arguments in the module's order, and what a host without the module answers.
// The module here is a stand-in with the shape of `native:torrents`; the real one is tested in Rust
// (`src-skathi/src/torrent/tests.rs`, against a real swarm with `FP_TEST_MAGNET=1`).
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
      if (name === 'torrentRelease') {
        return () => {
          throw new Error('bad call');
        };
      }
      return (job: number, ...args: unknown[]) => {
        started.push({ name, job, args });
      };
    },
  },
);
let present = true;
vi.mock('./native', () => ({
  get torrents() {
    return present ? module : null;
  },
}));

const host = await import('./torrents');
const done = (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => (handlers.done as (a: typeof answer) => void)(answer);
const last = () => started[started.length - 1];

beforeEach(() => {
  started.length = 0;
  present = true;
});

describe('a torrent call', () => {
  it('is started with its arguments in order and resolves with the answer of its number', async () => {
    const prefs = { seeding: false, portForward: false, proxy: '', encryption: 'on', route: { kind: 'auto' } };
    const add = host.torrentAdd<{ info_hash: string }>({ source: 'magnet:?xt=urn:btih:abc', prefs });
    const status = host.torrentStatus({ infoHash: 'abc', index: 5 });
    await Promise.resolve();
    expect(started.map((s) => s.name)).toEqual(['torrentAdd', 'torrentStatus']);
    expect(started[0].args).toEqual(['magnet:?xt=urn:btih:abc', prefs]);
    expect(started[1].args).toEqual(['abc', 5]);
    done({ id: started[1].job, ok: true, value: { state: 'live' } });
    done({ id: started[0].job, ok: true, value: { info_hash: 'abc' } });
    await expect(add).resolves.toEqual({ info_hash: 'abc' });
    await expect(status).resolves.toEqual({ state: 'live' });
  });

  it("rejects with the host's sentence key as it is, which the page turns into words", async () => {
    const add = host.torrentAdd({ source: 'magnet:?x', prefs: { seeding: false, portForward: false, proxy: '', encryption: 'on', route: null } });
    await Promise.resolve();
    done({ id: last().job, ok: false, error: 'resolve_timeout' });
    await expect(add).rejects.toBe('resolve_timeout');
  });

  it('answers a void call with null, and spells the folder setting and the feeds the way the module takes them', async () => {
    const setDir = host.torrentSetDir({ path: null });
    await Promise.resolve();
    expect(last()).toMatchObject({ name: 'torrentSetDir', args: [null] });
    done({ id: last().job, ok: true });
    await expect(setDir).resolves.toBeNull();

    const feed = host.feedTorrent({ url: 'https://example.org/a.torrent', proxy: 'socks5://127.0.0.1:1080' });
    await Promise.resolve();
    expect(last()).toMatchObject({ name: 'feedTorrent', args: ['https://example.org/a.torrent', 'socks5://127.0.0.1:1080'] });
    done({ id: last().job, ok: true, value: { info_hash: 'abc', name: 'A' } });
    await expect(feed).resolves.toEqual({ info_hash: 'abc', name: 'A' });
  });

  it("asks for a file's tracks by its stream URL, and passes a timeout on as the host's word", async () => {
    const url = 'http://127.0.0.1:53211/t/abc/0/Film.mkv';
    const probe = host.torrentProbe<{ audio: unknown[] }>({ url });
    await Promise.resolve();
    expect(last()).toMatchObject({ name: 'torrentProbe', args: [url] });
    done({ id: last().job, ok: true, value: { audio: [{ codec: 'ac3' }] } });
    await expect(probe).resolves.toEqual({ audio: [{ codec: 'ac3' }] });

    const late = host.torrentProbe({ url });
    await Promise.resolve();
    done({ id: last().job, ok: false, error: 'timeout' });
    await expect(late).rejects.toBe('timeout');
  });

  it('rejects at once when the module refuses to start, and leaves nothing waiting', async () => {
    await expect(host.torrentRelease({ infoHash: 'abc' })).rejects.toBe('bad call');
  });
});

describe('a host without the module', () => {
  it('answers neutral values, and refuses what the page would read fields of', async () => {
    present = false;
    await expect(host.torrentList()).resolves.toEqual([]);
    await expect(host.torrentBuffered({ infoHash: 'abc', index: 0 })).resolves.toEqual([]);
    await expect(host.torrentStatus({ infoHash: 'abc', index: 0 })).resolves.toBeNull();
    await expect(host.torrentSetSeeding({ seeding: true })).resolves.toBe(false);
    await expect(host.torrentAdd({ source: 'magnet:?x', prefs: { seeding: false, portForward: false, proxy: '', encryption: 'on', route: null } })).rejects.toMatch(/torrent session/);
    await expect(host.feedRead({ url: 'https://example.org/rss', proxy: '' })).rejects.toMatch(/torrent session/);
    await expect(host.torrentProbe({ url: 'http://127.0.0.1:1/t/abc/0/a.mkv' })).rejects.toMatch(/torrent session/);
    expect(started).toEqual([]);
  });
});
