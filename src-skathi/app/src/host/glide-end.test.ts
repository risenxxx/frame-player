import { describe, expect, it } from 'vitest';
import { GLIDE_LIMIT_MS, GLIDE_QUIET_MS, glideEnd, type GlideSample } from './glide-end';

const asked = { width: 1317.5, height: 552 };
const s = (at: number, width: number, height: number): GlideSample => ({ at, width, height });

describe('glideEnd', () => {
  it('waits while the duration has time left, wherever the window is', () => {
    expect(glideEnd(asked, 240, [])).toBe('wait');
    expect(glideEnd(asked, 240, [s(100, 1200, 610)])).toBe('wait');
    // At the size asked for before the time: the animation has not said its last word.
    expect(glideEnd(asked, 240, [s(239, 1318, 552)])).toBe('wait');
  });

  it('waits past the duration while the window is short of its size: the measured case', () => {
    // The 240 ms timer fired with the window at 1316x553; the last step came 11 ms later.
    const trail = [s(232, 1312, 555), s(244, 1316, 553)];
    expect(glideEnd(asked, 240, trail)).toBe('wait');
    expect(glideEnd(asked, 240, [...trail, s(255, 1318, 552)])).toBe('there');
  });

  it('takes the whole point either side of a half asked for, and no step short of the last', () => {
    expect(glideEnd(asked, 240, [s(250, 1317, 552)])).toBe('there');
    expect(glideEnd(asked, 240, [s(250, 1318, 552)])).toBe('there');
    // The step before the last, a point taller: measured 252 to 257 ms into the glide.
    expect(glideEnd(asked, 240, [s(250, 1318, 553)])).toBe('wait');
    expect(glideEnd(asked, 240, [s(250, 1316, 552)])).toBe('wait');
  });

  it('stops waiting for a window that rests at another size', () => {
    const at = (t: number) => s(t, 1280, 536);
    expect(glideEnd(asked, 240, [at(250), at(250 + GLIDE_QUIET_MS - 1)])).toBe('wait');
    expect(glideEnd(asked, 240, [at(250), at(290), at(250 + GLIDE_QUIET_MS)])).toBe('still');
  });

  it('counts the rest from the end of the duration, not from before it', () => {
    // Resting since 100 ms, a stall of the animation: at 250 that is no rest yet.
    const at = (t: number) => s(t, 1280, 536);
    expect(glideEnd(asked, 240, [at(100), at(180), at(250)])).toBe('wait');
    expect(glideEnd(asked, 240, [at(100), at(250), at(240 + GLIDE_QUIET_MS)])).toBe('still');
  });

  it('a window that keeps moving is waited for, to a limit', () => {
    const trail: GlideSample[] = [];
    for (let t = 240; t < 240 + GLIDE_LIMIT_MS; t += 16) trail.push(s(t, 900 + t, 500));
    expect(glideEnd(asked, 240, trail)).toBe('wait');
    expect(glideEnd(asked, 240, [...trail, s(240 + GLIDE_LIMIT_MS, 2000, 500)])).toBe('late');
  });
});
