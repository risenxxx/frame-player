/**
 * The window keeping the picture's shape, against a window with the stricter
 * of the two platforms' manners: it clamps a size under its minimum and says
 * nothing (Win32; macOS takes the size as given), and grows to meet a minimum
 * it is under, as tao makes it on both.
 *
 * Everything here is a way for "match video aspect ratio" to be on over a
 * window that does not match — which is what the setting was turned off for,
 * and none of it shows with one ordinary film on a large screen.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeWindow {
  w: number;
  h: number;
  x: number;
  y: number;
  min: { w: number; h: number };
  dpr: number;
  fullscreen: boolean;
  maximized: boolean;
  work: { w: number; h: number };
  /** What the frame has around the content (Windows: the invisible resize border); `w`, `h` are the content's. */
  border: { w: number; h: number };
}

const win: FakeWindow = {
  w: 1100,
  h: 660,
  x: 100,
  y: 100,
  min: { w: 480, h: 320 },
  dpr: 1,
  fullscreen: false,
  maximized: false,
  work: { w: 1728, h: 1000 },
  border: { w: 0, h: 0 },
};

/// What the platform was told, in the order it was told.
const calls: string[] = [];
let locked: { width: number; height: number } | null = null;

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async () => undefined),
}));

/// Whether the platform can move a frame as one thing. Off, the two calls of
/// the window API are what is left.
let canGlide = true;
/// How long the last glide was asked to take.
let glided: number | null = null;
/// What the shell was being told while the window was in the air.
let saidWhileMoving: boolean | null = null;
/// What the window does a moment after it is told to leave fullscreen: AppKit's animation ends at the
/// frame it had, after the call has returned.
let fsExit: (() => void) | null = null;

vi.mock('$host/fullscreen', async (orig) => ({
  ...(await orig<typeof import('$host/fullscreen')>()),
  transitionSettled: vi.fn(async () => {
    fsExit?.();
    fsExit = null;
  }),
  fsOwnsSize: () => false,
}));

/// The order the frame and the panel's swap were asked for in (the mini player's way in and out).
const order: string[] = [];
/// How long ago a menu's window closed (`popupClosedAgo`).
let menuClosedAgo = Infinity;
vi.mock('$host/popup-menu', async (orig) => ({
  ...(await orig<typeof import('$host/popup-menu')>()),
  popupClosedAgo: () => menuClosedAgo,
}));

vi.mock('$host/window', async (orig) => {
  const real = await orig<typeof import('$host/window')>();
  return {
    ...real,
    windowFrameGlide: vi.fn(async (args: { x: number; y: number; width: number; height: number; ms: number }) => {
      if (!canGlide) return false;
      // The refusal is silent: the size is clamped and the call succeeds.
      // A glide is the frame's.
      win.w = Math.max(args.width - win.border.w, win.min.w);
      win.h = Math.max(args.height - win.border.h, win.min.h);
      win.x = args.x;
      win.y = args.y;
      glided = args.ms;
      saidWhileMoving = shapeState.gliding;
      order.push('frame');
      calls.push(`size ${win.w}x${win.h}`);
      return true;
    }),
    windowShapeLock: vi.fn(async (args: { width: number; height: number }) => {
      locked = args.width > 0 && args.height > 0 ? { width: args.width, height: args.height } : null;
      calls.push(locked ? `lock ${args.width}x${args.height}` : 'unlock');
    }),
    windowFloatOverFullscreen: vi.fn(async (arg: { on: boolean }) => {
      order.push(`spaces ${arg.on ? 'on' : 'off'}`);
    }),
    windowPinchMode: vi.fn(async () => undefined),
    syncWindowMenu: vi.fn(async () => undefined),
    mainWindow: {
      isFullscreen: async () => win.fullscreen,
      isMaximized: async () => win.maximized,
      scaleFactor: async () => win.dpr,
      outerSize: async () => ({ width: win.w + win.border.w, height: win.h + win.border.h }),
      innerSize: async () => ({ width: win.w, height: win.h }),
      outerPosition: async () => ({ x: win.x, y: win.y }),
      setMinSize: async (s: { unit: string; width: number; height: number }) => {
        const k = s.unit === 'logical' ? win.dpr : 1;
        win.min = { w: s.width * k, h: s.height * k };
        // As the system does: a window under its new minimum is grown to it.
        win.w = Math.max(win.w, win.min.w);
        win.h = Math.max(win.h, win.min.h);
        calls.push(`min ${s.width}x${s.height}`);
      },
      setSize: async (s: { width: number; height: number }) => {
        win.w = Math.max(s.width, win.min.w);
        win.h = Math.max(s.height, win.min.h);
        calls.push(`size ${win.w}x${win.h}`);
      },
      setPosition: async (p: { x: number; y: number }) => {
        win.x = p.x;
        win.y = p.y;
      },
      setAlwaysOnTop: async (on: boolean) => {
        order.push(`top ${on ? 'on' : 'off'}`);
      },
      setFullscreen: async (on: boolean) => {
        win.fullscreen = on;
        if (on) fsExit = null;
      },
    },
    currentMonitor: async () => ({
      workArea: { position: { x: 0, y: 0 }, size: { width: win.work.w, height: win.work.h } },
    }),
  };
});

