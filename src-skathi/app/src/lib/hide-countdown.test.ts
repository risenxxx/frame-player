import { describe, expect, it } from 'vitest';

import { HideCountdown, OPEN_QUIET_MS, OpenQuiet } from './hide-countdown';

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
  const oq = new OpenQuiet({
    setTimer: (fn, ms) => {
      timers.push({ at: now + ms, fn, id: ++id });
      return id;
    },
    clearTimer: (h) => (timers = timers.filter((t) => t.id !== h)),
  });
  return { cd, oq, advance, frame, hidden, at: () => now };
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

describe('a file being opened', () => {
  it('is quiet from the open, through a hold after the arrival, until the grace after its end', () => {
    const r = rig();
    expect(r.oq.quiet).toBe(false);
    r.oq.opening(false);
    expect(r.oq.quiet).toBe(true);
    // The open takes its time (a torrent, a slow disk): no clock runs before the file is there.
    r.advance(5000);
    expect(r.oq.quiet).toBe(true);
    expect(r.oq.arrived(true)).toBe('quiet');
    r.advance(3000);
    expect(r.oq.quiet).toBe(true);
    r.oq.release();
    r.advance(OPEN_QUIET_MS - 1);
    expect(r.oq.quiet).toBe(true);
    r.advance(1);
    expect(r.oq.quiet).toBe(false);
  });

  it('runs out from the arrival when nothing holds the bars, and waits again for a hold that begins', () => {
    const r = rig();
    r.oq.opening(false);
    r.oq.arrived(false);
    r.advance(OPEN_QUIET_MS - 100);
    r.oq.hold();
    r.advance(2000);
    expect(r.oq.quiet).toBe(true);
    r.oq.release();
    r.advance(OPEN_QUIET_MS);
    expect(r.oq.quiet).toBe(false);
  });

  it('ignores a hold ending before the file is there', () => {
    const r = rig();
    r.oq.opening(false);
    r.oq.release();
    r.advance(OPEN_QUIET_MS * 3);
    expect(r.oq.quiet).toBe(true);
  });

  it('owes the bars a show at the arrival with the setting on, once', () => {
    const r = rig();
    r.oq.opening(true);
    expect(r.oq.arrived(true)).toBe('show');
    // A second `filename` of the same open (a file replaced in place) is no new open.
    expect(r.oq.arrived(false)).toBe(null);
  });

  it('keeps the show owed through the viewer’s input, but the quiet ends with it', () => {
    const r = rig();
    r.oq.opening(true);
    r.oq.input();
    expect(r.oq.quiet).toBe(false);
    expect(r.oq.arrived(false)).toBe('show');
  });

  it('changes nothing for a file the queue moved on to', () => {
    const r = rig();
    expect(r.oq.arrived(false)).toBe(null);
    expect(r.oq.quiet).toBe(false);
  });

  it('forgets an open that failed', () => {
    const r = rig();
    r.oq.opening(true);
    r.oq.failed();
    expect(r.oq.quiet).toBe(false);
    expect(r.oq.arrived(false)).toBe(null);
  });

  it('starts afresh at a new open while the last one’s grace runs', () => {
    const r = rig();
    r.oq.opening(false);
    r.oq.arrived(false);
    r.advance(OPEN_QUIET_MS - 10);
    r.oq.opening(false);
    r.advance(OPEN_QUIET_MS);
    expect(r.oq.quiet).toBe(true);
  });
});
