/**
 * The catalog's Tracks look removes a release afterwards only when its own add created the folder
 * and nothing opened it meanwhile; it answers a release it has read before without joining anything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentAdd: vi.fn(),
  torrentProbe: vi.fn(),
  torrentList: vi.fn(),
  torrentForget: vi.fn(async () => 0),
}));
vi.mock('./prefs.svelte', async (orig) => ({
  ...(await orig<typeof import('./prefs.svelte')>()),
  askAboutVpn: vi.fn(async () => undefined),
}));
vi.mock('../player.svelte', async (orig) => ({
  ...(await orig<typeof import('../player.svelte')>()),
  player: { filePath: null },
}));

import { torrentAdd, torrentForget, torrentList, torrentProbe } from '$host/torrents';

import { leaveNothing, probes, probeTorrentTracks } from './probe.svelte';
import { openedSince } from './session';
import { type TorrentInfo, torrent } from './state.svelte';

let n = 0;
/// A fresh hash per test: the module's cache lives for the run.
const nextHash = () => (++n).toString(16).padStart(40, '0');
const magnet = (hash: string) => `magnet:?xt=urn:btih:${hash}&dn=x`;
const info = (hash: string, created: boolean): TorrentInfo => ({
  info_hash: hash,
  name: 'x',
  files: [{ index: 0, path: 'Film.mkv', size: 10, url: `http://127.0.0.1:1/t/${hash}/0/Film.mkv` }],
  trackers: [],
  created: created ? `/t/${hash}` : null,
});
const tracks = { video: null, audio: [], subtitles: [] };
/// The cleanup runs after the answer, unawaited: let it finish.
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.mocked(torrentAdd).mockReset();
  vi.mocked(torrentProbe).mockReset().mockResolvedValue(tracks);
  vi.mocked(torrentList).mockReset();
  vi.mocked(torrentForget).mockClear();
  torrent.info = null;
  torrent.resolving = false;
  probes.holding = [];
});

describe('probeTorrentTracks', () => {
  it('removes a release whose folder the look created', async () => {
    const h = nextHash();
    vi.mocked(torrentAdd).mockResolvedValue(info(h, true));
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    await probeTorrentTracks(magnet(h));
    await settle();
    expect(torrentForget).toHaveBeenCalledWith({ path: `/t/${h}` });
  });

  it('never removes a release that was on disk before the look', async () => {
    const h = nextHash();
    vi.mocked(torrentAdd).mockResolvedValue(info(h, false));
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    await probeTorrentTracks(magnet(h));
    await settle();
    expect(torrentForget).not.toHaveBeenCalled();
  });

  it('removes nothing when the disk cannot be listed', async () => {
    const h = nextHash();
    vi.mocked(torrentAdd).mockResolvedValue(info(h, true));
    vi.mocked(torrentList).mockRejectedValue(new Error('drive asleep'));
    await probeTorrentTracks(magnet(h));
    await settle();
    expect(torrentForget).not.toHaveBeenCalled();
  });

  it('keeps a release the viewer opened during the look, even after closing it', async () => {
    const h = nextHash();
    vi.mocked(torrentAdd).mockResolvedValue(info(h, true));
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    const { addTorrent } = await import('./session');
    vi.mocked(torrentProbe).mockImplementation(async () => {
      // "Watch" on the same release while the head is read, then back out of it.
      await addTorrent(magnet(h), { player: false });
      torrent.info = null;
      return tracks;
    });
    await probeTorrentTracks(magnet(h));
    await settle();
    expect(torrentForget).not.toHaveBeenCalled();
  });

  it('answers a release read before without adding it again', async () => {
    const h = nextHash();
    vi.mocked(torrentAdd).mockResolvedValue(info(h, false));
    await probeTorrentTracks(magnet(h));
    expect(await probeTorrentTracks(magnet(h))).toMatchObject({ fileName: 'Film.mkv' });
    expect(torrentAdd).toHaveBeenCalledTimes(1);
  });

  it('reads one release at a time', async () => {
    const [a, b] = [nextHash(), nextHash()];
    vi.mocked(torrentAdd).mockImplementation(async ({ source }) => info(source.includes(a) ? a : b, false));
    let reading = 0;
    let most = 0;
    vi.mocked(torrentProbe).mockImplementation(async () => {
      most = Math.max(most, ++reading);
      await settle();
      reading--;
      return tracks;
    });
    await Promise.all([probeTorrentTracks(magnet(a)), probeTorrentTracks(magnet(b))]);
    expect(most).toBe(1);
  });
});

describe('leaveNothing', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('removes only the exact folder the add created', async () => {
    const h = nextHash();
    // An older folder of the same torrent, in a root that came back after the add.
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/old/${h}` }]);
    await leaveNothing(h, `/t/${h}`, openedSince());
    expect(torrentForget).not.toHaveBeenCalled();
  });

  it('waits while another look holds the torrent, then removes it', async () => {
    vi.useFakeTimers();
    const h = nextHash();
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    probes.holding = [h];
    const done = leaveNothing(h, `/t/${h}`, openedSince());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(torrentForget).not.toHaveBeenCalled();
    probes.holding = [];
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(torrentForget).toHaveBeenCalledWith({ path: `/t/${h}` });
  });

  it('keeps a release whose Watch began while the disk was being listed', async () => {
    vi.useFakeTimers();
    const h = nextHash();
    const since = openedSince();
    const { addTorrent } = await import('./session');
    vi.mocked(torrentList).mockImplementation(async () => {
      torrent.resolving = true;
      return [{ info_hash: h, path: `/t/${h}` }];
    });
    const done = leaveNothing(h, `/t/${h}`, since);
    await vi.advanceTimersByTimeAsync(0);
    // The open resolves to this very release.
    vi.mocked(torrentAdd).mockResolvedValueOnce(info(h, false));
    await addTorrent(magnet(h), { player: false });
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(torrentForget).not.toHaveBeenCalled();
  });

  it('makes a Watch on the same release wait until a removal under way is done', async () => {
    const h = nextHash();
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    let finish!: () => void;
    vi.mocked(torrentForget).mockImplementationOnce(() => new Promise((r) => (finish = () => r(0))));
    const order: string[] = [];
    vi.mocked(torrentAdd).mockImplementationOnce(async () => {
      order.push('add');
      return info(h, false);
    });
    const cleanup = leaveNothing(h, `/t/${h}`, openedSince());
    await vi.waitFor(() => expect(torrentForget).toHaveBeenCalled());
    const { addTorrent } = await import('./session');
    const watch = addTorrent(magnet(h), { player: false });
    await settle();
    expect(order).toEqual([]);
    order.push('removed');
    finish();
    await Promise.all([cleanup, watch]);
    expect(order).toEqual(['removed', 'add']);
  });

  it('does not go on to the host when the open is let go of during the wait', async () => {
    const h = nextHash();
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    let finish!: () => void;
    vi.mocked(torrentForget).mockImplementationOnce(() => new Promise((r) => (finish = () => r(0))));
    const cleanup = leaveNothing(h, `/t/${h}`, openedSince());
    await vi.waitFor(() => expect(torrentForget).toHaveBeenCalled());
    const { addTorrent } = await import('./session');
    const { latest } = await import('../latest');
    const opens = latest();
    const watch = addTorrent(magnet(h), { player: false, claim: opens.begin() });
    await settle();
    opens.begin();
    finish();
    await cleanup;
    await expect(watch).rejects.toThrow('superseded');
    expect(torrentAdd).not.toHaveBeenCalled();
  });

  it('still lets a record-only add reach the host when a newer resolve starts during the wait', async () => {
    const [h, other] = [nextHash(), nextHash()];
    vi.mocked(torrentList).mockResolvedValue([{ info_hash: h, path: `/t/${h}` }]);
    let finish!: () => void;
    vi.mocked(torrentForget).mockImplementationOnce(() => new Promise((r) => (finish = () => r(0))));
    vi.mocked(torrentAdd).mockImplementation(async ({ source }) => info(source.includes(h) ? h : other, false));
    const cleanup = leaveNothing(h, `/t/${h}`, openedSince());
    await vi.waitFor(() => expect(torrentForget).toHaveBeenCalled());
    const { addTorrent } = await import('./session');
    const update = addTorrent(magnet(h), { player: false });
    await settle();
    const newer = addTorrent(magnet(other), { player: false });
    finish();
    await cleanup;
    await expect(update).resolves.toMatchObject({ info_hash: h });
    await newer;
  });
});

describe('openedSince', () => {
  it('sees only the opens after its mark', async () => {
    const [a, b] = [nextHash(), nextHash()];
    const { addTorrent } = await import('./session');
    vi.mocked(torrentAdd).mockResolvedValueOnce(info(a, false));
    await addTorrent(magnet(a), { player: false });
    const mark = openedSince();
    vi.mocked(torrentAdd).mockResolvedValueOnce(info(b, false));
    await addTorrent(magnet(b), { player: false });
    expect(mark.has(a)).toBe(false);
    expect(mark.has(b.toUpperCase())).toBe(true);
  });
});
