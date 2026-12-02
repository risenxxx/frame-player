import { describe, expect, it } from 'vitest';

import { SETTINGS_NEED } from './settings/need';
import {
  SHEET_INSET,
  TITLE_BAR,
  choosePlace,
  clampToArea,
  displayKey,
  displayOf,
  fits,
  parseSaved,
  placeWindow,
  sheetBottom,
  type Rect,
} from './settings-place';

const NEED = SETTINGS_NEED.min;
/** The least player the sheet fits in, with the bar given way: the need and `Dialog`'s margins. */
const LEAST = {
  w: NEED.width + 2 * SHEET_INSET.side,
  h: NEED.height + SHEET_INSET.top + SHEET_INSET.bottom,
};
/** A control bar as the glass theme lays it out. */
const BAR = 122;
const SCREEN: Rect = { x: 0, y: 33, width: 1728, height: 1013 };

describe('sheetBottom', () => {
  it('keeps the rule\'s own margin without a bar', () => {
    expect(sheetBottom(900, 0)).toEqual({ bottom: 24, barAway: false });
    expect(sheetBottom(200, 0)).toEqual({ bottom: 24, barAway: false });
  });

  it('stands the sheet over the bar while the window has the height for both', () => {
    const tall = SHEET_INSET.top + BAR + 12 + NEED.height;
    expect(sheetBottom(tall, BAR)).toEqual({ bottom: BAR + 12, barAway: false });
  });

  it('sends the bar away one pixel under that', () => {
    const tall = SHEET_INSET.top + BAR + 12 + NEED.height;
    expect(sheetBottom(tall - 1, BAR)).toEqual({ bottom: 24, barAway: true });
  });

  it('counts with the need it is given', () => {
    expect(sheetBottom(500, BAR, { width: 100, height: 100 }).barAway).toBe(false);
    expect(sheetBottom(500, BAR, { width: 100, height: 400 }).barAway).toBe(true);
  });
});

describe('fits', () => {
  it('is the need against the box Dialog leaves', () => {
    expect(fits(LEAST.w, LEAST.h, 24)).toBe(true);
    expect(fits(LEAST.w - 1, LEAST.h, 24)).toBe(false);
    expect(fits(LEAST.w, LEAST.h - 1, 24)).toBe(false);
  });

  it('gives the bar its reach where the bar stays', () => {
    expect(fits(1000, LEAST.h + BAR + 12 - 24, BAR + 12)).toBe(true);
    expect(fits(1000, LEAST.h + BAR + 12 - 25, BAR + 12)).toBe(false);
  });

  it('follows a need that changes: nothing of today\'s layout is written here', () => {
    const need = { width: 300, height: 200 };
    expect(fits(348, 276, 24, need)).toBe(true);
    expect(fits(347, 276, 24, need)).toBe(false);
    expect(fits(2000, 1200, 24, { width: 2000, height: 100 })).toBe(false);
  });
});

