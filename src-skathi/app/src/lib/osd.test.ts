/**
 * The popup fades out instead of vanishing: when its time is up it leaves
 * `osd()` (nothing waits on the fade) but stays mounted as `osdPlate()` with
 * `leaving` for `LEAVE_MS`, and a new popup in the meantime takes the plate back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dismissOsd, LEAVE_MS, osd, osdPlate, osdSeq, showOsd } from './osd.svelte';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

describe('osd fade-out', () => {
  it('ends into a fade, then unmounts', () => {
    showOsd('one');
    vi.advanceTimersByTime(1200);
    expect(osd()).toBeNull();
    expect(osdPlate()).toEqual({ state: { text: 'one' }, leaving: true });
    vi.advanceTimersByTime(LEAVE_MS);
    expect(osdPlate()).toBeNull();
  });

  it('a popup raised during the fade takes the plate back and is not cut short', () => {
    showOsd('one');
    vi.advanceTimersByTime(1200 + LEAVE_MS / 2);
    showOsd('two');
    expect(osdPlate()).toEqual({ state: { text: 'two' }, leaving: false });
    vi.advanceTimersByTime(LEAVE_MS);
    expect(osdPlate()?.leaving).toBe(false);
    expect(osd()?.text).toBe('two');
  });

  it('continuous popups never leave', () => {
    for (let i = 0; i < 10; i++) {
      showOsd(`${i}`);
      expect(osdPlate()?.leaving).toBe(false);
      vi.advanceTimersByTime(300);
    }
  });

  it('dismissing a sticky popup fades it too', () => {
    showOsd('waiting', { sticky: true });
    vi.advanceTimersByTime(5000);
    expect(osdPlate()?.leaving).toBe(false);
    dismissOsd(osdSeq());
    expect(osd()).toBeNull();
    expect(osdPlate()?.leaving).toBe(true);
    vi.advanceTimersByTime(LEAVE_MS);
    expect(osdPlate()).toBeNull();
  });
});
