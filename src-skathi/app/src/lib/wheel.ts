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
   * `mac` because macOS has already applied "natural scrolling" to the event.
   * `notchSeconds` is how far one notch seeks. `canSeek` is false with nothing
   * to seek in — the gesture still locks, so it does not turn into volume.
   */
  feed(e: WheelInput, mode: WheelMode, notchSeconds: number, mac: boolean, canSeek: boolean): WheelResult {
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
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
      // A *real* horizontal delta is inverted on macOS for the same reason as
      // volume: the system already applied "natural scrolling", so a rightward
      // gesture arrives as deltaX < 0 while it feels like "forward".
      this.accum += (mac ? -e.deltaX : e.deltaX) * scale;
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
      // scrolling" says, so it needs no platform branch. A plain vertical wheel
      // asked to seek goes the way it goes for volume — up is more — which is
      // also mpv's own binding (WHEEL_UP is a seek forward).
      this.accum += shifted ? py : mac ? py : -py;
      const pxPerSecond = NOTCH_PX / notchSeconds;
      const secs = Math.trunc(this.accum / pxPerSecond);
      if (!secs) return null;
      this.accum -= secs * pxPerSecond;
      return { seek: secs };
    }

    // macOS already applied the "natural scrolling" setting to the event, so an
    // upward gesture there is deltaY > 0 — the opposite sign to a Windows wheel.
    this.accum += mac ? py : -py;
    const steps = Math.trunc(this.accum / PX_PER_VOLUME_UNIT);
    if (!steps) return null;
    this.accum -= steps * PX_PER_VOLUME_UNIT;
    return { volume: steps };
  }
}

/**
 * The wheel as playback speed: over the speed control on the bar, or anywhere
 * with the modifier the viewer chose. One rung of the speed ladder per notch,
 * up is faster — the volume's direction, and the same macOS sign — and a
 * trackpad's small deltas collect towards a notch the way they do for volume.
 */
export class SpeedWheel {
  private accum = 0;

  reset() {
    this.accum = 0;
  }

  /// Rungs to move: positive is faster.
  feed(deltaY: number, deltaMode: number, mac: boolean): number {
    const scale = deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1;
    const py = deltaY * scale;
    this.accum += mac ? py : -py;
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