import { player } from './player.svelte';
import {
  fitWindowToVideo,
  initWindowShape,
  loadWindowPrefs,
  mini,
  scheduleShape,
  shapeState,
  setWindowFit,
  toggleMini,
  windowFit,
  windowPrefs,
} from './window-prefs.svelte';

const page = { owned: false, resting: false };
/// What the window said about the picture having its window, in order.
const settled: number[] = [];

/// What the standing effect does on any change: the tests are compiled the way
/// a server build is, where an effect is not code at all.
function changed() {
  scheduleShape();
}

/// A change, its debounce and the round trips behind it.
async function settle(ms = 200) {
  changed();
  await vi.advanceTimersByTimeAsync(ms);
}

/// A file whose picture has reached the VO: the decoder and the VO agree.
function show(path: string, w: number, h: number, rotate = 0) {
  player.filename = path.split('/').pop() ?? null;
  player.filePath = path;
  player.videoW = w;
  player.videoH = h;
  player.voRotate = rotate;
  decode(w, h, rotate);
}

/// The decoder's word alone — what a file says before its first frame has
/// reached the VO, which goes on reporting whatever it painted last.
function decode(w: number, h: number, rotate = 0) {
  player.sourceTransfer = w > 0 ? 'bt.1886' : null;
  player.decoded = { w, h, dw: w, dh: h, rotate };
}

const ratio = () => win.w / win.h;
const center = () => ({ x: win.x + win.w / 2, y: win.y + win.h / 2 });

