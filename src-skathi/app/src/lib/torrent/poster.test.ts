/**
 * A torrent's poster is taken once per file per run — and again once the
 * history has deleted it with its entry, or a seek back before the start floor
 * leaves the episode without a picture for the rest of the run.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/thumbs', async (orig) => ({
  ...(await orig<typeof import('$host/thumbs')>()),
  posterCapture: vi.fn(async () => true),
  forgetPoster: vi.fn(async () => undefined),
}));

import { forgetPoster, posterCapture } from '$host/thumbs';

import { history, persistPosition } from '../history.svelte';
import { captureTorrentPoster } from './poster';
import { torrent } from './state.svelte';

const HASH = 'a'.repeat(40);
const URL_ = `http://127.0.0.1:5000/t/${HASH}/0/ep.mkv`;
const ID = `torrent:${HASH}/0`;

beforeEach(() => {
  localStorage.clear();
  vi.mocked(posterCapture).mockClear();
  history.prefs = { enabled: true, excluded: [] };
  torrent.buffered = [[0, 0.5]];
});

describe('captureTorrentPoster', () => {
  it('takes one poster per file, and another once the history drops the entry', async () => {
    persistPosition(URL_, 600, 2400);
    await captureTorrentPoster(ID, '/data/ep.mkv', 2400);
    await captureTorrentPoster(ID, '/data/ep.mkv', 2400);
    expect(posterCapture).toHaveBeenCalledTimes(1);
    // A seek back before the start floor: the entry and its poster go.
    persistPosition(URL_, 5, 2400);
    expect(forgetPoster).toHaveBeenCalledWith({ id: ID });
    await captureTorrentPoster(ID, '/data/ep.mkv', 2400);
    expect(posterCapture).toHaveBeenCalledTimes(2);
  });
});
