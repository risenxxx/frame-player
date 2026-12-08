import { describe, expect, it } from 'vitest';

import {
  DEFAULT_WHEEL_PREFS,
  SpeedWheel,
  WHEEL_SENS_STEPS,
  WheelGesture,
  WheelLatch,
  RAIL_GESTURE_GAP_MS,
  cleanSens,
  speedModHeld,
  systemInverted,
  unshiftSideways,
  wheelChannel,
  wheelFeel,
  wheelSensIndex,
  type WheelInput,
  type WheelMode,
  type WheelPrefs,
} from './wheel';

const ev = (deltaX: number, deltaY: number, shiftKey = false, deltaMode = 0): WheelInput => ({
  deltaX,
  deltaY,
  deltaMode,
  shiftKey,
});

/// Nothing turned around (a Windows wheel, a classic mouse on macOS), and
/// everything turned around (a trackpad under natural scrolling), at 100 %.
const WIN = wheelFeel(false, DEFAULT_WHEEL_PREFS);
const MAC = wheelFeel(true, DEFAULT_WHEEL_PREFS);
const prefs = (p: Partial<WheelPrefs>): WheelPrefs => ({ ...DEFAULT_WHEEL_PREFS, ...p });

/// A gesture fed a list of events on Windows with a file open, step 5 s.
function run(events: WheelInput[], mode: WheelMode = 'volume', step = 5, mac = false) {
  const g = new WheelGesture();
  return events.map((e) => g.feed(e, mode, step, mac ? MAC : WIN, true));
}

describe('wheelChannel', () => {
  it('reads the vertical wheel as the setting says', () => {
    expect(wheelChannel(ev(0, -100), 'volume')).toBe('volume');
    expect(wheelChannel(ev(0, -100), 'seek')).toBe('notch');
  });

  it('gives Shift+wheel the other one', () => {
    expect(wheelChannel(ev(0, 100, true), 'volume')).toBe('notch');
    expect(wheelChannel(ev(0, 100, true), 'seek')).toBe('volume');
  });

  it('keeps a real horizontal delta a continuous scrub in either mode', () => {
    expect(wheelChannel(ev(30, 2), 'volume')).toBe('scrub');
    expect(wheelChannel(ev(30, 2), 'seek')).toBe('scrub');
  });

  it('stands aside for Shift when the event has its own horizontal delta', () => {
    // A trackpad swipe with Shift held is still a swipe.
    expect(wheelChannel(ev(30, 2, true), 'volume')).toBe('scrub');
    expect(wheelChannel(ev(30, 2, true), 'seek')).toBe('scrub');
  });

  it('waits out motion too small to tell', () => {
    expect(wheelChannel(ev(1, 1), 'volume')).toBeNull();
    expect(wheelChannel(ev(0, 1.5), 'seek')).toBeNull();
  });
});

