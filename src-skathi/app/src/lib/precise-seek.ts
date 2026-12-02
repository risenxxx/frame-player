/**
 * Precise seeking on the seekbar, as the system's picture in picture has it: while the bar is held, a
 * pointer taken up above it moves the playhead by less than it moves itself, finer the higher it is.
 * At the bar the movement is the pointer's own (1x), and it falls evenly, by a constant ratio per
 * pixel, to `PRECISE_MIN` at `PRECISE_FULL_PX` above the bar and stays there. The drag is relative
 * from the press on (the press itself puts the playhead under the pointer, as before), so taking the
 * pointer up or down never makes the playhead jump.
 */

/// How far above the bar the finest scale is reached, in CSS px.
export const PRECISE_FULL_PX = 200;
/// The finest scale: a tenth of the pointer's movement.
export const PRECISE_MIN = 0.1;

/// The share of the pointer's horizontal movement the playhead takes, `lift` px above the bar.
export function preciseFactor(lift: number): number {
  if (!(lift > 0)) return 1;
  const k = Math.min(1, lift / PRECISE_FULL_PX);
  return PRECISE_MIN ** k;
}

/// One drag: where the playhead is (a share of the bar), moved by each pointer move.
export class PreciseDrag {
  frac: number;
  private lastX: number;

  constructor(frac: number, x: number) {
    this.frac = Math.min(1, Math.max(0, frac));
    this.lastX = x;
  }

  /// The pointer at `x` (px), `lift` px above the bar whose track is `width` px wide.
  move(x: number, lift: number, width: number): number {
    const dx = x - this.lastX;
    this.lastX = x;
    if (width > 0) this.frac = Math.min(1, Math.max(0, this.frac + (dx / width) * preciseFactor(lift)));
    return this.frac;
  }
}
