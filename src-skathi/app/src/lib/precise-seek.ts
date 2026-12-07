/**
 * Precise seeking on the seekbar, as the system's picture in picture has it: while the bar is held, a
 * pointer taken up above it moves the playhead by less than it moves itself, finer the higher it is.
 * Up to `start` px above the bar the movement is the pointer's own (1x); past that threshold it falls
 * evenly, by a constant ratio per pixel, to `PRECISE_MIN` at `full` px further up (`PRECISE_FULL_PX`
 * for the place) and stays there. The drag is relative from the press on (the press itself puts the playhead under the
 * pointer, as before), so taking the pointer up or down, across the threshold or back, never makes the
 * playhead jump.
 *
 * Where precise seeking is switched off (`PrecisePrefs`) none of this applies: the drag is absolute,
 * the playhead under the pointer wherever the pointer is (`seek.svelte.ts`).
 */

/// How far past the threshold the finest scale is reached, in CSS px, by place. The mini player's bar
/// sits near the bottom of a small picture: 40 + 200 px put ×0.1 out of reach of most mini players, so
/// there it is reached at 40 + 80 = 120 px above the bar (the owner, 2026-12-07).
export const PRECISE_FULL_PX: Record<'window' | 'mini', number> = { window: 200, mini: 80 };
/// The finest scale: a tenth of the pointer's movement.
export const PRECISE_MIN = 0.1;

/// The share of the pointer's horizontal movement the playhead takes, `lift` px above the bar, when the
/// precise drag begins `start` px above it.
export function preciseFactor(lift: number, start = 0, full = PRECISE_FULL_PX.window): number {
  const past = lift - Math.max(0, start);
  if (!(past > 0)) return 1;
  const k = Math.min(1, past / Math.max(1, full));
  return PRECISE_MIN ** k;
}

/// Whether a pointer `lift` px above the bar is past the threshold: the drag is the precise one.
export function pastThreshold(lift: number, start: number): boolean {
  return lift > Math.max(0, start);
}

/// One drag: where the playhead is (a share of the bar), moved by each pointer move.
export class PreciseDrag {
  frac: number;
  private lastX: number;
  readonly start: number;
  readonly full: number;

  constructor(frac: number, x: number, start = 0, full = PRECISE_FULL_PX.window) {
    this.frac = Math.min(1, Math.max(0, frac));
    this.lastX = x;
    this.start = start;
    this.full = full;
  }

  /// The pointer at `x` (px), `lift` px above the bar whose track is `width` px wide.
  move(x: number, lift: number, width: number): number {
    const dx = x - this.lastX;
    this.lastX = x;
    if (width > 0) this.frac = Math.min(1, Math.max(0, this.frac + (dx / width) * preciseFactor(lift, this.start, this.full)));
    return this.frac;
  }
}

// ---- The settings (Settings → Appearance, the seekbar's card) -------------------------------------

/// Where the seekbar is held: the window's control bar or the mini player's.
export type PrecisePlace = 'window' | 'mini';

export interface PrecisePlacePrefs {
  /// Precise seeking is on here: a drag above the threshold is the finer one.
  on: boolean;
  /// The threshold, px above the bar.
  start: number;
}

export type PrecisePrefs = Record<PrecisePlace, PrecisePlacePrefs>;

/// Off in the window, where a pointer drifting above the bar out of habit made the drag precise
/// unasked (ROADMAP-v2 V2-15); on in the mini player, whose bar is short enough to want it. The window's
/// threshold, for whoever switches it on, is the top of the roadmap's 60–80 px: the habit it guards
/// against is a pointer well above the bar. The mini player's bar sits near the bottom of a small
/// picture, so its threshold is lower, or the finest scale would be out of reach.
export const PRECISE_DEFAULTS: PrecisePrefs = {
  window: { on: false, start: 80 },
  mini: { on: true, start: 40 },
};

/// The threshold slider: 0 (the first pixel, as before the threshold existed) to 160 px, by 5.
export const PRECISE_START_MAX = 160;
export const PRECISE_START_STEP = 5;

/// A switch as stored: `1` or `0`; anything else, a missing key included, is the default.
export function loadPreciseOn(stored: string | null, fallback: boolean): boolean {
  if (stored === '1') return true;
  if (stored === '0') return false;
  return fallback;
}

/// A threshold as stored, in px: a number within the slider's range, on its step; anything else is the
/// default.
export function loadPreciseStart(stored: string | null, fallback: number): number {
  if (stored === null || stored.trim() === '') return fallback;
  const n = Number(stored);
  if (!Number.isFinite(n)) return fallback;
  return clampPreciseStart(n);
}

export function clampPreciseStart(n: number): number {
  const stepped = Math.round(n / PRECISE_START_STEP) * PRECISE_START_STEP;
  return Math.min(PRECISE_START_MAX, Math.max(0, stepped));
}