describe('WheelGesture', () => {
  it('keeps five volume units per Windows notch, up is louder', () => {
    expect(run([ev(0, -100), ev(0, 100)])).toEqual([{ volume: 5 }, { volume: -5 }]);
  });

  it('turns the macOS sign around for volume', () => {
    expect(run([ev(0, 100)], 'volume', 5, true)).toEqual([{ volume: 5 }]);
  });

  it('seeks the chosen seconds per notch in seek mode, up is forward', () => {
    expect(run([ev(0, -100)], 'seek', 1)).toEqual([{ seek: 1 }]);
    expect(run([ev(0, -100)], 'seek', 5)).toEqual([{ seek: 5 }]);
    expect(run([ev(0, -100), ev(0, 100)], 'seek', 30)).toEqual([{ seek: 30 }, { seek: -30 }]);
    expect(run([ev(0, 100)], 'seek', 10, true)).toEqual([{ seek: 10 }]);
  });

  it('collects a trackpad\'s small deltas into whole seconds', () => {
    // 1 s per notch is 100 px a second: four 30 px events make one second and
    // carry the rest.
    expect(run([ev(0, -30), ev(0, -30), ev(0, -30), ev(0, -30)], 'seek', 1)).toEqual([
      null,
      null,
      null,
      { seek: 1 },
    ]);
  });

  it('applies the notch step to Shift+wheel in volume mode, down is forward', () => {
    // Shift+wheel is the mouse's horizontal scroll: down becomes right, on
    // both platforms, since `deltaY` is not flipped by natural scrolling.
    expect(run([ev(0, 100, true)], 'volume', 10)).toEqual([{ seek: 10 }]);
    expect(run([ev(0, 100, true)], 'volume', 10, true)).toEqual([{ seek: 10 }]);
    expect(run([ev(0, -100, true)], 'volume', 1)).toEqual([{ seek: -1 }]);
  });

  it('makes Shift+wheel the volume in seek mode', () => {
    expect(run([ev(0, -100, true)], 'seek')).toEqual([{ volume: 5 }]);
  });

  it('scrubs a real horizontal delta at 20 px a second whatever the step', () => {
    expect(run([ev(100, 0)], 'seek', 30)).toEqual([{ seek: 5 }]);
    expect(run([ev(100, 0)], 'volume', 1)).toEqual([{ seek: 5 }]);
    // macOS: a rightward swipe arrives as deltaX < 0.
    expect(run([ev(-100, 0)], 'volume', 5, true)).toEqual([{ seek: 5 }]);
  });

  it('holds the channel through diagonal noise', () => {
    // Starts horizontal, then drifts vertical: still a scrub, never volume.
    const out = run([ev(40, 0), ev(10, 30), ev(5, 40)]);
    expect(out.every((r) => r === null || 'seek' in r)).toBe(true);
  });

  it('re-decides at once when Shift goes down mid-gesture, dropping what was collected', () => {
    const g = new WheelGesture();
    // 15 px of volume collected — not yet a unit.
    expect(g.feed(ev(0, -15), 'volume', 5, WIN, true)).toBeNull();
    // Shift: now a seek, and the 15 px do not leak into it.
    expect(g.feed(ev(0, 20, true), 'volume', 5, WIN, true)).toEqual({ seek: 1 });
    expect(g.channel).toBe('notch');
  });

  it('re-decides again when Shift comes back up', () => {
    const g = new WheelGesture();
    g.feed(ev(0, 100, true), 'seek', 5, WIN, true);
    expect(g.channel).toBe('volume');
    expect(g.feed(ev(0, -100), 'seek', 5, WIN, true)).toEqual({ seek: 5 });
    expect(g.channel).toBe('notch');
  });

  it('does not let Shift take over a swipe that brings its own horizontal delta', () => {
    const g = new WheelGesture();
    g.feed(ev(40, 0), 'volume', 5, WIN, true);
    g.feed(ev(40, 2, true), 'volume', 5, WIN, true);
    expect(g.channel).toBe('scrub');
  });

  it('locks to a seek with nothing to seek, rather than falling through to volume', () => {
    const g = new WheelGesture();
    expect(g.feed(ev(0, -100), 'seek', 5, WIN, false)).toBeNull();
    expect(g.channel).toBe('notch');
    expect(g.feed(ev(100, 0, true), 'volume', 5, WIN, false)).toBeNull();
  });

  it('re-decides when the pointer moves onto the seekbar mid-gesture, dropping what was collected', () => {
    // Volume over the video, then the same gesture reaches the seekbar, which
    // asks for a seek: the 15 px collected towards volume do not leak into it.
    const g = new WheelGesture();
    expect(g.feed(ev(0, -15), 'volume', 5, WIN, true)).toBeNull();
    expect(g.feed(ev(0, -100), 'seek', 5, WIN, true)).toEqual({ seek: 5 });
    expect(g.channel).toBe('notch');
    // And back off it.
    expect(g.feed(ev(0, -100), 'volume', 5, WIN, true)).toEqual({ volume: 5 });
  });

  it('counts lines and pages in pixels', () => {
    // Three lines of 16 px.
    expect(run([ev(0, -3, false, 1)], 'volume')).toEqual([{ volume: 2 }]);
  });

  it('starts afresh after reset', () => {
    const g = new WheelGesture();
    g.feed(ev(100, 0), 'volume', 5, WIN, true);
    g.reset();
    expect(g.feed(ev(0, -100), 'volume', 5, WIN, true)).toEqual({ volume: 5 });
  });
});

