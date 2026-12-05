import { expect, it } from 'vitest';

import { MINI_MIN_H, MINI_MIN_W, fitFrame, insideArea, miniAtShape, miniSize, toLogical, toPhysical } from './mini-geometry';

const screen = { w: 1728, h: 1080 };

it('opens at 420 wide for a 16:9 picture the first time', () => {
  expect(miniSize(null, 16 / 9, screen)).toEqual({ w: 420, h: 236 });
});

it('keeps the area it was left at, at the new picture’s shape', () => {
  const s = miniSize({ w: 560, h: 315 }, 4 / 3, screen);
  expect(s.w / s.h).toBeCloseTo(4 / 3, 2);
  expect(s.w * s.h).toBeCloseTo(560 * 315, -3);
});

it('never takes more than half the work area either way', () => {
  expect(miniSize({ w: 1600, h: 900 }, 16 / 9, screen)).toEqual({ w: 864, h: 486 });
  // A tall picture at the default's area is held to the minimum width; at a large one, to half the height.
  expect(miniSize(null, 9 / 16, screen)).toEqual({ w: 240, h: 427 });
  expect(miniSize({ w: 800, h: 450 }, 9 / 16, screen)).toEqual({ w: 304, h: 540 });
});

it('never under the minimum, the shape giving way for a picture too long for both', () => {
  const s = miniSize({ w: 100, h: 60 }, 16 / 9, screen);
  expect(s.w).toBeGreaterThanOrEqual(MINI_MIN_W);
  expect(s.h).toBeGreaterThanOrEqual(MINI_MIN_H);
  const wide = miniSize(null, 4, screen);
  expect(wide.h).toBeGreaterThanOrEqual(MINI_MIN_H);
});

it('takes an odd aspect for 16:9, and a small screen whole at most', () => {
  expect(miniSize(null, NaN, screen)).toEqual({ w: 420, h: 236 });
  const s = miniSize(null, 16 / 9, { w: 300, h: 200 });
  expect(s.w).toBeLessThanOrEqual(300);
  expect(s.h).toBeLessThanOrEqual(200);
});

it('a frame kept in points comes back exact at the scale it was read at and at another', () => {
  const f = { x: 301, y: 151, w: 1975, h: 1110 };
  expect(toPhysical(toLogical(f, 1.5), 1.5)).toEqual(f);
  expect(toPhysical(toLogical({ x: 600, y: 300, w: 2200, h: 1320 }, 2), 1)).toEqual({ x: 300, y: 150, w: 1100, h: 660 });
});

it('keeps a restored frame whole on its screen, and leaves one from another screen alone', () => {
  const area = { x: 0, y: 50, w: 3456, h: 2100 };
  expect(fitFrame({ x: 600, y: 300, w: 2200, h: 1320 }, area)).toEqual({ x: 600, y: 300, w: 2200, h: 1320 });
  expect(fitFrame({ x: 1800, y: 300, w: 2200, h: 1320 }, area)).toEqual({ x: 1256, y: 300, w: 2200, h: 1320 });
  expect(fitFrame({ x: 100, y: 0, w: 4000, h: 2400 }, area)).toEqual({ x: 0, y: 50, w: 3456, h: 2100 });
  expect(fitFrame({ x: 4000, y: 300, w: 1000, h: 800 }, area)).toEqual({ x: 4000, y: 300, w: 1000, h: 800 });
});

it('moves a frame whole into an area, no larger than it', () => {
  const area = { x: 0, y: 37, w: 1728, h: 997 };
  expect(insideArea({ x: 1600, y: 700, w: 487, h: 204 }, area)).toEqual({ x: 1241, y: 700, w: 487, h: 204 });
  expect(insideArea({ x: -40, y: 0, w: 487, h: 204 }, area)).toEqual({ x: 0, y: 37, w: 487, h: 204 });
  expect(insideArea({ x: 10, y: 50, w: 2000, h: 2000 }, area)).toEqual({ x: 0, y: 37, w: 1728, h: 997 });
});

it('re-forms the mini player for a new shape in the corner it is in, inside the work area', () => {
  const area = { x: 0, y: 37, w: 1728, h: 997 };
  // A 16:9 mini player in the bottom right corner, the picture cropped to 2.39:1: same area, same corner.
  const br = { x: 1282, y: 786, w: 422, h: 237 };
  const a = miniAtShape(br, 2.39, area);
  expect(a.x + a.w).toBe(br.x + br.w);
  expect(a.y + a.h).toBe(br.y + br.h);
  expect(Math.abs(a.w / a.h - 2.39)).toBeLessThan(0.02);
  expect(Math.abs(a.w * a.h - br.w * br.h) / (br.w * br.h)).toBeLessThan(0.02);
  // Top left stays top left; an upright picture that would grow past the bottom is kept inside.
  const tl = miniAtShape({ x: 24, y: 61, w: 487, h: 204 }, 16 / 9, area);
  expect([tl.x, tl.y]).toEqual([24, 61]);
  const up = miniAtShape({ x: 1241, y: 820, w: 487, h: 204 }, 9 / 16, area);
  expect(up.y + up.h).toBeLessThanOrEqual(area.y + area.h);
  expect(up.x + up.w).toBeLessThanOrEqual(area.x + area.w);
});
