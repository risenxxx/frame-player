/**
 * What a wheel event over the video asks for: volume, a seek, or nothing yet.
 *
 * Pure — no DOM, no timers, no mpv — because the rules are the kind that break
 * quietly. The gesture's channel is chosen once and held, or diagonal finger
 * motion flips it from event to event and seeking bleeds into volume; Shift
 * pressed or released part-way is the one thing that re-decides it; and Shift
 * only counts when the event brings no horizontal delta of its own.
 * `input.svelte.ts` owns the timer that ends a gesture and the verbs the
 * result is handed to.
 */

/// What the vertical wheel does. Shift+wheel does the other one.
export type WheelMode = 'volume' | 'seek';

/// `scrub` is a real horizontal delta — a tilt wheel, a trackpad swipe — at the
/// continuous rate. `notch` is a vertical wheel asked to seek (in seek mode, or
/// with Shift in volume mode), at the viewer's seconds per notch.
export type WheelChannel = 'volume' | 'scrub' | 'notch';

export type WheelResult = { volume: number } | { seek: number } | null;

/**
 * How an event's deltas relate to the hand that made them, per axis.
 *
 * `invertedX`/`invertedY`: the system turned the delta around before the page saw
 * it — macOS "natural scrolling" — so an upward gesture arrives as `deltaY > 0`.
 * This used to be one `mac` flag: on macOS, every event was taken as turned
 * around. That holds for a trackpad with natural scrolling on, and is wrong for
 * anyone who turned it off, and for a mouse whose wheel a utility (BetterMouse,
 * Scroll Reverser…) runs the classic way while the trackpad stays natural — the
 * page cannot tell which device an event came from. So the input side now reads
 * WebKit's own answer per event and lets the viewer turn either axis around.
 *
 * `reverseY` is the viewer's own vertical reverse on its own, for the one
 * delta no system turns around: Chromium's Shift+wheel `deltaY` (see the notch
 * branch of `WheelGesture.feed`).
 *
 * `sensX`/`sensY` scale the deltas: the vertical wheel and the horizontal one
 * (a tilt or thumb wheel, a sideways swipe) are separate devices and rarely
 * want the same rate. Only where the rate is not already a setting of its own:
 * the volume, the scrub and the speed take it, the notch seek does not — its
 * seconds per notch is the "Wheel seek step", and two settings must not drive
 * one quantity.
 *
 * Both follow the wheel the hand turned, not the axis the event arrived on: a
 * Shift-held vertical wheel is the vertical wheel's reverse and rate, whether
 * the engine hands it over as `deltaY` (Chromium, WebView2) or as `deltaX`
 * (WebKit on macOS, and Skathi on a Mac), or Skathi on Windows, whose sideways
 * Shift `unshiftSideways` turns back into `deltaY`.
 */
export interface WheelFeel {
  invertedX: boolean;
  invertedY: boolean;
  reverseY: boolean;
  sensX: number;
  sensY: number;
}

/// What the viewer set per axis: turn it around on top of what the system says,
/// and how fast it goes, in percent.
export interface WheelPrefs {
  reverseX: boolean;
  reverseY: boolean;
  sensX: number;
  sensY: number;
}

export const DEFAULT_WHEEL_PREFS: WheelPrefs = { reverseX: false, reverseY: false, sensX: 100, sensY: 100 };

/// The sensitivity slider's stops, in percent. Uneven on purpose: the useful
/// end for a free-spinning thumb wheel is far below 100, where a step of 5 is a
/// big change, and above 100 nobody can tell 130 from 140.
export const WHEEL_SENS_STEPS = [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 120, 150, 200, 250, 300, 400] as const;

/// The stop nearest to a percentage, by index — what the slider stands on.
export function wheelSensIndex(pct: number): number {
  let best = 0;
  for (let i = 1; i < WHEEL_SENS_STEPS.length; i++) {
    if (Math.abs(WHEEL_SENS_STEPS[i] - pct) < Math.abs(WHEEL_SENS_STEPS[best] - pct)) best = i;
  }
  return best;
}

/// A kept sensitivity is one of the slider's stops: a hand-edited number lands
/// on the nearest one, and anything that is not a number — a missing field,
/// `null`, `""`, `true`, all of which `Number()` would take for 0 or 1 — on 100.
export function cleanSens(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? WHEEL_SENS_STEPS[wheelSensIndex(value)] : 100;
}