beforeEach(async () => {
  vi.useFakeTimers();
  Object.assign(win, {
    w: 1100,
    h: 660,
    x: 100,
    y: 100,
    min: { w: 480, h: 320 },
    dpr: 1,
    fullscreen: false,
    maximized: false,
    work: { w: 1728, h: 1000 },
    border: { w: 0, h: 0 },
  });
  page.owned = false;
  page.resting = false;
  canGlide = true;
  glided = null;
  windowPrefs.fitToVideo = true;
  windowPrefs.videoSize = false;
  show('/nothing', 0, 0);
  player.filename = null;
  player.filePath = null;
  initWindowShape({
    sizeOwned: () => page.owned,
    resting: () => page.resting,
    settled: (ms) => settled.push(ms),
  });
  // The start screen for a moment, which is what empties the record of the
  // last fit — module state that would otherwise run on into the next test.
  page.resting = true;
  await settle();
  page.resting = false;
  await settle();
  calls.length = 0;
  settled.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('the window follows the picture', () => {
  it('takes its shape when a file opens and is held to it', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(locked).toEqual({ width: 1920, height: 1080 });
    // The minimum is a size of the shape, or the ratio takes the window under it.
    expect(win.min).toEqual({ w: 569, h: 320 });
  });

  it('keeps the area it had', async () => {
    show('/a.mkv', 1440, 1080);
    await settle();
    expect(Math.abs(win.w * win.h - 1100 * 660)).toBeLessThan(2000);
  });

  it('waits for the whole shape rather than fitting half of one', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    calls.length = 0;
    // The properties of the next file, one event each.
    player.decoded.dw = 1080;
    changed();
    await vi.advanceTimersByTimeAsync(5);
    player.decoded.dh = 1920;
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toHaveLength(1);
    expect(ratio()).toBeCloseTo(9 / 16, 2);
  });

  it('stands an upright clip up', async () => {
    // What mpv reports for a phone clip: the size before the turn.
    show('/phone.mov', 1920, 1080, 270);
    await settle();
    expect(ratio()).toBeCloseTo(9 / 16, 2);
    expect(locked).toEqual({ width: 1080, height: 1920 });
  });

  it('gives a film its shape back after an upright clip', async () => {
    show('/phone.mov', 1080, 1920);
    await settle();
    expect(win.min).toEqual({ w: 480, h: 853 });
    show('/film.mkv', 1920, 1080);
    await settle();
    // Under the clip's minimum this size is clamped, without a word.
    expect(ratio()).toBeCloseTo(16 / 9, 2);
  });

  it('lets go of the old shape before the window moves to the new one', async () => {
    show('/old.mkv', 1440, 1080);
    await settle();
    expect(locked).toEqual({ width: 1440, height: 1080 });
    calls.length = 0;
    show('/film.mkv', 1920, 804);
    await settle();
    // Held to 4:3 through the move, the window answers it at 4:3.
    const order = calls.filter((c) => c === 'unlock' || c.startsWith('size') || c.startsWith('lock'));
    expect(order[0]).toBe('unlock');
    expect(order[1]).toMatch(/^size /);
    expect(order[order.length - 1]).toBe('lock 1920x804');
    expect(order.filter((c) => c === 'unlock')).toHaveLength(1);
  });

  it('does not lose area to a clip the screen had to shrink', async () => {
    win.work = { w: 1440, h: 900 };
    show('/film.mkv', 1920, 1080);
    await settle();
    const before = win.w * win.h;
    show('/phone.mov', 1080, 1920);
    await settle();
    expect(win.w * win.h).toBeLessThan(before * 0.75);
    show('/film2.mkv', 1920, 1080);
    await settle();
    expect(Math.abs(win.w * win.h - before)).toBeLessThan(2000);
  });

  it('takes a size chosen by hand as the new one', async () => {
    show('/film.mkv', 1920, 1080);
    await settle();
    // Dragged, under the constraint.
    win.w = 800;
    win.h = 450;
    show('/old.avi', 1440, 1080);
    await settle();
    expect(Math.abs(win.w * win.h - 800 * 450)).toBeLessThan(2000);
  });

  it('leaves the next episode at the size the last one was given', async () => {
    show('/e01.mkv', 1920, 1080);
    await settle();
    win.w = 800;
    win.h = 450;
    calls.length = 0;
    show('/e02.mkv', 1920, 1080);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });

  it('keeps hold while the picture is momentarily unavailable', async () => {
    show('/torrent.mkv', 1920, 1080);
    await settle();
    calls.length = 0;
    // The VO reconfiguring: mpv reports both as unavailable.
    player.videoW = 0;
    player.videoH = 0;
    decode(0, 0);
    await settle();
    expect(calls).toEqual([]);
    expect(locked).toEqual({ width: 1920, height: 1080 });
  });

  it('does not hand a film`s window to the audio file after it', async () => {
    show('/film.mkv', 1920, 1080);
    await settle();
    show('/album.flac', 0, 0);
    await settle();
    expect(locked).toBeNull();
    expect(win.min).toEqual({ w: 480, h: 320 });
  });

  it('does not take the field the VO paints black for a picture', async () => {
    // What mpv reports for a file with no picture, and for every file until
    // its first frame: the size of `force-window`'s own field.
    show('/album.flac', 960, 540);
    decode(0, 0);
    await settle();
    expect(calls).toEqual([]);
    expect(locked).toBeNull();
  });

  it('does not take that field for the film the decoder has already reported', async () => {
    // A file resumed mid-way: the decoder throws frames away up to the
    // position and has reported the film, while the VO still paints its field
    // (measured: 160 ms apart at `start=30`).
    show('/album.flac', 960, 540);
    decode(0, 0);
    await settle();
    player.filePath = '/film.mp4';
    decode(1920, 1200);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 10, 2);
    calls.length = 0;
    // The VO catches up.
    player.videoW = 1920;
    player.videoH = 1200;
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });

  it('takes the shape of the crop, which only the VO applies', async () => {
    show('/film.mkv', 1920, 1080);
    player.videoCrop = '1920x800+0+140';
    await settle();
    expect(ratio()).toBeCloseTo(1920 / 800, 2);
    player.videoCrop = '';
  });

  it('crops an anamorphic frame in display units', async () => {
    show('/dvd.mkv', 720, 576);
    player.decoded = { w: 720, h: 576, dw: 1024, dh: 576, rotate: 0 };
    player.videoCrop = '720x432+0+72';
    await settle();
    expect(ratio()).toBeCloseTo(1024 / 432, 2);
    player.videoCrop = '';
  });

  it('takes the VO`s word for a crop it cannot read', async () => {
    // mpv.conf may say `video-crop=50%x50%`; mpv applies it, this cannot.
    show('/film.mkv', 1920, 1080);
    player.videoCrop = '50%x100%';
    player.videoW = 960;
    await settle();
    expect(ratio()).toBeCloseTo(960 / 1080, 2);
    player.videoCrop = '';
  });
});