describe('SpeedWheel', () => {
  it('moves a rung per notch, up is faster, with the macOS sign turned', () => {
    const w = new SpeedWheel();
    expect(w.feed(ev(0, -100), WIN)).toBe(1);
    expect(w.feed(ev(0, 100), WIN)).toBe(-1);
    expect(w.feed(ev(0, 100), MAC)).toBe(1);
  });

  it('collects small trackpad deltas towards a notch', () => {
    const w = new SpeedWheel();
    expect(w.feed(ev(0, -40), WIN)).toBe(0);
    expect(w.feed(ev(0, -40), WIN)).toBe(0);
    expect(w.feed(ev(0, -40), WIN)).toBe(1);
  });

  it('takes a real horizontal gesture the way the seekbar scrub does: right is faster', () => {
    // A tilt wheel to the right on Windows, a rightward swipe under natural
    // scrolling on macOS. Both used to come out slower on a Mac.
    expect(new SpeedWheel().feed(ev(100, 0), WIN)).toBe(1);
    expect(new SpeedWheel().feed(ev(-100, 0), MAC)).toBe(1);
  });

  it('keeps a Shift-held wheel that arrives sideways the vertical wheel', () => {
    // macOS hands Shift+wheel over as deltaX: still the vertical wheel's sign.
    expect(new SpeedWheel().feed(ev(100, 0, true), MAC)).toBe(1);
    expect(new SpeedWheel().feed(ev(-100, 0, true), WIN)).toBe(1);
  });

  it('scales each axis by its own sensitivity', () => {
    const feel = wheelFeel(false, prefs({ sensY: 50, sensX: 200 }));
    const v = new SpeedWheel();
    expect(v.feed(ev(0, -100), feel)).toBe(0);
    expect(v.feed(ev(0, -100), feel)).toBe(1);
    expect(new SpeedWheel().feed(ev(100, 0), feel)).toBe(2);
  });

  it('reads only the modifier chosen, and nothing more held with it', () => {
    const k = (alt: boolean, ctrl: boolean, shift: boolean) => ({ altKey: alt, ctrlKey: ctrl, shiftKey: shift, metaKey: false });
    expect(speedModHeld(k(true, false, false), 'alt')).toBe(true);
    expect(speedModHeld(k(true, false, true), 'alt')).toBe(false);
    expect(speedModHeld(k(false, true, true), 'ctrlShift')).toBe(true);
    expect(speedModHeld(k(false, true, false), 'ctrlShift')).toBe(false);
    expect(speedModHeld(k(true, false, false), 'off')).toBe(false);
  });
});

