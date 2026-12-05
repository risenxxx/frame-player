import { describe, expect, it } from 'vitest';

import { HideCountdown } from './hide-countdown';

/// A clock driven by hand: time moves by `advance`, frames are drawn by `frame`.
function rig() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let frames: (() => void)[] = [];
  let id = 0;
  const hidden: number[] = [];
  const cd = new HideCountdown(
    {
      setTimer: (fn, ms) => {
        timers.push({ at: now + ms, fn, id: ++id });
        return id;
      },
      clearTimer: (h) => (timers = timers.filter((t) => t.id !== h)),
      afterFrame: (fn) => frames.push(fn),
    },
    () => hidden.push(now),
  );
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next);
      now = next.at;
      next.fn();
    }
    now = end;
  };
  const frame = (ms = 0) => {
    advance(ms);
    const due = frames;
    frames = [];
    for (const fn of due) fn();
  };
  return { cd, advance, frame, hidden, at: () => now };
}

describe('hide countdown', () => {
  it('counts from the poke when the bars are already up', () => {
    const r = rig();
    r.cd.poke(1200, { held: false, up: true });
    r.advance(1199);
    expect(r.hidden).toEqual([]);
    r.advance(1);
    expect(r.hidden).toEqual([1200]);
  });

  it('counts from the bars’ first frame drawn, however late it comes', () => {
    const r = rig();
    r.cd.poke(1200, { held: false, up: false });
    r.frame(16);
    // The frame that shows the bars builds a pipeline: 1.4 s before the next one.
    r.frame(1400);
    expect(r.at()).toBe(1416);
    r.advance(1199);
    expect(r.hidden).toEqual([]);
    r.advance(1);
    expect(r.hidden).toEqual([2616]);
  });

  it('owes a poke made during a hold, and gives the full delay once the bars are drawn', () => {
    const r = rig();
    r.cd.poke(1200, { held: true, up: false });
    r.advance(900);
    expect(r.hidden).toEqual([]);
    r.cd.release();
    r.frame(8);
    r.frame(8);
    r.advance(1199);
    expect(r.hidden).toEqual([]);
    r.advance(1);
    expect(r.hidden).toEqual([2116]);
  });

  it('ends a hold with no poke owed as it was: the bars stay away', () => {
    const r = rig();
    r.cd.release();
    r.frame(8);
    r.frame(8);
    r.advance(5000);
    expect(r.hidden).toEqual([]);
  });

  it('puts a running countdown back to owed when a hold begins', () => {
    const r = rig();
    r.cd.poke(1200, { held: false, up: true });
    r.advance(1000);
    r.cd.hold();
    r.advance(3000);
    expect(r.hidden).toEqual([]);
    r.cd.release();
    r.frame(0);
    r.frame(0);
    r.advance(1200);
    expect(r.hidden).toEqual([5200]);
  });

  it('leaves a hold with nothing running as it is', () => {
    const r = rig();
    r.cd.hold();
    expect(r.cd.pending).toBe(false);
  });

  it('takes the newest poke: a later one restarts the time', () => {
    const r = rig();
    r.cd.poke(1200, { held: false, up: true });
    r.advance(1000);
    r.cd.poke(1200, { held: false, up: true });
    r.advance(1000);
    expect(r.hidden).toEqual([]);
    r.advance(200);
    expect(r.hidden).toEqual([2200]);
  });

  it('does nothing after a stop, not even from a frame already asked for', () => {
    const r = rig();
    r.cd.poke(1200, { held: false, up: false });
    r.cd.stop();
    r.frame(16);
    r.frame(16);
    r.advance(5000);
    expect(r.hidden).toEqual([]);
    r.cd.poke(1200, { held: true, up: false });
    r.cd.stop();
    r.cd.release();
    r.frame(0);
    r.frame(0);
    r.advance(5000);
    expect(r.hidden).toEqual([]);
  });
});