describe('how the window gets there', () => {
  it('changes shape around its own center', async () => {
    Object.assign(win, { x: 300, y: 150, w: 1200, h: 600 });
    const before = center();
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(1, 2);
    expect(Math.abs(center().x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(center().y - before.y)).toBeLessThanOrEqual(1);
  });

  it('gives way to the screen`s edge', async () => {
    // Close to the top: the square would reach above the work area.
    Object.assign(win, { x: 300, y: 30, w: 1200, h: 600 });
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(win.y).toBe(24);
    expect(Math.abs(center().x - 900)).toBeLessThanOrEqual(1);
  });

  it('takes its time, as one frame', async () => {
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(glided).toBeGreaterThan(0);
    // One change, not a size and then a position.
    expect(calls.filter((c) => c.startsWith('size'))).toHaveLength(1);
  });

  it('says so for as long as the window is in the air, and no longer', async () => {
    expect(shapeState.gliding).toBe(false);
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(saidWhileMoving).toBe(true);
    expect(shapeState.gliding).toBe(false);
  });

  it('still arrives where the frame cannot be moved as one', async () => {
    canGlide = false;
    Object.assign(win, { x: 300, y: 150, w: 1200, h: 600 });
    const before = center();
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(1, 2);
    expect(Math.abs(center().x - before.x)).toBeLessThanOrEqual(1);
    expect(locked).toEqual({ width: 1080, height: 1080 });
  });
});

describe('saying when the picture has its window', () => {
  it('says how long the way there takes, when it starts', async () => {
    show('/clip.mp4', 1080, 1080);
    await settle();
    expect(settled).toHaveLength(1);
    expect(settled[0]).toBeGreaterThan(0);
  });

  it('says so at once where the window does not move', async () => {
    show('/e01.mkv', 1920, 1080);
    await settle();
    settled.length = 0;
    show('/e02.mkv', 1920, 1080);
    await settle();
    expect(settled).toEqual([0]);
  });

  it('says so with the setting off, where a picture is in its window by existing', async () => {
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    settled.length = 0;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(settled).toEqual([0]);
  });

  it('says so in fullscreen, where no fit is coming', async () => {
    page.owned = true;
    win.fullscreen = true;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(settled).toEqual([0]);
  });

  it('says nothing for a file with no picture', async () => {
    show('/album.flac', 960, 540);
    decode(0, 0);
    await settle();
    expect(settled).toEqual([]);
  });

  it('says nothing on the start screen', async () => {
    show('/a.mkv', 1920, 1080);
    page.resting = true;
    await settle();
    expect(settled).toEqual([]);
  });

  it('keeps the sizes in the menu to themselves', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    settled.length = 0;
    await fitWindowToVideo(0.5);
    expect(settled).toEqual([]);
  });
});

describe('modes that own the size', () => {
  it('fits on the way out of fullscreen what changed inside it', async () => {
    show('/e01.mkv', 1920, 1080);
    await settle();
    const windowed = { w: win.w, h: win.h };
    page.owned = true;
    win.fullscreen = true;
    await settle();
    show('/e02.mkv', 1440, 1080);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual(windowed);

    // The mirror flips first and the system's answer follows the animation.
    page.owned = false;
    await settle(300);
    expect({ w: win.w, h: win.h }).toEqual(windowed);
    win.fullscreen = false;
    await settle(600);
    expect(ratio()).toBeCloseTo(4 / 3, 2);
  });

  it('stands down while maximized', async () => {
    page.owned = true;
    win.maximized = true;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(calls.filter((c) => c.startsWith('size'))).toEqual([]);
  });
});