describe('the feel of a wheel', () => {
  it('takes the system\'s answer when WebKit gives one, the platform\'s otherwise', () => {
    expect(systemInverted({ webkitDirectionInvertedFromDevice: false }, true)).toBe(false);
    expect(systemInverted({ webkitDirectionInvertedFromDevice: true }, false)).toBe(true);
    expect(systemInverted({}, true)).toBe(true);
    expect(systemInverted({ webkitDirectionInvertedFromDevice: 1 }, false)).toBe(false);
  });

  it('turns an axis around again where the viewer asked, and only that axis', () => {
    expect(wheelFeel(true, prefs({ reverseY: true }))).toEqual({ invertedX: true, invertedY: false, reverseY: true, sensX: 1, sensY: 1 });
    expect(wheelFeel(false, prefs({ reverseX: true }))).toEqual({ invertedX: true, invertedY: false, reverseY: false, sensX: 1, sensY: 1 });
  });

  it('gives a classic mouse on macOS the classic direction: up is louder, right is forward', () => {
    // A mouse a utility runs the classic way while the trackpad stays natural:
    // WebKit says the event was not turned around.
    expect(run([ev(0, -100)], 'volume', 5, false)).toEqual([{ volume: 5 }]);
    const g = new WheelGesture();
    expect(g.feed(ev(100, 0), 'volume', 5, wheelFeel(false, DEFAULT_WHEEL_PREFS), true)).toEqual({ seek: 5 });
  });

  it('follows the hand on a Mac in every mode once the flag is read', () => {
    // The same upward gesture with natural scrolling on (WebKit, and Skathi
    // since 44b05b55: turned around, deltaY > 0) and off (not, deltaY < 0).
    // The fallback, the platform's usual answer, is what the flag overrides.
    const on = wheelFeel(systemInverted({ webkitDirectionInvertedFromDevice: true }, true), DEFAULT_WHEEL_PREFS);
    const off = wheelFeel(systemInverted({ webkitDirectionInvertedFromDevice: false }, true), DEFAULT_WHEEL_PREFS);
    for (const [feel, dy] of [[on, 100], [off, -100]] as const) {
      expect(new WheelGesture().feed(ev(0, dy), 'volume', 5, feel, true)).toEqual({ volume: 5 });
      expect(new WheelGesture().feed(ev(0, dy), 'seek', 5, feel, true)).toEqual({ seek: 5 });
      expect(new SpeedWheel().feed(ev(0, dy), feel)).toBe(1);
    }
    // Scroll Reverser turns the deltas and leaves the flag as the system set
    // it: the event then says "turned around" over classic deltas, and only
    // the viewer's reverse switch answers that.
    expect(new WheelGesture().feed(ev(0, -100), 'volume', 5, on, true)).toEqual({ volume: -5 });
    const reversed = wheelFeel(systemInverted({ webkitDirectionInvertedFromDevice: true }, true), prefs({ reverseY: true }));
    expect(new WheelGesture().feed(ev(0, -100), 'volume', 5, reversed, true)).toEqual({ volume: 5 });
  });

  it('reverses on the viewer\'s word', () => {
    const g = new WheelGesture();
    expect(g.feed(ev(0, -100), 'volume', 5, wheelFeel(false, prefs({ reverseY: true })), true)).toEqual({ volume: -5 });
  });

  it('slows a free-spinning thumb wheel without touching the notched one', () => {
    const feel = wheelFeel(false, prefs({ sensX: 25 }));
    // 100 px sideways was 5 s; at 25 % it is 1 s, and a 32 px nudge is nothing.
    expect(new WheelGesture().feed(ev(100, 0), 'volume', 5, feel, true)).toEqual({ seek: 1 });
    expect(new WheelGesture().feed(ev(32, 0), 'volume', 5, feel, true)).toBeNull();
    // The vertical wheel keeps its five units a notch.
    expect(new WheelGesture().feed(ev(0, -100), 'volume', 5, feel, true)).toEqual({ volume: 5 });
  });

  it('leaves the notch seek to its own setting, whatever the sensitivity', () => {
    // Seconds per notch is the wheel seek step; the slider does not scale it.
    const feel = wheelFeel(false, prefs({ sensY: 50 }));
    expect(new WheelGesture().feed(ev(0, -100), 'seek', 10, feel, true)).toEqual({ seek: 10 });
    expect(new WheelGesture().feed(ev(0, 100, true), 'volume', 10, feel, true)).toEqual({ seek: 10 });
    // The volume, which has no per-notch setting of its own, does take it:
    // half of five units a notch, the rest carried to the next one.
    const v = new WheelGesture();
    expect(v.feed(ev(0, -100), 'volume', 10, feel, true)).toEqual({ volume: 2 });
    expect(v.feed(ev(0, -100), 'volume', 10, feel, true)).toEqual({ volume: 3 });
  });

  describe('a Shift-held vertical wheel obeys the vertical settings', () => {
    // Chromium and WebView2 hand it over as deltaY with Shift set.
    it('as deltaY (Chromium, WebView2)', () => {
      const rev = wheelFeel(false, prefs({ reverseY: true }));
      const revX = wheelFeel(false, prefs({ reverseX: true }));
      // Down is forward, reversed it is back; the horizontal reverse is not it.
      expect(new WheelGesture().feed(ev(0, 100, true), 'volume', 10, rev, true)).toEqual({ seek: -10 });
      expect(new WheelGesture().feed(ev(0, 100, true), 'volume', 10, revX, true)).toEqual({ seek: 10 });
      // In seek mode it is the volume, reversed with the vertical wheel too.
      expect(new WheelGesture().feed(ev(0, -100, true), 'seek', 5, rev, true)).toEqual({ volume: -5 });
    });

    // WebKit on macOS hands it over as deltaX with Shift set (and so does
    // Skathi on Windows), which reaches the scrub.
    it('as deltaX (WebKit on macOS)', () => {
      const plain = new WheelGesture().feed(ev(-100, 0, true), 'volume', 5, MAC, true);
      expect(plain).toEqual({ seek: 5 });
      const rev = wheelFeel(true, prefs({ reverseY: true }));
      const revX = wheelFeel(true, prefs({ reverseX: true }));
      expect(new WheelGesture().feed(ev(-100, 0, true), 'volume', 5, rev, true)).toEqual({ seek: -5 });
      expect(new WheelGesture().feed(ev(-100, 0, true), 'volume', 5, revX, true)).toEqual({ seek: 5 });
      // And its rate is the vertical one.
      const slowY = wheelFeel(true, prefs({ sensY: 20 }));
      expect(new WheelGesture().feed(ev(-100, 0, true), 'volume', 5, slowY, true)).toEqual({ seek: 1 });
      // A real sideways delta without Shift keeps the horizontal settings.
      expect(new WheelGesture().feed(ev(-100, 0), 'volume', 5, rev, true)).toEqual({ seek: 5 });
      expect(new WheelGesture().feed(ev(-100, 0), 'volume', 5, revX, true)).toEqual({ seek: -5 });
    });

    // Skathi on Windows: deltaX with Shift and deltaY 0, put back into the
    // Chromium shape before it reaches the gesture.
    it('as deltaX with deltaY 0 (Skathi on Windows)', () => {
      const win = (dx: number) => unshiftSideways(ev(dx, 0, true), true);
      expect(win(100)).toEqual(ev(0, 100, true));
      // The other one, as the setting says: a notch seek in volume mode, down
      // is forward; the volume in seek mode, up is louder.
      expect(new WheelGesture().feed(win(100), 'volume', 10, WIN, true)).toEqual({ seek: 10 });
      expect(new WheelGesture().feed(win(-100), 'seek', 5, WIN, true)).toEqual({ volume: 5 });
      // The vertical reverse, not the horizontal one.
      const rev = wheelFeel(false, prefs({ reverseY: true }));
      expect(new WheelGesture().feed(win(100), 'volume', 10, rev, true)).toEqual({ seek: -10 });
      expect(new WheelGesture().feed(win(100), 'volume', 10, wheelFeel(false, prefs({ reverseX: true })), true)).toEqual({ seek: 10 });
      // Only that shape, and only where it is asked for.
      expect(unshiftSideways(ev(100, 0, true), false)).toEqual(ev(100, 0, true));
      expect(unshiftSideways(ev(100, 0), true)).toEqual(ev(100, 0));
      expect(unshiftSideways(ev(100, 3, true), true)).toEqual(ev(100, 3, true));
      expect(unshiftSideways(ev(0, 100, true), true)).toEqual(ev(0, 100, true));
    });

    it('for the speed, in both shapes', () => {
      const rev = wheelFeel(false, prefs({ reverseY: true }));
      expect(new SpeedWheel().feed(ev(0, -100, true), rev)).toBe(-1);
      expect(new SpeedWheel().feed(ev(-100, 0, true), rev)).toBe(-1);
      expect(new SpeedWheel().feed(ev(-100, 0, true), wheelFeel(false, prefs({ reverseX: true })))).toBe(1);
    });
  });

  it('keeps a saved sensitivity only when it is a number', () => {
    expect(cleanSens(50)).toBe(50);
    expect(cleanSens(55)).toBe(50);
    expect(cleanSens(10_000)).toBe(400);
    for (const junk of [null, undefined, '', '50', true, false, NaN, Infinity, {}]) expect(cleanSens(junk)).toBe(100);
  });

  it('stands the slider on the nearest stop', () => {
    expect(WHEEL_SENS_STEPS[wheelSensIndex(100)]).toBe(100);
    expect(WHEEL_SENS_STEPS[wheelSensIndex(1)]).toBe(5);
    expect(WHEEL_SENS_STEPS[wheelSensIndex(130)]).toBe(120);
    expect(WHEEL_SENS_STEPS[wheelSensIndex(10_000)]).toBe(400);
  });
});

