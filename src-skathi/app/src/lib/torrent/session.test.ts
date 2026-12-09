/**
 * What the page has open is told to the host whole (`keepTorrents`), and only
 * when it changes: a torrent joins at once and leaves after a grace that a
 * return within it cancels; a resolve overtaken by a newer one does not become the
 * torrent the page follows, so it is not kept open by being there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentAdd: vi.fn(),
  torrentKeep: vi.fn(async () => undefined),
}));

import { torrentAdd, torrentKeep } from '$host/torrents';

import { addTorrent, KEEP_GRACE_MS, keepTorrents } from './session';
import { type TorrentInfo, torrent } from './state.svelte';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const info = (hash: string): TorrentInfo => ({ info_hash: hash, name: null, files: [], trackers: [] });

beforeEach(() => {
  vi.useFakeTimers();
  // Back to an empty set, so every test starts from one.
  keepTorrents(new Set(['reset']));
  keepTorrents(new Set());
  vi.runAllTimers();
  vi.useRealTimers();
  vi.mocked(torrentKeep).mockClear();
  torrent.info = null;
});

describe('keepTorrents', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('always sends the first report, even an empty one', async () => {
    // A fresh page (a reload): the host may still hold the last page's set.
    vi.resetModules();
    const fresh = await import('./session');
    fresh.keepTorrents(new Set());
    expect(torrentKeep).toHaveBeenCalledWith({ infoHashes: [], playing: null });
  });

  it('sends the whole set, and only when it changes', () => {
    keepTorrents(new Set([B, A]));
    keepTorrents(new Set([A, B]));
    expect(torrentKeep).toHaveBeenCalledTimes(1);
    expect(torrentKeep).toHaveBeenCalledWith({ infoHashes: [A, B], playing: null });
    keepTorrents(new Set());
    vi.advanceTimersByTime(KEEP_GRACE_MS);
    expect(torrentKeep).toHaveBeenLastCalledWith({ infoHashes: [], playing: null });
    // The file mpv plays is part of what is said: the same set with it named,
    // or with another file of the same torrent, is a change, said once.
    keepTorrents(new Set([A]), { infoHash: A, index: 1 });
    keepTorrents(new Set([A]), { infoHash: A, index: 1 });
    keepTorrents(new Set([A]), { infoHash: A, index: 2 });
    expect(torrentKeep).toHaveBeenCalledTimes(4);
    expect(torrentKeep).toHaveBeenNthCalledWith(3, { infoHashes: [A], playing: { infoHash: A, index: 1 } });
    expect(torrentKeep).toHaveBeenLastCalledWith({ infoHashes: [A], playing: { infoHash: A, index: 2 } });
  });

  it('says what joins at once and lets what leaves go only after a grace', () => {
    keepTorrents(new Set([A]), { infoHash: A, index: 1 });
    vi.mocked(torrentKeep).mockClear();
    // Between two files of a season mpv has none: the torrent stays in what is
    // said, and comes back within the grace as if it never left.
    keepTorrents(new Set());
    expect(torrentKeep).toHaveBeenLastCalledWith({ infoHashes: [A], playing: null });
    vi.advanceTimersByTime(KEEP_GRACE_MS - 1);
    keepTorrents(new Set([A]), { infoHash: A, index: 2 });
    expect(torrentKeep).toHaveBeenLastCalledWith({ infoHashes: [A], playing: { infoHash: A, index: 2 } });
    vi.advanceTimersByTime(KEEP_GRACE_MS * 2);
    expect(torrentKeep).toHaveBeenCalledTimes(2);
    // A leaves and B joins within the grace: B is said at once, beside A, and
    // A goes once the grace is over.
    keepTorrents(new Set([B]), { infoHash: B, index: 0 });
    expect(torrentKeep).toHaveBeenLastCalledWith({ infoHashes: [A, B], playing: { infoHash: B, index: 0 } });
    vi.advanceTimersByTime(KEEP_GRACE_MS);
    expect(torrentKeep).toHaveBeenLastCalledWith({ infoHashes: [B], playing: { infoHash: B, index: 0 } });
    expect(torrentKeep).toHaveBeenCalledTimes(4);
  });
});

describe('addTorrent', () => {
  it('lets only the newest resolve become the torrent the page follows', async () => {
    let finishA!: (v: TorrentInfo) => void;
    vi.mocked(torrentAdd)
      .mockImplementationOnce(() => new Promise((resolve) => (finishA = resolve as (v: TorrentInfo) => void)))
      .mockResolvedValueOnce(info(B));
    const first = addTorrent(`magnet:?xt=urn:btih:${A}`);
    // Let the first add reach the host before the second begins.
    await vi.waitFor(() => expect(torrentAdd).toHaveBeenCalledTimes(1));
    await addTorrent(`magnet:?xt=urn:btih:${B}`);
    expect(torrent.info?.info_hash).toBe(B);
    // A finishes after B began: its caller gets it, `torrent.info` stays B.
    finishA(info(A));
    expect((await first).info_hash).toBe(A);
    expect(torrent.info?.info_hash).toBe(B);
  });
});
