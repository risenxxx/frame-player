/**
 * The mini player's geometry, pure (task 13): the size it opens at, and the frame the window goes back
 * to. Every number is in CSS px (the screen's points), which is what a window keeps from one display to
 * another: a frame kept in physical pixels and put back on a display of another scale came back at the
 * wrong place and size.
 */

export interface Box {
  w: number;
  h: number;
}

export interface Frame extends Box {
  x: number;
  y: number;
}

/** The mini player's width at its first opening, for a 16:9 picture. */
export const MINI_WIDTH = 420;
/** The least it may be: below this the seek row stops being usable. */
export const MINI_MIN_W = 240;
export const MINI_MIN_H = 135;
/** The most of the work area it may take, each way: it is a corner window. */
export const MINI_MAX_SHARE = 0.5;

/**
 * The size the mini player opens at: the area it last had (or the default's), at this picture's shape,
 * so a viewer's "a bit bigger" holds for a film of another shape; never more than half the work area
 * either way, never under the minimum (a picture too long or too tall for both gives up its shape to
 * the minimum), never more than the work area.
 */
export function miniSize(remembered: Box | null, aspect: number, work: Box): Box {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const base = remembered && remembered.w > 0 && remembered.h > 0 ? remembered : { w: MINI_WIDTH, h: (MINI_WIDTH * 9) / 16 };
  let w = Math.sqrt(base.w * base.h * a);
  let h = w / a;
  const down = Math.min(1, (work.w * MINI_MAX_SHARE) / w, (work.h * MINI_MAX_SHARE) / h);
  w *= down;
  h *= down;
  const up = Math.max(1, MINI_MIN_W / w, MINI_MIN_H / h);
  w = Math.min(work.w, w * up);
  h = Math.min(work.h, h * up);
  return { w: Math.round(w), h: Math.round(h) };
}

/** A frame read in physical pixels at a scale, kept in CSS px. */
export function toLogical(f: Frame, scale: number): Frame {
  return { x: f.x / scale, y: f.y / scale, w: f.w / scale, h: f.h / scale };
}

/** A kept frame in the physical pixels of the scale the window has now. */
export function toPhysical(f: Frame, scale: number): Frame {
  return {
    x: Math.round(f.x * scale),
    y: Math.round(f.y * scale),
    w: Math.round(f.w * scale),
    h: Math.round(f.h * scale),
  };
}

/**
 * The frame a way out of the mini player restores, kept whole on the screen it belongs to (the owner,
 * 2026-12-03: after leaving, the window grew and stood partly past the right edge). A frame whose centre
 * is on another screen than `area` is left as it is: `area` is the screen the window is on now, and a
 * frame saved on a second display is not this one's to move. Larger than the area: as large as the area.
 * Then moved in, each axis on its own. All in physical pixels.
 */
export function fitFrame(f: Frame, area: Frame): Frame {
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  if (cx < area.x || cx > area.x + area.w || cy < area.y || cy > area.y + area.h) return f;
  const w = Math.min(f.w, area.w);
  const h = Math.min(f.h, area.h);
  const x = Math.min(Math.max(f.x, area.x), area.x + area.w - w);
  const y = Math.min(Math.max(f.y, area.y), area.y + area.h - h);
  return { x, y, w, h };
}

/** A frame no larger than `area` and moved whole into it, each axis on its own. Any one unit. */
export function insideArea(f: Frame, area: Frame): Frame {
  const w = Math.min(f.w, area.w);
  const h = Math.min(f.h, area.h);
  const x = Math.min(Math.max(f.x, area.x), area.x + area.w - w);
  const y = Math.min(Math.max(f.y, area.y), area.y + area.h - h);
  return { x, y, w, h };
}

/**
 * The mini player re-formed for a picture of another shape (a crop, the next file), in CSS px (task 15: Crop
 * Auto in the mini player re-formed it from its top-left corner, and the window could end past the screen's
 * edge). The same area at the new shape (`miniSize`, with its limits); on each axis the edge it is nearer to
 * stays where it is, so a mini player in a corner stays in that corner; then whole inside the work area.
 */
export function miniAtShape(now: Frame, aspect: number, area: Frame): Frame {
  const size = miniSize({ w: now.w, h: now.h }, aspect, { w: area.w, h: area.h });
  const right = area.x + area.w - (now.x + now.w) < now.x - area.x;
  const bottom = area.y + area.h - (now.y + now.h) < now.y - area.y;
  const x = right ? now.x + now.w - size.w : now.x;
  const y = bottom ? now.y + now.h - size.h : now.y;
  return insideArea({ x, y, w: size.w, h: size.h }, area);
}