describe('a size picked in the mini player', () => {
  // The mode owns the size, so a fit stood down and the click did nothing (#70).
  // The mode is module state: one left on would stand down every fit after it.
  afterEach(async () => {
    if (mini.on) await toggleMini();
  });

  it('leaves the mode for one of the sizes in the menu', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    await toggleMini();
    expect(mini.on).toBe(true);
    await fitWindowToVideo(1);
    expect(mini.on).toBe(false);
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('leaves the mode for "video size", picked again or for the first time', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    for (const from of ['size', 'shape'] as const) {
      setWindowFit(from);
      await settle();
      await toggleMini();
      setWindowFit('size');
      await settle();
      expect(mini.on).toBe(false);
      expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
    }
  });
});

describe('the way back from the mini player', () => {
  // Windows at 150 %: the frame is the content plus the invisible resize border, and `setSize` is the
  // content's. Setting the frame's size with it grew the window by the border at every way back
  // (1920x1080, 1942x1092, 1964x1105). By the frame where it can be set, by the content where not.
  it.each([true, false])('comes back to the size it left, to the pixel, round trip after round trip (frame %s)', async (frame) => {
    canGlide = frame;
    win.dpr = 1.5;
    win.border = { w: 22, h: 12 };
    win.min = { w: 720, h: 480 };
    Object.assign(win, { w: 1920, h: 1080, x: 300, y: 200 });
    win.work = { w: 3840, h: 2080 };
    for (let i = 0; i < 10; i++) {
      await toggleMini();
      expect(mini.on).toBe(true);
      await toggleMini();
      expect(mini.on).toBe(false);
      expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1920, h: 1080, x: 300, y: 200 });
    }
  });
});

describe('where the shape cannot be had', () => {
  it('lets the window go rather than hold it to a size off the screen', async () => {
    // A 13-inch laptop: 9:16 needs 853 and 757 is what there is.
    win.work = { w: 1440, h: 805 };
    show('/phone.mov', 1080, 1920);
    await settle();
    expect(locked).toBeNull();
    expect(win.min).toEqual({ w: 480, h: 320 });
    expect(win.h).toBeLessThanOrEqual(757);
  });

  it('counts the minimum in the screen`s own pixels', async () => {
    win.dpr = 2;
    Object.assign(win, { w: 2200, h: 1320, min: { w: 960, h: 640 }, work: { w: 3456, h: 2000 } });
    show('/a.mkv', 640, 360);
    await settle();
    await fitWindowToVideo(0.5);
    // 320x180 asked for; the floor of 16:9 is 569x320 logical.
    expect({ w: win.w, h: win.h }).toEqual({ w: 1138, h: 640 });
  });
});

describe('the setting and the start screen', () => {
  it('lets the window go when turned off, and fits it again when turned on', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    expect(locked).toBeNull();
    expect(win.min).toEqual({ w: 480, h: 320 });

    // Free now, and dragged into a shape the picture does not have.
    win.w = 700;
    win.h = 700;
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(locked).toEqual({ width: 1920, height: 1080 });
  });

  it('does nothing at all while off', async () => {
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    calls.length = 0;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(calls).toEqual([]);
  });

  it('still offers the sizes in the menu while off, in the picture`s shape', async () => {
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    show('/a.mkv', 1280, 720);
    await settle();
    await fitWindowToVideo(1);
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
    expect(locked).toBeNull();
  });

  it('fits the same shape again after the start screen', async () => {
    show('/a.mkv', 1920, 1080);
    await settle();
    page.resting = true;
    player.filename = null;
    player.filePath = null;
    player.videoW = 0;
    player.videoH = 0;
    await settle();
    expect(locked).toBeNull();

    // Nobody's window there, and it was made tall for the list.
    win.w = 600;
    win.h = 900;
    page.resting = false;
    show('/a.mkv', 1920, 1080);
    await settle();
    expect(ratio()).toBeCloseTo(16 / 9, 2);
  });
});

