import { describe, expect, it } from 'vitest';

import { Setpoint } from './setpoint';

describe('Setpoint', () => {
  it('believes every report while nothing was sent', () => {
    const s = new Setpoint();
    expect(s.accept(30, 0)).toBe(true);
    expect(s.accept(70, 5)).toBe(true);
  });

  it('drops the echoes of earlier writes until the last one is reported', () => {
    // A drag: 40, 45, 52 sent faster than mpv reports them.
    const s = new Setpoint();
    s.sent(40, 0);
    s.sent(45, 8);
    s.sent(52, 16);
    expect(s.accept(40, 20)).toBe(false);
    expect(s.accept(45, 24)).toBe(false);
    expect(s.accept(52, 30)).toBe(true);
    // Caught up: what comes next is mpv's own news.
    expect(s.accept(60, 40)).toBe(true);
  });

  it('turning back does not let an old report through', () => {
    // Up to 80 and back down to 70: the report of 80 is stale by then.
    const s = new Setpoint();
    s.sent(80, 0);
    s.sent(70, 10);
    expect(s.accept(80, 15)).toBe(false);
    expect(s.accept(70.0000001, 20)).toBe(true);
  });

  it('gives up waiting after the hold', () => {
    // mpv held the volume to its ceiling, or the report was lost in an overflow.
    const s = new Setpoint(1000);
    s.sent(150, 0);
    expect(s.accept(130, 999)).toBe(false);
    expect(s.accept(130, 1001)).toBe(true);
  });

  it('forget lets the next report through', () => {
    const s = new Setpoint();
    s.sent(50, 0);
    s.forget();
    expect(s.accept(20, 1)).toBe(true);
  });
});