describe('choosePlace', () => {
  const base = { windowW: 1137, windowH: 640, barReach: BAR, mini: false, fullscreen: false, canWindow: true };

  it('keeps the sheet in a player with the room', () => {
    expect(choosePlace(base)).toBe('sheet');
    expect(choosePlace({ ...base, windowW: LEAST.w, windowH: LEAST.h })).toBe('sheet');
  });

  it('opens a window from a small player', () => {
    expect(choosePlace({ ...base, windowW: 480, windowH: 320 })).toBe('window');
    expect(choosePlace({ ...base, windowW: LEAST.w - 1, windowH: 900 })).toBe('window');
    expect(choosePlace({ ...base, windowW: 1600, windowH: LEAST.h - 1 })).toBe('window');
  });

  it('opens a window from the mini player whatever its size', () => {
    expect(choosePlace({ ...base, mini: true })).toBe('window');
    expect(choosePlace({ ...base, mini: true, windowW: 420, windowH: 237 })).toBe('window');
  });

  it('keeps the sheet in fullscreen, also on a small screen', () => {
    expect(choosePlace({ ...base, fullscreen: true })).toBe('sheet');
    expect(choosePlace({ ...base, fullscreen: true, windowW: 500, windowH: 300 })).toBe('sheet');
    // The mini player is never fullscreen; if both were said, the film filling the screen decides.
    expect(choosePlace({ ...base, fullscreen: true, mini: true })).toBe('sheet');
  });

  it('falls back to the sheet where no window can be opened, also when one is forced', () => {
    expect(choosePlace({ ...base, windowW: 480, windowH: 320, canWindow: false })).toBe('sheet');
    expect(choosePlace({ ...base, mini: true, canWindow: false })).toBe('sheet');
    expect(choosePlace({ ...base, canWindow: false, forced: 'window' })).toBe('sheet');
  });

  it('takes a forced place as said', () => {
    expect(choosePlace({ ...base, forced: 'window' })).toBe('window');
    expect(choosePlace({ ...base, windowW: 480, windowH: 320, forced: 'sheet' })).toBe('sheet');
    expect(choosePlace({ ...base, mini: true, forced: 'sheet' })).toBe('sheet');
    expect(choosePlace({ ...base, fullscreen: true, forced: 'window' })).toBe('window');
  });

  it('counts the start screen, which has no bar, by the same need', () => {
    expect(choosePlace({ ...base, barReach: 0, windowW: LEAST.w, windowH: LEAST.h })).toBe('sheet');
    expect(choosePlace({ ...base, barReach: 0, windowW: LEAST.w, windowH: LEAST.h - 1 })).toBe('window');
  });
});

describe('clampToArea', () => {
  it('leaves a rectangle that is inside alone', () => {
    const r = { x: 300, y: 200, width: 940, height: 690 };
    expect(clampToArea(r, SCREEN)).toEqual(r);
  });

  it('brings one back from past each edge, title bar included', () => {
    expect(clampToArea({ x: -500, y: -500, width: 940, height: 690 }, SCREEN)).toEqual({ x: 0, y: 33 + TITLE_BAR, width: 940, height: 690 });
    expect(clampToArea({ x: 5000, y: 5000, width: 940, height: 690 }, SCREEN)).toEqual({
      x: 1728 - 940,
      y: 33 + 1013 - 690,
      width: 940,
      height: 690,
    });
  });

  it('cuts one larger than the area, and not under the least size while the area has it', () => {
    const small: Rect = { x: 0, y: 0, width: 800, height: 600 };
    const r = clampToArea({ x: 10, y: 10, width: 940, height: 690 }, small);
    expect(r.width).toBe(800);
    expect(r.height).toBe(600 - TITLE_BAR);
    expect(r.y).toBe(TITLE_BAR);
    expect(clampToArea({ x: 0, y: 100, width: 100, height: 100 }, SCREEN)).toMatchObject({ width: NEED.width, height: NEED.height });
  });
});

