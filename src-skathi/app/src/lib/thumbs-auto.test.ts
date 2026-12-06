/**
 * Auto's first rest on a file: the exact request takes the place of the storyboard cell still on its
 * way (`reqSeq`), so when the host answers "off" the popup must not be left with no frame at all. And
 * the host is told what playback opened, which is not the decoded file for a torrent.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTO_OFF, TRANSIENT } from './exact-mode';

type Deferred = { resolve: (b: ArrayBuffer) => void };
const gets: { pos: number; exact: boolean; answer: Deferred }[] = [];
const asked: { path: string; source: string }[] = [];
let previewAnswer: () => Promise<number> = () => Promise.reject(new Error(AUTO_OFF));

vi.mock('$host/thumbs', async (orig) => ({
  ...(await orig<typeof import('$host/thumbs')>()),
  hasPreviewCore: () => true,
  thumbLayered: () => false,
  previewAsked: () => undefined,
  thumbStart: vi.fn(async () => undefined),
  thumbGet: vi.fn(
    (arg: { pos: number; exact: boolean }) =>
      new Promise<ArrayBuffer>((resolve) => gets.push({ pos: arg.pos, exact: arg.exact, answer: { resolve } })),
  ),
  previewFrame: vi.fn((arg: { path: string; source: string }) => {
    asked.push({ path: arg.path, source: arg.source });
    return previewAnswer();
  }),
}));

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  // A finished torrent: its file on disk, which is not what playback opened.
  torrentLocalPath: vi.fn(async () => ({ path: '/downloads/film.mkv', complete: true })),
}));

import { player } from './player.svelte';
import { maybeStartThumbs, requestThumb, resetThumbCache, thumbs } from './thumbs.svelte';

/// A cell's answer: the key, then the JPEG's bytes (any will do: the page only wraps them).
function cell(key: number): ArrayBuffer {
  const buf = new ArrayBuffer(16);
  new DataView(buf).setFloat64(0, key, true);
  return buf;
}

let n = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { devicePixelRatio: 2 });
  gets.length = 0;
  asked.length = 0;
  previewAnswer = () => Promise.reject(new Error(AUTO_OFF));
  thumbs.mode = 'auto';
  thumbs.src = null;
  // A file of its own each time: the module remembers a file Auto turned off.
  player.filePath = `/films/f${++n}.mkv`;
  player.duration = 100;
  resetThumbCache();
  maybeStartThumbs();
  // Past the moving cursor's throttle, so the first move asks for its cell at once. Each test's fake
  // clock starts again from 0 while the module keeps the last test's move: a second further each time.
  vi.advanceTimersByTime(1000 * n);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a rest in Auto', () => {
  it('keeps the storyboard cell when the host turns the exact frame off', async () => {
    requestThumb(10, () => 10);
    expect(gets.map((g) => g.exact)).toEqual([false]);
    // The cursor rests: the exact frame is asked while the cell is still on its way.
    await vi.advanceTimersByTimeAsync(70);
    expect(asked).toHaveLength(1);
    // The first cell lands after the exact request took its place, and is dropped as stale…
    gets[0].answer.resolve(cell(1));
    await vi.advanceTimersByTimeAsync(0);
    // …but the cell for the rest is asked again, and shown.
    expect(gets.map((g) => g.exact)).toEqual([false, false]);
    gets[1].answer.resolve(cell(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(thumbs.src).not.toBeNull();
  });

  it('does not ask again once the cursor has moved on', async () => {
    // The host answers "off" only after the cursor moved: the order is the test's, not the microtasks'.
    let off: () => void = () => undefined;
    previewAnswer = () => new Promise<number>((_, reject) => (off = () => reject(new Error(AUTO_OFF))));
    let at = 10;
    requestThumb(10, () => at);
    expect(gets.map((g) => g.exact)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(70);
    expect(asked).toHaveLength(1);
    at = 20;
    off();
    await vi.advanceTimersByTimeAsync(0);
    gets[0].answer.resolve(cell(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(gets).toHaveLength(1);
  });

  it('tells the host what playback opened along with the file it decodes', async () => {
    previewAnswer = () => Promise.resolve(10);
    requestThumb(10, () => 10);
    await vi.advanceTimersByTimeAsync(70);
    expect(asked).toEqual([{ path: player.filePath, source: player.filePath }]);
  });

  it('asks a finished torrent by its loopback address, and decodes its file on disk', async () => {
    previewAnswer = () => Promise.resolve(10);
    const url = `http://127.0.0.1:8765/t/${'ab'.repeat(20)}/0/film.mkv`;
    player.filePath = url;
    resetThumbCache();
    maybeStartThumbs();
    await vi.advanceTimersByTimeAsync(0);
    requestThumb(10, () => 10);
    await vi.advanceTimersByTimeAsync(70);
    expect(asked).toEqual([{ path: '/downloads/film.mkv', source: url }]);
  });
});

describe('a failure of the preview core', () => {
  async function twoRests() {
    let at = 10;
    requestThumb(10, () => at);
    await vi.advanceTimersByTimeAsync(70);
    for (const g of gets) g.answer.resolve(cell(1));
    await vi.advanceTimersByTimeAsync(1000);
    at = 30;
    requestThumb(30, () => at);
    await vi.advanceTimersByTimeAsync(70);
    // Every cell answered before the next test, which would otherwise find a rest still in flight: an
    // Auto rest the core failed waits for the cell it asks for again.
    for (const g of gets) g.answer.resolve(cell(1));
    await vi.advanceTimersByTimeAsync(10);
  }

  it('of one rest leaves the file to the core', async () => {
    previewAnswer = () => Promise.reject(new Error(`${TRANSIENT}the picture could not go up`));
    await twoRests();
    expect(asked).toHaveLength(2);
  });

  it('of the file leaves the file to the frame service', async () => {
    previewAnswer = () => Promise.reject(new Error('the preview core could not open this file'));
    await twoRests();
    expect(asked).toHaveLength(1);
  });
});