/**
 * Whether the system turned this event around. WebKit says so per event
 * (`webkitDirectionInvertedFromDevice`, from `NSEvent.isDirectionInvertedFromDevice`),
 * which follows the "natural scrolling" setting and the device the event came
 * from. Chromium has no such field; there, and wherever it is missing, the
 * platform's usual answer stands — on macOS, turned around. Skathi passes
 * the flag through on macOS since 44b05b55 (argon-chat/skathi#231), from the
 * scroll that produced the event, momentum included, and leaves it out on
 * Windows as Chromium does; an event the page makes itself
 * (`new WheelEvent`) lacks it and takes the fallback.
 */
export function systemInverted(e: { webkitDirectionInvertedFromDevice?: unknown }, fallback: boolean): boolean {
  const flag = e.webkitDirectionInvertedFromDevice;
  return typeof flag === 'boolean' ? flag : fallback;
}

/// One event's feel: the system's answer, turned around again where the viewer
/// asked, and the rates as factors.
export function wheelFeel(inverted: boolean, p: WheelPrefs): WheelFeel {
  return {
    invertedX: inverted !== p.reverseX,
    invertedY: inverted !== p.reverseY,
    reverseY: p.reverseY,
    sensX: p.sensX / 100,
    sensY: p.sensY / 100,
  };
}

const unitScale = (deltaMode: number) => (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  /// deltaMode: 0 — pixels, 1 — lines, 2 — pages.
  deltaMode: number;
  shiftKey: boolean;
}

// Volume accumulates by delta rather than a fixed step per event: a trackpad
// fires dozens of tiny events per gesture, and a step for each drove the
// volume to the ceiling.
// The quantum is small (20 px = 1 unit) — otherwise the trackpad stays silent
// until a whole step accumulates, which feels like lag. A mouse wheel notch
// in Chromium is 100 px, so the familiar 5 units per notch is preserved.
export const PX_PER_VOLUME_UNIT = 20;
// Seeking by horizontal gesture: 20 px = 1 s, so a wheel notch tilted
// sideways (100 px) gives the same 5 s as an arrow key.
export const PX_PER_SEEK_SECOND = 20;
/// One notch of a mouse wheel, which the seconds-per-notch setting is counted in.
export const NOTCH_PX = 100;

/// Shift held over a vertical wheel: a mouse has one wheel, so this is its
/// horizontal scroll — and it does not arrive as one. Both engines report it
/// as `deltaY` with `shiftKey` set and do the remap further down their own
/// scrolling code, which never runs over the video, because nothing there
/// scrolls. So the remap is ours. Only when the event brings no horizontal
/// delta of its own, since a tilt wheel, a Windows precision touchpad's
/// two-finger swipe and a mac trackpad are all already right, and Shift is
/// routinely held while scrolling one.
function shiftedOf(e: WheelInput) {
  return e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX);
}

/**
 * Skathi on Windows hands a Shift-held vertical wheel over sideways — `deltaX`,
 * `deltaY` 0 — where Chromium and WebView2 keep it as `deltaY` with Shift set
 * (gpui swaps the axes in `handle_mouse_wheel_msg` when Shift is down, with
 * the vertical sign: down is `deltaX > 0`, as it is `deltaY > 0`). Left so, it
 * would be a scrub at the continuous rate rather than "the other one" the
 * setting promises. `sideways` is that engine's case (Windows); this puts the
 * event back in the shape the rest of the file reads. A tilt wheel or a
 * touchpad's sideways swipe with Shift held comes the same way and is taken
 * the same way: on that system Shift turns every wheel event sideways, so the
 * event cannot say which it was.
 */
export function unshiftSideways(e: WheelInput, sideways: boolean): WheelInput {
  if (!sideways || !e.shiftKey || e.deltaY !== 0 || e.deltaX === 0) return e;
  return { deltaX: 0, deltaY: e.deltaX, deltaMode: e.deltaMode, shiftKey: true };
}

/**
 * Which channel an event opens. `null` while the motion is too small to tell:
 * the first events of a gesture are almost always noisy and can point the
 * wrong way.
 */
export function wheelChannel(e: WheelInput, mode: WheelMode): WheelChannel | null {
  if (shiftedOf(e)) return mode === 'seek' ? 'volume' : 'notch';
  const ax = Math.abs(e.deltaX);
  const ay = Math.abs(e.deltaY);
  if (Math.max(ax, ay) < 2) return null;
  if (ax > ay) return 'scrub';
  return mode === 'seek' ? 'notch' : 'volume';
}

/**
 * One gesture's state: the locked channel and what has been collected towards
 * the next whole unit. `reset()` is the end of a gesture — the timer in
 * `input`, or the fingers leaving a trackpad.
 */