describe('WheelLatch', () => {
  it('keeps a gesture on the box it started over when another arrives under the pointer', () => {
    const latch = new WheelLatch<'page' | 'log'>();
    expect(latch.route('page', 0)).toBe('page');
    expect(latch.route('page', 8)).toBe('page');
    // The page scrolled the log under a still pointer: the rest of the swipe, momentum included, is the page's.
    expect(latch.route('log', 16)).toBe('page');
    expect(latch.route('log', 16 + RAIL_GESTURE_GAP_MS)).toBe('page');
  });

  it('gives a new gesture to the box under the pointer', () => {
    const latch = new WheelLatch<'page' | 'log'>();
    latch.route('page', 0);
    expect(latch.route('log', 1 + RAIL_GESTURE_GAP_MS)).toBe('log');
    // …and holds it there when the pointer leaves the log mid-gesture.
    expect(latch.route('page', 10 + RAIL_GESTURE_GAP_MS)).toBe('log');
  });

  it('says which event began a gesture', () => {
    const latch = new WheelLatch<'page' | 'log'>();
    latch.route('log', 0);
    expect(latch.started).toBe(true);
    latch.route('log', 8);
    expect(latch.started).toBe(false);
    latch.route('page', 9 + RAIL_GESTURE_GAP_MS);
    expect(latch.started).toBe(true);
  });
});
