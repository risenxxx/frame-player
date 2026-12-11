/**
 * The title bar's text after the file has opened: a link's title arrives from
 * yt-dlp seconds later, and the bar has to take it without sliding — and
 * without taking another file's name before that file's own slide.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async () => undefined),
}));

import { player } from './player.svelte';
import { followTitle, playlistReordered, slideTitle, title } from './title.svelte';

const LINK = 'https://www.youtube.com/watch?v=abc123';

function openLink() {
  player.filePath = LINK;
  player.filename = 'watch?v=abc123';
  // With nothing of its own yet, mpv answers the file name.
  player.mediaTitle = player.filename;
  slideTitle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16));
  title.barTitleText = '';
  title.barTitleOf = null;
  title.titleSlide = '';
  title.playlistStepped = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  player.filePath = null;
  player.filename = null;
  player.mediaTitle = null;
});

describe('followTitle', () => {
  it("takes the link's resolved title in place", () => {
    openLink();
    expect(title.barTitleText).toBe('watch');
    player.mediaTitle = 'A Real Video Name';
    followTitle();
    expect(title.barTitleText).toBe('A Real Video Name');
    expect(title.titleSlide).toBe('');
  });

  it("leaves another file's name to that file's slide", () => {
    openLink();
    player.filePath = '/media/Other.mkv';
    player.filename = 'Other.mkv';
    followTitle();
    expect(title.barTitleText).toBe('watch');
  });

  it('notices another file by its name alone, whichever event comes first', () => {
    openLink();
    player.filename = 'Other.mkv';
    followTitle();
    expect(title.barTitleText).toBe('watch');
  });

  it('waits for a playlist step to slide', () => {
    openLink();
    title.playlistStepped = true;
    player.mediaTitle = 'Next One';
    followTitle();
    expect(title.barTitleText).toBe('watch');
  });

  it('does not put the new name on the one sliding out', () => {
    openLink();
    title.playlistStepped = true;
    player.filePath = '/media/Next.mkv';
    player.filename = 'Next.mkv';
    player.mediaTitle = 'Next.mkv';
    slideTitle();
    expect(title.titleSlide).toBe('out-next');
    player.mediaTitle = 'Next Episode';
    followTitle();
    expect(title.barTitleText).toBe('watch');
    vi.advanceTimersByTime(260);
    expect(title.barTitleText).toBe('Next Episode');
    // The slide wrote the bar for the new file, so later titles follow it.
    player.mediaTitle = 'Next Episode (2024)';
    title.titleSlide = '';
    followTitle();
    expect(title.barTitleText).toBe('Next Episode (2024)');
  });

  it('writes nothing over the start screen', () => {
    openLink();
    title.barTitleText = '';
    player.mediaTitle = 'Late Title';
    followTitle();
    expect(title.barTitleText).toBe('');
  });
});

describe('playlistReordered', () => {
  it('lets the bar follow again after the playing entry moved in the queue', () => {
    openLink();
    title.playlistStepped = true;
    playlistReordered();
    expect(title.playlistStepped).toBe(false);
    player.mediaTitle = 'A Real Video Name';
    followTitle();
    expect(title.barTitleText).toBe('A Real Video Name');
  });

  it('leaves a real step its slide', () => {
    openLink();
    title.playlistStepped = true;
    player.filePath = '/media/Next.mkv';
    player.filename = 'Next.mkv';
    playlistReordered();
    expect(title.playlistStepped).toBe(true);
  });
});