export class WheelGesture {
  channel: WheelChannel | null = null;
  /// Whether the lock came from Shift rather than from the event's own deltas,
  /// so that letting Shift go can unlock it again.
  shifted = false;
  /// The mode the lock was taken under. The pointer moving onto the seekbar
  /// or the volume slider changes it mid-gesture, and that re-decides the
  /// channel the way Shift does.
  private mode: WheelMode | null = null;
  private accum = 0;

  reset() {
    this.channel = null;
    this.shifted = false;
    this.mode = null;
    this.accum = 0;
  }

  /**
   * `feel` says which axes the system turned around and how fast each is.
   * `notchSeconds` is how far one notch seeks. `canSeek` is false with nothing
   * to seek in — the gesture still locks, so it does not turn into volume.
   */
  feed(e: WheelInput, mode: WheelMode, notchSeconds: number, feel: WheelFeel, canSeek: boolean): WheelResult {
    const scale = unitScale(e.deltaMode);
    const shifted = shiftedOf(e);
    // Shift going down — or coming back up — part-way through a gesture is an
    // explicit ask rather than the diagonal noise the lock exists for, so it
    // re-decides the channel instead of waiting the gesture out. The
    // accumulator goes with it, or the fraction of a second already collected
    // lands as volume, and the other way round. The mode changing is the same
    // kind of ask: the pointer crossing onto the seekbar or the volume slider.
    if (shifted !== this.shifted || mode !== this.mode) {
      this.shifted = shifted;
      this.mode = mode;
      this.channel = null;
      this.accum = 0;
    }
    if (this.channel === null) {
      this.channel = wheelChannel(e, mode);
      if (this.channel === null) return null;
    }

    if (this.channel === 'scrub') {
      if (!canSeek) return null;
      // A *real* horizontal delta turned around by "natural scrolling" arrives
      // as deltaX < 0 for a rightward gesture, which feels like "forward".
      // With Shift held it is the vertical wheel the engine turned sideways
      // (WebKit on macOS), so the vertical wheel's reverse and rate. A sideways
      // swipe with Shift held is taken the same way: the event cannot say which
      // it was, and at equal settings the two give the same result.
      const vertical = e.shiftKey;
      const inverted = vertical ? feel.invertedY : feel.invertedX;
      const sens = vertical ? feel.sensY : feel.sensX;
      this.accum += (inverted ? -e.deltaX : e.deltaX) * scale * sens;
      const secs = Math.trunc(this.accum / PX_PER_SEEK_SECOND);
      if (!secs) return null;
      this.accum -= secs * PX_PER_SEEK_SECOND;
      return { seek: secs };
    }

    const py = e.deltaY * scale;
    if (this.channel === 'notch') {
      if (!canSeek) return null;
      // Two directions, chosen on purpose. Shift+wheel is a horizontal scroll,
      // so it goes the browsers' way — down becomes right, hence forward — and
      // `deltaY > 0` means "down" on both platforms whatever "natural
      // scrolling" says, so it needs no platform branch; the viewer's vertical
      // reverse still applies, since it is the vertical wheel being turned. A
      // plain vertical wheel asked to seek goes the way it goes for volume — up
      // is more — which is also mpv's own binding (WHEEL_UP is a seek forward).
      // No sensitivity here: the seconds per notch are their own setting.
      this.accum += shifted ? (feel.reverseY ? -py : py) : feel.invertedY ? py : -py;
      const pxPerSecond = NOTCH_PX / notchSeconds;
      const secs = Math.trunc(this.accum / pxPerSecond);
      if (!secs) return null;
      this.accum -= secs * pxPerSecond;
      return { seek: secs };
    }

    // Turned around by "natural scrolling", an upward gesture is deltaY > 0 —
    // the opposite sign to a classic wheel.
    this.accum += (feel.invertedY ? py : -py) * feel.sensY;
    const steps = Math.trunc(this.accum / PX_PER_VOLUME_UNIT);
    if (!steps) return null;
    this.accum -= steps * PX_PER_VOLUME_UNIT;
    return { volume: steps };
  }
}

/**
 * The wheel as playback speed: over the speed control on the bar, or anywhere
 * with the modifier the viewer chose. One rung of the speed ladder per notch,
 * up (or right) is faster, and a trackpad's small deltas collect towards a
 * notch the way they do for volume.
 *
 * Each axis follows its own rule. It used to take the larger delta and apply
 * the vertical sign to it, which is right for Shift+wheel — macOS hands a
 * Shift-held vertical wheel over as `deltaX` — but turned a real horizontal
 * gesture the opposite way to the seekbar's scrub.
 */