describe('open at video size', () => {
  beforeEach(() => {
    windowPrefs.videoSize = true;
  });

  it('opens a picture at its own size', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('shrinks a picture larger than the screen into it, in its shape', async () => {
    show('/4k.mkv', 3840, 2160);
    await settle();
    // The work area less the margin on each side: 1680 across is the limit.
    expect(win.w).toBe(1680);
    expect(ratio()).toBeCloseTo(16 / 9, 2);
    expect(win.x).toBeGreaterThanOrEqual(24);
  });

  it('follows the size from one file to the next, not only the shape', async () => {
    show('/4k.mkv', 3840, 2160);
    await settle();
    show('/small.mkv', 960, 540);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 960, h: 540 });
  });

  it('leaves a size chosen during one episode to the next one of the same size', async () => {
    show('/e1.mkv', 1280, 720);
    await settle();
    win.w = 1600;
    win.h = 900;
    show('/e2.mkv', 1280, 720);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1600, h: 900 });
  });

  it('gives a video pixel one device pixel on Windows, whatever the scaling', async () => {
    // What was reported: a 4K screen at 175 %, and the window 1.75 times mpv's.
    win.dpr = 1.75;
    Object.assign(win, { w: 2200, h: 1320, min: { w: 840, h: 560 }, work: { w: 3840, h: 2088 } });
    show('/a.mkv', 1280, 688);
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 688 });
  });

  it('holds the picture`s shape at its own size, as the aspect choice does', async () => {
    show('/a.mkv', 1280, 720);
    await settle();
    expect(locked).toEqual({ width: 1280, height: 720 });
  });

  it('fits the picture on screen when chosen, and keeps that window going back to the shape', async () => {
    setWindowFit('shape');
    show('/a.mkv', 1280, 720);
    await settle();
    expect(win.w).not.toBe(1280);
    setWindowFit('size');
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
    setWindowFit('shape');
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('goes back to the picture`s size when chosen again after a resize by hand', async () => {
    setWindowFit('size');
    show('/a.mkv', 1280, 720);
    await settle();
    win.w = 1600;
    win.h = 900;
    setWindowFit('size');
    await settle();
    expect({ w: win.w, h: win.h }).toEqual({ w: 1280, h: 720 });
  });

  it('is one choice of three, never sized and then let go', () => {
    setWindowFit('free');
    expect(windowPrefs.videoSize).toBe(false);
    expect(windowFit()).toBe('free');
  });

  it('writes the choice so that it is read back', async () => {
    setWindowFit('shape');
    setWindowFit('size');
    windowPrefs.videoSize = false;
    loadWindowPrefs();
    expect(windowFit()).toBe('size');
  });

  it('does not read a size without the shape under it', () => {
    localStorage.setItem('frameplayer.window', JSON.stringify({ v: 3, fitToVideo: false, videoSize: true }));
    loadWindowPrefs();
    expect(windowFit()).toBe('free');
  });
});

describe('what is read from a saved payload', () => {
  const KEY = 'frameplayer.window';

  it('is on where nothing was saved', () => {
    windowPrefs.fitToVideo = true;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(true);
  });

  it('does not take an "off" that was only the default of its day', () => {
    localStorage.setItem(KEY, JSON.stringify({ v: 2, remember: true, fitToVideo: false, autoHide: 'never' }));
    windowPrefs.fitToVideo = true;
    windowPrefs.remember = false;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(true);
    // The rest of that payload is still somebody's choice.
    expect(windowPrefs.remember).toBe(true);
    expect(windowPrefs.autoHide).toBe('never');
  });

  it('takes one that was chosen', () => {
    localStorage.setItem(KEY, JSON.stringify({ v: 3, fitToVideo: false }));
    windowPrefs.fitToVideo = true;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(false);
  });

  it('writes the choice so that it is read back', async () => {
    windowPrefs.fitToVideo = true;
    setWindowFit(windowFit() === 'free' ? 'shape' : 'free');
    await settle();
    windowPrefs.fitToVideo = true;
    loadWindowPrefs();
    expect(windowPrefs.fitToVideo).toBe(false);
  });
});

