import { describe, expect, it } from 'vitest';

import {
  CHROME_FADE_CHOICES,
  CHROME_FADE_MS,
  DEFAULT_CHROME_FADE,
  DEFAULT_MINI_FADE,
  UNSTEADY_MS,
  chromeFadeCss,
  fadeFor,
  fadeOffMs,
  readFade,
} from './chrome-fade';

describe('chrome fade', () => {
  it('keeps the window at the 0.25 s the bars always faded over, and the mini player quicker', () => {
    expect(CHROME_FADE_MS[DEFAULT_CHROME_FADE]).toBe(250);
    expect(CHROME_FADE_MS[DEFAULT_MINI_FADE]).toBeLessThan(CHROME_FADE_MS[DEFAULT_CHROME_FADE]);
  });

  it('orders the choices from none to slow', () => {
    const ms = CHROME_FADE_CHOICES.map((c) => CHROME_FADE_MS[c]);
    expect(ms[0]).toBe(0);
    expect([...ms].sort((a, b) => a - b)).toEqual(ms);
    expect(new Set(ms).size).toBe(ms.length);
  });

  it('takes the mini player’s choice in the mini player and the window’s elsewhere', () => {
    expect(fadeFor(false, 'slow', 'off')).toBe(CHROME_FADE_MS.slow);
    expect(fadeFor(true, 'slow', 'off')).toBe(0);
  });

  it('reads a saved choice, and falls back on anything else', () => {
    expect(readFade('slow', 'normal')).toBe('slow');
    expect(readFade('off', 'fast')).toBe('off');
    for (const bad of [undefined, null, '', 'medium', 250, {}]) expect(readFade(bad, 'fast')).toBe('fast');
  });

  it('writes no fade while the window changes mode, a short one while it moves', () => {
    expect(chromeFadeCss({ unsteady: false, instant: false, ms: 400 })).toBe('400ms');
    expect(chromeFadeCss({ unsteady: true, instant: false, ms: 400 })).toBe(`${UNSTEADY_MS}ms`);
    expect(chromeFadeCss({ unsteady: true, instant: false, ms: 0 })).toBe('0ms');
    expect(chromeFadeCss({ unsteady: true, instant: true, ms: 400 })).toBe('0s');
    expect(chromeFadeCss({ unsteady: false, instant: false, ms: 0 })).toBe('0ms');
  });

  it('takes a faded surface off the page after its fade, at every speed', () => {
    for (const c of CHROME_FADE_CHOICES) expect(fadeOffMs(CHROME_FADE_MS[c])).toBeGreaterThan(CHROME_FADE_MS[c]);
    // The surfaces went off 300 ms after the 0.25 s fade before the speed was a choice.
    expect(fadeOffMs(CHROME_FADE_MS.normal)).toBe(300);
  });
});
