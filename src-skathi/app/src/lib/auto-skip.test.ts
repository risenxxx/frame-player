import { describe, expect, it } from 'vitest';
import { AUTO_SKIP_SECONDS, autoLeft, autoStep, travelStep, type Travel } from './auto-skip';

const offer = { from: 3, start: 100, end: 190 };

/// Playback that began at the start of the file and has played to `pos`.
const played = (pos: number): Travel => ({ landed: 0, last: pos });
/// Playback that a seek put at `pos`.
const sought = (pos: number): Travel => ({ landed: pos, last: pos });

describe('travelStep', () => {
  it('lands on the first report and after a restart of playback', () => {
    expect(travelStep(null, 40, 0, false)).toEqual({ landed: 40, last: 40 });
    expect(travelStep({ landed: 0, last: 40 }, 40.1, 0.1, true)).toEqual({ landed: 40.1, last: 40.1 });
  });

  it('keeps where it landed while the film plays', () => {
    let t: Travel | null = null;
    for (let p = 0; p <= 120; p += 0.25) t = travelStep(t, p, 0.25, false);
    expect(t).toEqual({ landed: 0, last: 120 });
  });

  it('takes a late report for playback when that much could have played', () => {
    // The interface was busy for three seconds: three seconds of film went by.
    expect(travelStep({ landed: 0, last: 100 }, 103, 3.05, false).landed).toBe(0);
    // The same move with a tenth of a second to make it in is a seek.
    expect(travelStep({ landed: 0, last: 100 }, 103, 0.1, false).landed).toBe(103);
  });

  it('lands on a move back', () => {
    expect(travelStep({ landed: 0, last: 100 }, 90, 0.1, false)).toEqual({ landed: 90, last: 90 });
    // A frame back after a landing is not one.
    expect(travelStep({ landed: 0, last: 100 }, 99.9, 0.1, false).landed).toBe(0);
  });
});

describe('autoStep', () => {
  it('starts when the film plays into the offer, and takes it after the countdown', () => {
    let s = autoStep(null, offer, 100.3, played(100.3));
    expect(s).toEqual({ auto: { from: 3, start: 100.3, last: 100.3 }, fire: false });
    for (let p = 101; p < 105; p += 0.5) {
      s = autoStep(s.auto, offer, p, played(p));
      expect(s.fire).toBe(false);
    }
    s = autoStep(s.auto, offer, 100.3 + AUTO_SKIP_SECONDS, played(100.3 + AUTO_SKIP_SECONDS));
    expect(s).toEqual({ auto: null, fire: true });
  });

  it('starts whenever the offer appears, if the film played into it', () => {
    // Found by its sound twelve seconds in, a menu closed over it, a next
    // episode that arrived: the button comes late and still counts down.
    expect(autoStep(null, offer, 112, played(112)).auto).toEqual({ from: 3, start: 112, last: 112 });
  });

  it('starts for a file that opens on its opening', () => {
    const atStart = { from: 3, start: 0, end: 90 };
    expect(autoStep(null, atStart, 6, { landed: 0.04, last: 6 }).auto).toEqual({ from: 3, start: 6, last: 6 });
  });

  it('does not start for a seek into the middle of the offer', () => {
    expect(autoStep(null, offer, 130, sought(130))).toEqual({ auto: null, fire: false, why: 'sought' });
    // Nor later, while the film plays on from where the seek put it.
    expect(autoStep(null, offer, 140, { landed: 130, last: 140 }).why).toBe('sought');
    // Before it, nothing is offered yet.
    expect(autoStep(null, offer, 99, played(99))).toEqual({ auto: null, fire: false });
  });

  it('starts after a seek to before the offer, once the film plays into it', () => {
    expect(autoStep(null, offer, 100.2, { landed: 80, last: 100.2 }).auto).not.toBeNull();
  });

  it('does not start with too little left to skip', () => {
    expect(autoStep(null, offer, 185, played(185))).toEqual({ auto: null, fire: false, why: 'late' });
    expect(autoStep(null, offer, 183.9, played(183.9)).auto).not.toBeNull();
  });

  it('stops when the offer goes away or is no longer to be taken', () => {
    expect(autoStep({ from: 3, start: 100, last: 101.8 }, null, 102, played(102))).toEqual({ auto: null, fire: false });
  });

  it('restarts from a step back inside the offer', () => {
    expect(autoStep({ from: 3, start: 104, last: 104.5 }, offer, 101, sought(101)).auto).toEqual({ from: 3, start: 101, last: 101 });
  });

  it('stops for a seek forward inside the offer instead of counting it', () => {
    expect(autoStep({ from: 3, start: 100, last: 101 }, offer, 110, sought(110))).toEqual({ auto: null, fire: false, stopped: true, why: 'seek' });
  });

  it('counts a late report as playback, and takes the offer on it', () => {
    // Three seconds without a report, then one past the countdown's end.
    expect(autoStep({ from: 3, start: 100, last: 102 }, offer, 105.4, played(105.4))).toEqual({ auto: null, fire: true });
  });

  it('goes on through a restart of playback in place', () => {
    // A track switch refreshes the picture where it is: a landing, not a seek.
    expect(autoStep({ from: 3, start: 100, last: 102 }, offer, 102.1, sought(102.1)).auto).toEqual({ from: 3, start: 100, last: 102.1 });
  });

  it('belongs to one offer: another one starts its own', () => {
    expect(autoStep({ from: 2, start: 50, last: 50 }, offer, 100.5, played(100.5)).auto).toEqual({ from: 3, start: 100.5, last: 100.5 });
  });
});

describe('autoLeft', () => {
  it('counts down in shares and whole seconds, never below one second', () => {
    expect(autoLeft({ from: 3, start: 100, last: 100 }, 100)).toEqual({ share: 1, seconds: 5 });
    expect(autoLeft({ from: 3, start: 100, last: 100 }, 102.5)).toEqual({ share: 0.5, seconds: 3 });
    expect(autoLeft({ from: 3, start: 100, last: 100 }, 104.9).seconds).toBe(1);
  });
});