describe('the mini player and the window it came from', () => {
  afterEach(async () => {
    if (mini.on) await toggleMini();
    windowPrefs.miniSize = null;
  });

  it('comes back to the window that was there before fullscreen, not to the screen', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1728, h: 1000, x: 0, y: 0, fullscreen: true });
    // The way out lands on the window's own frame only after the call.
    fsExit = () => Object.assign(win, { w: 1100, h: 660, x: 300, y: 150 });
    await toggleMini();
    expect(mini.on).toBe(true);
    await toggleMini();
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 300, y: 150 });
  });

  it('comes back to its frame after the mini player went to a display of another scale', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { dpr: 2, w: 2200, h: 1320, x: 600, y: 300, min: { w: 960, h: 640 }, work: { w: 3456, h: 2000 } });
    await toggleMini();
    // Dragged to a display at 1x: the same points are half the pixels there.
    win.dpr = 1;
    win.min = { w: win.min.w / 2, h: win.min.h / 2 };
    await toggleMini();
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 300, y: 150 });
  });

  it('opens at the size it was left at, whatever was done to it, and the window stays its own', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    await toggleMini();
    expect({ w: win.w, h: win.h }).toEqual({ w: 420, h: 236 });
    // Resized by hand while mini.
    Object.assign(win, { w: 560, h: 315 });
    await toggleMini();
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
    for (let i = 0; i < 5; i++) {
      await toggleMini();
      expect({ w: win.w, h: win.h }).toEqual({ w: 560, h: 315 });
      await toggleMini();
      expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
    }
  });

  // Windows at 150 %: the size and then the position were two changes, the position left the frame's
  // invisible border out, and the edge snap's glide took the mini player the rest of the way (240 ms).
  it('opens in one change, at the place the edge snap rests it', async () => {
    const was = { dpr: win.dpr, border: win.border, min: win.min, work: win.work };
    try {
      windowPrefs.fitToVideo = false;
      show('/a.mkv', 1920, 1080);
      Object.assign(win, { dpr: 1.5, w: 1650, h: 990, x: 300, y: 200, border: { w: 22, h: 12 }, min: { w: 720, h: 480 }, work: { w: 3840, h: 2088 } });
      calls.length = 0;
      await toggleMini();
      expect(calls.filter((c) => c.startsWith('size'))).toEqual([`size ${win.w}x${win.h}`]);
      const pad = Math.round(24 * 1.5);
      expect({ x: win.x, y: win.y }).toEqual({ x: 3840 - (win.w + 22) - pad, y: 2088 - (win.h + 12) - pad });
    } finally {
      if (mini.on) await toggleMini();
      Object.assign(win, was);
    }
  });

  it('is never more than half the screen, a tall picture included', async () => {
    windowPrefs.fitToVideo = false;
    show('/phone.mov', 1080, 1920);
    await toggleMini();
    expect(win.h).toBeLessThanOrEqual(500);
    expect(win.w).toBeGreaterThanOrEqual(240);
    expect(win.w / win.h).toBeCloseTo(9 / 16, 1);
  });
});

describe('the order of the mini player\'s way in and out', () => {
  // The way waits for the page's frame at the new size; frames here are a microtask (the timers are fake).
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => queueMicrotask(cb));
  });
  afterEach(async () => {
    if (mini.on) await toggleMini();
    menuClosedAgo = Infinity;
    order.length = 0;
    vi.unstubAllGlobals();
  });

  // Not a Mac here (`floatOverFullscreen` is a Mac's only), so the level stands for both.
  // On a Mac the level and the Spaces swap the window for Skathi's panel and back, which takes the frame
  // the other one has at that moment: set before the frame, the way out put the full window in at the
  // mini player's size and place, and AppKit moved it before it grew.
  it('takes the frame in one step, and only then the level and the Spaces', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['frame', 'top on']);
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['frame', 'top off']);
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
  });

  // A menu's window still being taken away holds the window it belonged to: its frame shows late, a
  // window ordered in at once.
  it('swaps first when it was asked for from the context menu', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    menuClosedAgo = 10;
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['top on', 'frame']);
    order.length = 0;
    await toggleMini();
    expect(order).toEqual(['top off', 'frame']);
    expect({ w: win.w, h: win.h, x: win.x, y: win.y }).toEqual({ w: 1100, h: 660, x: 200, y: 120 });
  });

  it('takes a second press while one way runs as the same press', async () => {
    windowPrefs.fitToVideo = false;
    show('/a.mkv', 1920, 1080);
    Object.assign(win, { w: 1100, h: 660, x: 200, y: 120 });
    order.length = 0;
    await Promise.all([toggleMini(), toggleMini()]);
    expect(mini.on).toBe(true);
    expect(order.filter((c) => c === 'frame')).toHaveLength(1);
  });
});
