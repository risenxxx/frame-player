import { describe, expect, it } from 'vitest';

import { PRECISE_FULL_PX, PRECISE_MIN, PreciseDrag, preciseFactor } from './precise-seek';

describe('preciseFactor', () => {
  it('is the pointer itself at and under the bar', () => {
    expect(preciseFactor(0)).toBe(1);
    expect(preciseFactor(-30)).toBe(1);
    expect(preciseFactor(NaN)).toBe(1);
  });

  it('falls evenly to a tenth at 200px and stays there', () => {
    expect(preciseFactor(PRECISE_FULL_PX)).toBeCloseTo(PRECISE_MIN, 10);
    expect(preciseFactor(PRECISE_FULL_PX / 2)).toBeCloseTo(Math.sqrt(PRECISE_MIN), 10);
    expect(preciseFactor(600)).toBeCloseTo(PRECISE_MIN, 10);
    for (let lift = 1; lift < 400; lift += 7) expect(preciseFactor(lift + 7)).toBeLessThanOrEqual(preciseFactor(lift));
  });
});

describe('PreciseDrag', () => {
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
