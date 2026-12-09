/**
 * The torrent mpv leaves for another torrent's file is let go of — the page
 * already holds the new one, so `releaseTorrent` would not reach it, and a
 * torrent nobody released keeps the host's session up for good.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentRelease: vi.fn(async () => undefined),
}));

import { torrentRelease } from '$host/torrents';

import { releaseLeftBehind } from './session';
import { type TorrentInfo, torrent } from './state.svelte';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const held = (hash: string) => ({ info_hash: hash, name: null, files: [], trackers: [] }) as TorrentInfo;

beforeEach(() => {
  vi.mocked(torrentRelease).mockClear();
  torrent.info = null;
});

describe('releaseLeftBehind', () => {
  it('releases the torrent mpv left when the page holds another', () => {
    torrent.info = held(B);
    releaseLeftBehind(A, null);
    releaseLeftBehind(A, B);
    expect(torrentRelease).toHaveBeenCalledTimes(2);
    expect(torrentRelease).toHaveBeenCalledWith({ infoHash: A });
  });

  it('keeps the torrent the page still holds, and the next file of the same one', () => {
    torrent.info = held(A);
    // Back to the start screen, or a local file over it: the page's own release (with its grace) decides.
    releaseLeftBehind(A, null);
    // The next episode of the same season.
    torrent.info = held(B);
    releaseLeftBehind(B, B);
    // Nothing was playing a torrent.
    releaseLeftBehind(null, B);
    expect(torrentRelease).not.toHaveBeenCalled();
  });

  it('releases a torrent the page already let go of', () => {
    // `backToStart` clears `torrent.info` before mpv's path goes: a second release is a no-op on the host.
    releaseLeftBehind(A, null);
    expect(torrentRelease).toHaveBeenCalledWith({ infoHash: A });
  });
});
