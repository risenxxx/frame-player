import { describe, expect, it } from 'vitest';

import {
  PRECISE_DEFAULTS,
  PRECISE_FULL_PX,
  PRECISE_MIN,
  PRECISE_START_MAX,
  PreciseDrag,
  clampPreciseStart,
  loadPreciseOn,
  loadPreciseStart,
  pastThreshold,
  preciseFactor,
} from './precise-seek';

describe('preciseFactor', () => {
  it('is the pointer itself at and under the bar', () => {
    expect(preciseFactor(0)).toBe(1);
    expect(preciseFactor(-30)).toBe(1);
    expect(preciseFactor(NaN)).toBe(1);
  });

  it('falls evenly to a tenth at 200px and stays there', () => {
    expect(preciseFactor(PRECISE_FULL_PX.window)).toBeCloseTo(PRECISE_MIN, 10);
    expect(preciseFactor(PRECISE_FULL_PX.window / 2)).toBeCloseTo(Math.sqrt(PRECISE_MIN), 10);
    expect(preciseFactor(600)).toBeCloseTo(PRECISE_MIN, 10);
    for (let lift = 1; lift < 400; lift += 7) expect(preciseFactor(lift + 7)).toBeLessThanOrEqual(preciseFactor(lift));
  });
});

describe('the mini player reaches the finest scale sooner', () => {
  it('reaches a tenth 120 px above the bar with its defaults, and the same curve squeezed', () => {
    const full = PRECISE_FULL_PX.mini;
    expect(40 + full).toBe(120);
    expect(preciseFactor(40 + full, 40, full)).toBeCloseTo(PRECISE_MIN, 10);
    expect(preciseFactor(40 + full / 2, 40, full)).toBeCloseTo(Math.sqrt(PRECISE_MIN), 10);
    expect(preciseFactor(40, 40, full)).toBe(1);
    expect(new PreciseDrag(0.5, 0, 40, full).full).toBe(full);
  });
});

describe('preciseFactor with a threshold', () => {
  it('is the pointer itself up to the threshold', () => {
    expect(preciseFactor(0, 60)).toBe(1);
    expect(preciseFactor(30, 60)).toBe(1);
    expect(preciseFactor(60, 60)).toBe(1);
  });

  it('is the same curve, moved up by the threshold', () => {
    for (const lift of [1, 20, 100, 150, 200, 300]) {
      expect(preciseFactor(lift + 60, 60)).toBeCloseTo(preciseFactor(lift), 10);
    }
    expect(preciseFactor(60 + PRECISE_FULL_PX.window, 60)).toBeCloseTo(PRECISE_MIN, 10);
  });

  it('changes nothing at once where the threshold is crossed', () => {
    expect(1 - preciseFactor(61, 60)).toBeLessThan(0.02);
  });

  it('takes a negative threshold for none', () => {
    expect(preciseFactor(100, -20)).toBeCloseTo(preciseFactor(100), 10);
  });
});

describe('pastThreshold', () => {
  it('is set only above the threshold', () => {
    expect(pastThreshold(40, 40)).toBe(false);
    expect(pastThreshold(41, 40)).toBe(true);
    expect(pastThreshold(0, 0)).toBe(false);
    expect(pastThreshold(1, 0)).toBe(true);
  });
});

describe('PreciseDrag', () => {
  it('follows the pointer below its threshold, and does not jump past it', () => {
    const d = new PreciseDrag(0.5, 500, 80);
    expect(d.move(600, 70, 1000)).toBeCloseTo(0.6);
    const at = d.frac;
    d.move(600, 200, 1000);
    expect(d.frac).toBeCloseTo(at);
    expect(d.move(700, 80 + PRECISE_FULL_PX.window, 1000)).toBeCloseTo(at + 0.01);
  });

  it('moves the playhead by the pointer, scaled, on the step that crosses the threshold', () => {
    const d = new PreciseDrag(0.5, 500, 80);
    d.move(500, 70, 1000);
    const next = d.move(510, 90, 1000);
    expect(next).toBeGreaterThan(0.5 + 0.01 * 0.8);
    expect(next).toBeLessThanOrEqual(0.51 + 1e-9);
  });

  it('follows the pointer at the bar', () => {
    const d = new PreciseDrag(0.5, 500);
    expect(d.move(600, 0, 1000)).toBeCloseTo(0.6);
    expect(d.move(400, 0, 1000)).toBeCloseTo(0.4);
  });

  it('moves a tenth as far high above it', () => {
    const d = new PreciseDrag(0.5, 500);
    expect(d.move(600, 250, 1000)).toBeCloseTo(0.51);
  });

  it('does not jump when the pointer goes up or comes back', () => {
    const d = new PreciseDrag(0.3, 300);
    d.move(300, 200, 1000);
    expect(d.frac).toBeCloseTo(0.3);
    d.move(300, 0, 1000);
    expect(d.frac).toBeCloseTo(0.3);
  });

  it('stays on the bar', () => {
    const d = new PreciseDrag(0.95, 0);
    expect(d.move(500, 0, 1000)).toBe(1);
    expect(d.move(-2000, 0, 1000)).toBe(0);
    expect(new PreciseDrag(1.4, 0).frac).toBe(1);
  });
});

describe('the settings', () => {
  it('are off in the window and on in the mini player, with a lower threshold there', () => {
    expect(PRECISE_DEFAULTS.window.on).toBe(false);
    expect(PRECISE_DEFAULTS.mini.on).toBe(true);
    expect(PRECISE_DEFAULTS.mini.start).toBe(40);
    expect(PRECISE_DEFAULTS.window.start).toBeGreaterThanOrEqual(60);
    expect(PRECISE_DEFAULTS.window.start).toBeLessThanOrEqual(80);
  });

  it('read a switch as 1 or 0, and anything else as the default', () => {
    expect(loadPreciseOn('1', false)).toBe(true);
    expect(loadPreciseOn('0', true)).toBe(false);
    expect(loadPreciseOn(null, true)).toBe(true);
    expect(loadPreciseOn('yes', false)).toBe(false);
  });

  it('read a threshold within the slider, on its step', () => {
    expect(loadPreciseStart('60', 40)).toBe(60);
    expect(loadPreciseStart('62', 40)).toBe(60);
    expect(loadPreciseStart('-10', 40)).toBe(0);
    expect(loadPreciseStart('9999', 40)).toBe(PRECISE_START_MAX);
    expect(loadPreciseStart(null, 40)).toBe(40);
    expect(loadPreciseStart('', 40)).toBe(40);
    expect(loadPreciseStart('abc', 40)).toBe(40);
    expect(clampPreciseStart(PRECISE_DEFAULTS.window.start)).toBe(PRECISE_DEFAULTS.window.start);
  });
});
