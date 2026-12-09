import { describe, expect, it } from 'vitest';
import { AUTO_SKIP_SECONDS, autoLeft, autoStep } from './auto-skip';

const offer = { from: 3, start: 100 };

describe('autoStep', () => {
  it('starts when the film plays into the offer, and takes it after the countdown', () => {
    let s = autoStep(null, offer, 100.3);
    expect(s).toEqual({ auto: { from: 3, start: 100.3, last: 100.3 }, fire: false });
    for (let p = 101; p < 105; p += 0.5) {
      s = autoStep(s.auto, offer, p);
      expect(s.fire).toBe(false);
    }
    s = autoStep(s.auto, offer, 100.3 + AUTO_SKIP_SECONDS);
    expect(s).toEqual({ auto: null, fire: true });
  });

  it('does not start for a seek into the middle of the offer', () => {
    expect(autoStep(null, offer, 130).auto).toBeNull();
    expect(autoStep(null, offer, 99).auto).toBeNull();
  });

  it('stops when the offer goes away or is no longer to be taken', () => {
    expect(autoStep({ from: 3, start: 100, last: 101.8 }, null, 102)).toEqual({ auto: null, fire: false });
  });

  it('restarts from a step back inside the offer', () => {
    expect(autoStep({ from: 3, start: 104, last: 104.5 }, offer, 101).auto).toEqual({ from: 3, start: 101, last: 101 });
  });

  it('stops for a seek forward inside the offer instead of counting it', () => {
    expect(autoStep({ from: 3, start: 100, last: 101 }, offer, 110)).toEqual({ auto: null, fire: false, stopped: true });
    // Inside the arming window too: stopped for good, which the caller keeps.
    expect(autoStep({ from: 3, start: 100, last: 100 }, offer, 101.6)).toEqual({ auto: null, fire: false, stopped: true });
  });

  it('belongs to one offer: another one starts its own', () => {
    expect(autoStep({ from: 2, start: 50, last: 50 }, offer, 100.5).auto).toEqual({ from: 3, start: 100.5, last: 100.5 });
  });
});

describe('autoLeft', () => {
  it('counts down in shares and whole seconds, never below one second', () => {
    expect(autoLeft({ from: 3, start: 100, last: 100 }, 100)).toEqual({ share: 1, seconds: 5 });
    expect(autoLeft({ from: 3, start: 100, last: 100 }, 102.5)).toEqual({ share: 0.5, seconds: 3 });
    expect(autoLeft({ from: 3, start: 100, last: 100 }, 104.9).seconds).toBe(1);
  });
});