describe('placeWindow', () => {
  const size = SETTINGS_NEED.best;

  it('takes what was saved, as it is', () => {
    const saved = { x: 120, y: 140, width: 800, height: 600 };
    expect(placeWindow({ saved, player: { x: 900, y: 300, width: 480, height: 320 }, area: SCREEN })).toEqual(saved);
  });

  it('brings a saved place back inside a screen that changed', () => {
    const saved = { x: 2400, y: 900, width: 940, height: 690 };
    const r = placeWindow({ saved, player: { x: 100, y: 100, width: 480, height: 320 }, area: SCREEN });
    expect(r.x + r.width).toBeLessThanOrEqual(SCREEN.x + SCREEN.width);
    expect(r.y + r.height).toBeLessThanOrEqual(SCREEN.y + SCREEN.height);
  });

  it('stands to the right of the player when that side has the room', () => {
    const player = { x: 100, y: 120, width: 480, height: 320 };
    const r = placeWindow({ player, area: SCREEN });
    expect(r).toEqual({ x: 100 + 480 + 12, y: 120 + TITLE_BAR, ...size });
  });

  it('stands to the left when only that side has it', () => {
    const player = { x: 1200, y: 120, width: 480, height: 320 };
    const r = placeWindow({ player, area: SCREEN });
    expect(r.x + r.width).toBe(1200 - 12);
    expect(r.y).toBe(120 + TITLE_BAR);
  });

  it('covers as little of the player as it can when no side has it', () => {
    // A player in the middle of a screen too small for the two side by side.
    const player = { x: 500, y: 300, width: 700, height: 400 };
    const r = placeWindow({ player, area: SCREEN });
    const cover =
      Math.max(0, Math.min(r.x + r.width, player.x + player.width) - Math.max(r.x, player.x)) *
      Math.max(0, Math.min(r.y + r.height, player.y + player.height) - Math.max(r.y, player.y));
    expect(cover).toBeLessThan(player.width * player.height);
    expect(r.x).toBeGreaterThanOrEqual(SCREEN.x);
    expect(r.y - TITLE_BAR).toBeGreaterThanOrEqual(SCREEN.y);
    expect(r.x + r.width).toBeLessThanOrEqual(SCREEN.x + SCREEN.width);
    expect(r.y + r.height).toBeLessThanOrEqual(SCREEN.y + SCREEN.height);
  });

  it('does not cover the mini player in its corner', () => {
    const player = { x: 1284, y: 769, width: 420, height: 237 };
    const r = placeWindow({ player, area: SCREEN });
    expect(r.x + r.width).toBeLessThanOrEqual(player.x);
  });

  it('is no larger than a small screen, and stays on it', () => {
    const area: Rect = { x: 0, y: 25, width: 1024, height: 700 };
    const r = placeWindow({ player: { x: 200, y: 200, width: 480, height: 320 }, area });
    expect(r.width).toBeLessThanOrEqual(1024);
    expect(r.height).toBeLessThanOrEqual(700 - TITLE_BAR);
    expect(r.y - TITLE_BAR).toBeGreaterThanOrEqual(25);
  });

  it('places on a display left of the primary one (negative coordinates)', () => {
    const area: Rect = { x: -1920, y: 0, width: 1920, height: 1080 };
    const r = placeWindow({ player: { x: -1800, y: 100, width: 480, height: 320 }, area });
    expect(r.x).toBe(-1800 + 480 + 12);
    expect(r.x + r.width).toBeLessThanOrEqual(0);
  });
});

describe('displays', () => {
  const a = { label: 'Built-in', width: 1728, height: 1117, area: SCREEN };
  const b = { label: 'External', width: 2560, height: 1440, area: { x: 1728, y: 0, width: 2560, height: 1440 } };

  it('finds the display a rectangle\'s middle is on', () => {
    expect(displayOf({ x: 100, y: 100, width: 480, height: 320 }, [a, b])).toBe(a);
    expect(displayOf({ x: 1700, y: 100, width: 480, height: 320 }, [a, b])).toBe(b);
  });

  it('takes the first for a rectangle on none, and nothing from an empty list', () => {
    expect(displayOf({ x: 9000, y: 9000, width: 10, height: 10 }, [a, b])).toBe(a);
    expect(displayOf({ x: 0, y: 0, width: 10, height: 10 }, [])).toBeNull();
  });

  it('keys a display by its name and size', () => {
    expect(displayKey(a)).toBe('Built-in:1728x1117');
    expect(displayKey({ label: '', width: 1920, height: 1080 })).toBe('display:1920x1080');
    expect(displayKey(a)).not.toBe(displayKey(b));
  });
});

describe('parseSaved', () => {
  it('reads a rectangle', () => {
    expect(parseSaved({ x: 1, y: 2, width: 3, height: 4 })).toEqual({ x: 1, y: 2, width: 3, height: 4 });
  });

  it('refuses everything else', () => {
    for (const raw of [null, undefined, 'x', 5, {}, { x: 1, y: 2, width: 0, height: 4 }, { x: 1, y: 2, width: '3', height: 4 }, { x: Number.NaN, y: 2, width: 3, height: 4 }]) {
      expect(parseSaved(raw)).toBeNull();
    }
  });
});