export class SpeedWheel {
  private accum = 0;

  reset() {
    this.accum = 0;
  }

  /// Rungs to move: positive is faster.
  feed(e: WheelInput, feel: WheelFeel): number {
    const scale = unitScale(e.deltaMode);
    const ax = Math.abs(e.deltaX);
    const ay = Math.abs(e.deltaY);
    let px: number;
    if (ay >= ax) px = (feel.invertedY ? e.deltaY : -e.deltaY) * feel.sensY;
    // A vertical wheel the system turned sideways because Shift is held: still
    // the vertical wheel, with its sign and its rate.
    else if (e.shiftKey) px = (feel.invertedY ? e.deltaX : -e.deltaX) * feel.sensY;
    else px = (feel.invertedX ? -e.deltaX : e.deltaX) * feel.sensX;
    this.accum += px * scale;
    const steps = Math.trunc(this.accum / NOTCH_PX);
    if (!steps) return 0;
    this.accum -= steps * NOTCH_PX;
    return steps;
  }
}

/// Which modifier turns the wheel into speed anywhere over the video. Not Ctrl
/// alone (the zoom) and not Shift alone (the other axis).
export type SpeedWheelMod = 'off' | 'alt' | 'ctrlShift';

export function speedModHeld(e: { altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }, mod: SpeedWheelMod): boolean {
  if (mod === 'alt') return e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
  if (mod === 'ctrlShift') return e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  return false;
}


/// A gesture ends when no event has come for this long (Skathi's own gap between two gestures).
export const RAIL_GESTURE_GAP_MS = 180;
/// An event decides a gesture's direction by itself when one part is at least twice the other and this
/// long (a mouse wheel's notch, a swipe's firm event); one that does not is added up with the next,
/// and the sum decides once it has travelled `RAIL_DECIDE_PX` (|x| + |y|).
export const RAIL_CLEAR_PX = 4;
export const RAIL_DECIDE_PX = 40;

/**
 * Which way a wheel gesture over a home rail goes: `across` (the rail, by the sideways delta) or
 * `down` (the page, or the rail where the page does not scroll, by the vertical delta), decided by
 * the gesture's first clear event or by what it travelled until then, and held to its end; what it
 * travelled before the decision is handed over with it, so nothing is lost.
 *
 * Why the page decides it and not the engine: Skathi moves a box that scrolls only sideways by the
 * vertical delta as well, and in a swipe across the momentum's up-and-down part took the rail back
 * (beta.67, the rail swinging back to its start).
 */
export class RailWheel {
  private axis: 'across' | 'down' | null = null;
  private last = -Infinity;
  private x = 0;
  private y = 0;

  route(dx: number, dy: number, now: number): { way: 'across' | 'down' | null; by: number } {
    if (now - this.last > RAIL_GESTURE_GAP_MS) {
      this.axis = null;
      this.x = 0;
      this.y = 0;
    }
    this.last = now;
    if (this.axis === 'across') return { way: 'across', by: dx };
    if (this.axis === 'down') return { way: 'down', by: dy };
    this.x += dx;
    this.y += dy;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    if (ax >= RAIL_CLEAR_PX && ax >= 2 * ay) this.axis = 'across';
    else if (ay >= RAIL_CLEAR_PX && ay >= 2 * ax) this.axis = 'down';
    else if (Math.abs(this.x) + Math.abs(this.y) >= RAIL_DECIDE_PX) this.axis = Math.abs(this.x) > Math.abs(this.y) ? 'across' : 'down';
    else return { way: null, by: 0 };
    return { way: this.axis, by: this.axis === 'across' ? this.x : this.y };
  }
}

/**
 * Which of two nested scroll boxes a wheel gesture moves: the one it started over, to its end, as a
 * browser latches it. Skathi gives each event to the innermost box under the pointer, so a page
 * scrolled under a still pointer handed the rest of the gesture to a box that arrived under it (the
 * report's log, beta.85). A new gesture — no event for `RAIL_GESTURE_GAP_MS` — starts over the box
 * the pointer is on.
 */
export class WheelLatch<T> {
  private owner: T | null = null;
  private last = -Infinity;
  /// The event just routed began a gesture.
  started = false;

  route(over: T, now: number): T {
    const owner = this.owner === null || now - this.last > RAIL_GESTURE_GAP_MS ? over : this.owner;
    this.started = owner !== this.owner || now - this.last > RAIL_GESTURE_GAP_MS;
    this.owner = owner;
    this.last = now;
    return owner;
  }
}
