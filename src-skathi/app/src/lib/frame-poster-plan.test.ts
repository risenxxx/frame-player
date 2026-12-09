import { describe, expect, it } from 'vitest';

import { FIRST_AFTER_S, FIRST_TRIES, MIN_POS_S, PAUSE_SETTLE_S, PosterClock, REFRESH_S } from './frame-poster-plan';

/// Plays `seconds` from `from`, one tick a second; returns the positions a
/// frame was asked for at.
function play(c: PosterClock, from: number, seconds: number): number[] {
  const asked: number[] = [];
  for (let i = 1; i <= seconds; i++) if (c.tick(false, from + i)) asked.push(from + i);
  return asked;
}

/// Stands paused at `pos` for `seconds`; returns how many frames were asked for.
function pause(c: PosterClock, pos: number, seconds: number): number {
  let n = 0;
  for (let i = 0; i < seconds; i++) if (c.tick(true, pos)) n++;
  return n;
}

describe('PosterClock', () => {
  it('asks for the first frame after half a minute of playback, not before', () => {
    const c = new PosterClock();
    expect(play(c, 0, FIRST_AFTER_S - 1)).toEqual([]);
    expect(c.tick(false, FIRST_AFTER_S)).toBe(true);
  });

  it('refreshes every couple of minutes once a frame is kept', () => {
    const c = new PosterClock();
    expect(play(c, 0, FIRST_AFTER_S)).toEqual([FIRST_AFTER_S]);
    c.kept(FIRST_AFTER_S);
    expect(play(c, FIRST_AFTER_S, REFRESH_S * 2)).toEqual([FIRST_AFTER_S + REFRESH_S, FIRST_AFTER_S + 2 * REFRESH_S]);
  });

  it('tries again early after a refused frame, a few times, then slowly', () => {
    const c = new PosterClock();
    const asked: number[] = [];
    let pos = 0;
    for (let tick = 0; tick < FIRST_AFTER_S * FIRST_TRIES + REFRESH_S; tick++) {
      pos += 1;
      if (c.tick(false, pos)) {
        asked.push(pos);
        c.refused();
      }
    }
    expect(asked).toEqual([30, 60, 90, 90 + REFRESH_S]);
  });

  it('takes the frame a pause stands on, once, after it settles', () => {
    const c = new PosterClock();
    play(c, 0, 600);
    expect(pause(c, 600, PAUSE_SETTLE_S - 1)).toBe(0);
    expect(c.tick(true, 600)).toBe(true);
    // Still the same pause: nothing more however long it lasts.
    expect(pause(c, 600, 60)).toBe(0);
  });

  it('waits for a seek made while paused to land, and takes the new place', () => {
    const c = new PosterClock();
    play(c, 0, 600);
    expect(pause(c, 600, PAUSE_SETTLE_S)).toBe(1);
    c.kept(600);
    expect(pause(c, 900, PAUSE_SETTLE_S)).toBe(1);
  });

  it('skips a pause close to the frame already kept', () => {
    const c = new PosterClock();
    play(c, 0, 600);
    c.kept(598);
    expect(pause(c, 600, 10)).toBe(0);
  });

  it('leaves a pause before the history floor alone: the film has no card yet', () => {
    const c = new PosterClock();
    play(c, 0, 5);
    expect(pause(c, MIN_POS_S - 1, 10)).toBe(0);
  });

  it('restarts the playing count after a paused frame', () => {
    const c = new PosterClock();
    play(c, 0, 600);
    c.kept(FIRST_AFTER_S);
    expect(pause(c, 600, PAUSE_SETTLE_S)).toBe(1);
    c.kept(600);
    expect(play(c, 600, REFRESH_S - 1)).toEqual([]);
    expect(c.tick(false, 600 + REFRESH_S)).toBe(true);
  });

  it('waits out a seek that has not landed, and takes the place it lands on', () => {
    const c = new PosterClock();
    play(c, 0, 600);
    // Paused, then sought to a place not yet buffered: mpv reports the new
    // position while the old frame is still on screen.
    for (let i = 0; i < 10; i++) expect(c.tick(true, 900, false)).toBe(false);
    expect(c.tick(true, 900)).toBe(false);
    expect(c.tick(true, 900)).toBe(true);
  });

  it('does not count a stalled second as playback', () => {
    const c = new PosterClock();
    for (let i = 1; i < FIRST_AFTER_S; i++) c.tick(false, i);
    for (let i = 0; i < 60; i++) expect(c.tick(false, FIRST_AFTER_S, false)).toBe(false);
    expect(c.tick(false, FIRST_AFTER_S)).toBe(true);
  });

  it('takes a frame at close unless the schedule just took this place', () => {
    const c = new PosterClock();
    expect(c.worthAtClose(MIN_POS_S - 1)).toBe(false);
    expect(c.worthAtClose(600)).toBe(true);
    c.kept(600);
    expect(c.worthAtClose(600.4)).toBe(false);
    expect(c.worthAtClose(601)).toBe(true);
  });
});
