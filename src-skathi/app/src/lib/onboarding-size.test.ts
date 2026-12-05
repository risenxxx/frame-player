import { describe, expect, it } from 'vitest';

import { onboardingHeight, openingFrame } from './onboarding-size';

describe('onboardingHeight', () => {
  it('is the tallest step of each language on macOS, whatever the scale', () => {
    expect(onboardingHeight('macos', 'zh', 2)).toBe(723);
    expect(onboardingHeight('macos', 'en', 2)).toBe(749);
    expect(onboardingHeight('macos', 'ru', 2)).toBe(803);
    expect(onboardingHeight('macos', 'ru', 1)).toBe(803);
  });
  it('is the scale of the display on Windows, and the tallest at one not measured', () => {
    for (const l of ['ru', 'en', 'zh'] as const) {
      for (const k of [1, 1.1, 2, 3, 4]) expect(onboardingHeight('windows', l, k)).toBe(723);
      expect(onboardingHeight('windows', l, 1.25)).toBeCloseTo(720.8);
      expect(onboardingHeight('windows', l, 1.2500001)).toBeCloseTo(720.8);
      expect(onboardingHeight('windows', l, 1.5)).toBeCloseTo(720.7);
      expect(onboardingHeight('windows', l, 1.75)).toBeCloseTo(720);
      expect(onboardingHeight('windows', l, 2.25)).toBeCloseTo(721.3);
      expect(onboardingHeight('windows', l, 2.5)).toBeCloseTo(722);
    }
  });
});

describe('openingFrame', () => {
  const area = { x: 0, y: 33, w: 1728, h: 997 };
  it('grows about the middle', () => {
    expect(openingFrame({ x: 314, y: 200, w: 1100, h: 660 }, 660, 736, area)).toEqual({ x: 314, y: 162, w: 1100, h: 736 });
  });
  it('stays inside the work area, and is never taller than it', () => {
    expect(openingFrame({ x: 0, y: 40, w: 1100, h: 660 }, 660, 736, area)?.y).toBe(33);
    expect(openingFrame({ x: 0, y: 360, w: 1100, h: 660 }, 660, 736, area)?.y).toBe(294);
    expect(openingFrame({ x: 0, y: 0, w: 1100, h: 660 }, 660, 736, { x: 0, y: 0, w: 1366, h: 700 })).toEqual({ x: 0, y: 0, w: 1100, h: 700 });
  });
  it('is the work area, whole, on a 1366x768 display at 125 %', () => {
    // 1093x614 CSS px: less than the window's own 660.
    expect(openingFrame({ x: 0, y: 0, w: 1366, h: 728 }, 720, 915, { x: 0, y: 0, w: 1366, h: 728 })).toBeNull();
    // At 100 %: 728 px of work area under the 732 it would have.
    expect(openingFrame({ x: 133, y: 34, w: 1100, h: 660 }, 660, 732, { x: 0, y: 0, w: 1366, h: 728 })).toEqual({ x: 133, y: 0, w: 1100, h: 728 });
  });
  it('leaves a window that is tall enough, or that fills the area', () => {
    expect(openingFrame({ x: 0, y: 0, w: 1280, h: 800 }, 800, 736, area)).toBeNull();
    expect(openingFrame({ x: 0, y: 0, w: 1100, h: 660 }, 660, 736, { x: 0, y: 0, w: 1366, h: 660 })).toBeNull();
  });
});
