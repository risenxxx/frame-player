/**
 * The holds the page keeps on the host's torrents: a torrent nothing on the
 * page wants any more is let go of after a grace — the one mpv left for another
 * torrent's file, a dismissed picker's, a superseded resolve's — and a release
 * carries the number its add answered, so a late one cannot let go of a reopen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentAdd: vi.fn(),
  torrentRelease: vi.fn(async () => undefined),
}));

import { torrentAdd, torrentRelease } from '$host/torrents';

import { ORPHAN_GRACE_MS, addTorrent, reconcileHolds, releaseTorrent } from './session';
import { torrent } from './state.svelte';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
let nextHold = 0;

/// An add the host answers with a fresh hold, as `torrent_add` does.
async function add(hash: string) {
  nextHold += 1;
  vi.mocked(torrentAdd).mockResolvedValueOnce({ info_hash: hash, name: null, files: [], trackers: [], hold: nextHold });
  return addTorrent(`magnet:?xt=urn:btih:${hash}`);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.mocked(torrentRelease).mockClear();
  // Whatever an earlier test left held goes now, out of this test's counts.
  reconcileHolds(new Set());
  await vi.advanceTimersByTimeAsync(ORPHAN_GRACE_MS);
  vi.mocked(torrentRelease).mockClear();
  torrent.info = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('reconcileHolds', () => {
  it('lets go of a torrent nothing wants after the grace, with its hold', async () => {
    const a = await add(A);
    const b = await add(B);
    // mpv still plays A's file while the page follows B.
    reconcileHolds(new Set([A, B]));
    // mpv left A for B's file (or A's picker was dismissed and B opened).
    reconcileHolds(new Set([B]));
    await vi.advanceTimersByTimeAsync(ORPHAN_GRACE_MS - 1);
    expect(torrentRelease).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(torrentRelease).toHaveBeenCalledTimes(1);
    expect(torrentRelease).toHaveBeenCalledWith({ infoHash: A, hold: a.hold });
    expect(b.hold).not.toBe(a.hold);
  });

  it('keeps a torrent wanted again before the grace ends', async () => {
    await add(A);
    // A newer resolve overwrote `torrent.info` while A's file was loading…
    reconcileHolds(new Set([B]));
    await vi.advanceTimersByTimeAsync(ORPHAN_GRACE_MS / 2);
    // …and then mpv's path became A's.
    reconcileHolds(new Set([A, B]));
    await vi.advanceTimersByTimeAsync(ORPHAN_GRACE_MS * 2);
    expect(torrentRelease).not.toHaveBeenCalled();
  });

  it('releases a reopen under its own hold, and only once', async () => {
    const first = await add(A);
    const again = await add(A);
    await releaseTorrent();
    expect(torrentRelease).toHaveBeenCalledWith({ infoHash: A, hold: again.hold });
    expect(again.hold).not.toBe(first.hold);
    // Nothing is left to let go of afterwards.
    reconcileHolds(new Set());
    await vi.advanceTimersByTimeAsync(ORPHAN_GRACE_MS);
    expect(torrentRelease).toHaveBeenCalledTimes(1);
  });
});
