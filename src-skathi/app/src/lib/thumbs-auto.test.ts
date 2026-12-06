/**
 * Auto's first rest on a file: the exact request takes the place of the storyboard cell still on its
 * way (`reqSeq`), so when the host answers "off" the popup must not be left with no frame at all. And
 * the host is told what playback opened, which is not the decoded file for a torrent.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTO_OFF } from './exact-mode';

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
  // Past the moving cursor's throttle, so the first move asks for its cell at once.
  vi.advanceTimersByTime(1000);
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
    let at = 10;
    requestThumb(10, () => at);
    await vi.advanceTimersByTimeAsync(70);
    at = 20;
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
});
