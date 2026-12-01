import { describe, expect, it } from 'vitest';

import {
  DEFAULT_WHEEL_PREFS,
  SpeedWheel,
  WHEEL_SENS_STEPS,
  WheelGesture,
  speedModHeld,
  systemInverted,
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
    expect(wheelFeel(true, prefs({ reverseY: true }))).toEqual({ invertedX: true, invertedY: false, sensX: 1, sensY: 1 });
    expect(wheelFeel(false, prefs({ reverseX: true }))).toEqual({ invertedX: true, invertedY: false, sensX: 1, sensY: 1 });
  });

  it('gives a classic mouse on macOS the classic direction: up is louder, right is forward', () => {
    // A mouse a utility runs the classic way while the trackpad stays natural:
    // WebKit says the event was not turned around.
    expect(run([ev(0, -100)], 'volume', 5, false)).toEqual([{ volume: 5 }]);
    const g = new WheelGesture();
    expect(g.feed(ev(100, 0), 'volume', 5, wheelFeel(false, DEFAULT_WHEEL_PREFS), true)).toEqual({ seek: 5 });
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

  it('scales the notch seek with the vertical sensitivity too', () => {
    const feel = wheelFeel(false, prefs({ sensY: 50 }));
    expect(new WheelGesture().feed(ev(0, -100), 'seek', 10, feel, true)).toEqual({ seek: 5 });
  });

  it('stands the slider on the nearest stop', () => {
    expect(WHEEL_SENS_STEPS[wheelSensIndex(100)]).toBe(100);
    expect(WHEEL_SENS_STEPS[wheelSensIndex(1)]).toBe(5);
    expect(WHEEL_SENS_STEPS[wheelSensIndex(130)]).toBe(120);
    expect(WHEEL_SENS_STEPS[wheelSensIndex(10_000)]).toBe(400);
  });
});
