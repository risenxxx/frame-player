import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoverRest, hoverEngaged } from './hover-rest';

const DELAY = 120;
const GRACE = 300;

function gate() {
  const changes: boolean[] = [];
  const g = new HoverRest(DELAY, GRACE, (open) => changes.push(open));
  return { g, changes };
}

describe('HoverRest', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens only once the hover has lasted the delay', () => {
    const { g, changes } = gate();
    g.set(true);
    vi.advanceTimersByTime(DELAY - 1);
    expect(g.open).toBe(false);
    vi.advanceTimersByTime(1);
    expect(g.open).toBe(true);
    expect(changes).toEqual([true]);
  });

  it('moves during the wait do not restart it', () => {
    const { g } = gate();
    g.set(true);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(20);
      g.set(true);
    }
    vi.advanceTimersByTime(DELAY - 100);
    expect(g.open).toBe(true);
  });

  it('a pass across the bar opens nothing, and grants no grace', () => {
    const { g, changes } = gate();
    g.set(true);
    vi.advanceTimersByTime(60);
    g.set(false);
    vi.advanceTimersByTime(DELAY * 2);
    expect(g.open).toBe(false);
    g.set(true);
    expect(g.open).toBe(false);
    vi.advanceTimersByTime(DELAY);
    expect(g.open).toBe(true);
    expect(changes).toEqual([true]);
  });

  it('once open, moving along keeps it open with no new wait', () => {
    const { g, changes } = gate();
    g.set(true);
    vi.advanceTimersByTime(DELAY);
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(16);
      g.set(true);
      expect(g.open).toBe(true);
    }
    expect(changes).toEqual([true]);
  });

  it('leaving closes at once; a return within the grace opens at once', () => {
    const { g, changes } = gate();
    g.set(true);
    vi.advanceTimersByTime(DELAY);
    g.set(false);
    expect(g.open).toBe(false);
    vi.advanceTimersByTime(GRACE);
    g.set(true);
    expect(g.open).toBe(true);
    expect(changes).toEqual([true, false, true]);
  });

  it('a return after the grace waits again', () => {
    const { g } = gate();
    g.set(true);
    vi.advanceTimersByTime(DELAY);
    g.set(false);
    vi.advanceTimersByTime(GRACE + 1);
    g.set(true);
    expect(g.open).toBe(false);
    vi.advanceTimersByTime(DELAY);
    expect(g.open).toBe(true);
  });

  it('a press is never delayed, and the gate stays open after the release', () => {
    const { g, changes } = gate();
    g.set(true);
    vi.advanceTimersByTime(10);
    g.set(true, true);
    expect(g.open).toBe(true);
    g.set(true, false);
    expect(g.open).toBe(true);
    vi.advanceTimersByTime(DELAY * 2);
    expect(changes).toEqual([true]);
  });

  it('a press cancels the pending wait', () => {
    const { g, changes } = gate();
    g.set(true);
    g.set(true, true);
    g.set(false);
    vi.advanceTimersByTime(DELAY * 2);
    expect(changes).toEqual([true, false]);
  });

  it('reset closes it and takes the grace away', () => {
    const { g } = gate();
    g.set(true);
    vi.advanceTimersByTime(DELAY);
    g.reset();
    expect(g.open).toBe(false);
    g.set(true);
    expect(g.open).toBe(false);
    vi.advanceTimersByTime(DELAY);
    expect(g.open).toBe(true);
  });

  it('a closed gate reports no change when told again it is closed', () => {
    const { g, changes } = gate();
    g.set(false);
    g.set(false);
    g.reset();
    expect(changes).toEqual([]);
  });
});

describe('hoverEngaged', () => {
  it('a pass over the bar that has not rested engages nothing', () => {
    expect(hoverEngaged(true, false, false)).toBe(false);
  });
  it('a rested hover engages', () => {
    expect(hoverEngaged(true, true, false)).toBe(true);
  });
  it('a press engages at once, before any rest', () => {
    expect(hoverEngaged(true, false, true)).toBe(true);
  });
  it('no hover engages nothing, even with the gate still open', () => {
    expect(hoverEngaged(false, true, false)).toBe(false);
    expect(hoverEngaged(false, true, true)).toBe(false);
  });
});
