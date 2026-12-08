/**
 * Where the settings open: as the sheet inside the player's window, or in a window of their own.
 *
 * In a small player the sheet is a few rows behind a scroll bar, and in the mini player it is not
 * usable at all; there the settings get a window of their own, with the system's title bar. In a
 * player with the room, and always in fullscreen, they stay the sheet they were.
 *
 * Everything here is arithmetic over numbers handed in, in CSS px: what the page knows of its own
 * window, what the host says of the screen. What the settings *need* is not said here: it is
 * `SETTINGS_NEED` (`settings/need.ts`), which the settings state once.
 *
 * **The place is chosen when the settings open and is kept until they close.** A sheet stays a
 * sheet when the player is then made small (it scrolls, as it always did), and a window stays a
 * window when the player is made large: a surface that jumped between the two under a resize would
 * take the viewer's place in it away. So there is no hysteresis to write: nothing is decided twice.
 */

import { SETTINGS_NEED } from './settings/need';

export type SettingsPlace = 'sheet' | 'window';

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/**
 * What `Dialog`'s backdrop keeps between the window and the sheet: 24 at the sides, 52 at the top
 * (the title bar), 24 at the bottom. `Dialog.svelte`'s `padding` and the `calc()`s of its sizes are
 * these numbers.
 *
 * The bottom is the window's edge, not the control bar's top: the sheet is modal, its backdrop
 * covers the bar (which cannot be pressed through it), and a strip of bar left undimmed under the
 * sheet only took height from it. The bar is away while the sheet is up (`chrome.oscAway`), so the
 * sheet's box is the same whether the bar was shown or hidden when it opened, and nothing a setting
 * changes in the bar's layout (a face, a theme, a bar style) can move it.
 */
export const SHEET_INSET = { side: 24, top: 52, bottom: 24 } as const;

/**
 * Whether a window of that size has the room for the settings' sheet: the box `Dialog` gives it,
 * against what the settings need.
 */
export function fits(windowW: number, windowH: number, need: Size = SETTINGS_NEED.min): boolean {
  const width = windowW - 2 * SHEET_INSET.side;
  const height = windowH - SHEET_INSET.top - SHEET_INSET.bottom;
  return width >= need.width && height >= need.height;
}

export interface PlaceInput {
  windowW: number;
  windowH: number;
  mini: boolean;
  fullscreen: boolean;
  /** The host can open a window (`canHostWindow`). */
  canWindow: boolean;
  /** A run's or a viewer's override (`FPUI_GLASS_SETTINGS`, the stored key). */
  forced?: SettingsPlace | null;
  /** Fullscreen is the sheet even over a forced window (macOS: the settings' window is not the player's
   *  child, and does not go into a fullscreen Space with it). */
  fullscreenWins?: boolean;
  need?: Size;
}

/**
 * The place for this opening.
 *
 * A host that cannot open a window has the sheet, whatever is asked. A forced place is taken as
 * said, except in fullscreen where `fullscreenWins` says so. Otherwise: fullscreen is always the sheet (the film fills the screen and a window over it
 * would be a window over the film; a fullscreen player is never small), the mini player is always
 * the window, and the rest is `fits`.
 */
export function choosePlace(i: PlaceInput): SettingsPlace {
  if (!i.canWindow) return 'sheet';
  if (i.fullscreen && i.fullscreenWins) return 'sheet';
  if (i.forced) return i.forced;
  if (i.fullscreen) return 'sheet';
  if (i.mini) return 'window';
  return fits(i.windowW, i.windowH, i.need) ? 'sheet' : 'window';
}

/** What the title bar of the settings' window takes above its content, for keeping it on screen. */
export const TITLE_BAR = 32;
/** Kept between the settings' window and the edge of the work area, and between it and the player. */
const EDGE = 12;

/** `r` moved, and cut if it must be, so that it lies inside `area` with its title bar. */
export function clampToArea(r: Rect, area: Rect, min: Size = SETTINGS_NEED.min): Rect {
  const width = Math.round(Math.max(Math.min(r.width, area.width), Math.min(min.width, area.width)));
  const height = Math.round(Math.max(Math.min(r.height, area.height - TITLE_BAR), Math.min(min.height, area.height - TITLE_BAR)));
  const x = Math.round(Math.min(Math.max(r.x, area.x), area.x + area.width - width));
  const y = Math.round(Math.min(Math.max(r.y, area.y + TITLE_BAR), area.y + area.height - height));
  return { x, y, width, height };
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/**
 * Where the settings' window opens, as the bounds of its content.
 *
 * What the viewer left (`saved`, for this display) is taken as it is, brought back inside the
 * work area if the screen changed under it. Without it: beside the player where a side has the
 * room (the right, then the left, level with the player's top), else under or over it; when no
 * side has it, the spot inside the work area that covers the least of the player, so the film
 * stays in view while a setting is tried on it.
 */
export function placeWindow(o: {
  saved?: Rect | null;
  player: Rect;
  area: Rect;
  size?: Size;
  min?: Size;
}): Rect {
  const min = o.min ?? SETTINGS_NEED.min;
  if (o.saved) return clampToArea(o.saved, o.area, min);
  const size = o.size ?? SETTINGS_NEED.best;
  const base = clampToArea({ x: 0, y: 0, width: size.width, height: size.height }, o.area, min);
  const { width, height } = base;
  const p = o.player;
  const a = o.area;
  const top = p.y + TITLE_BAR;
  const candidates: Rect[] = [
    { x: p.x + p.width + EDGE, y: top, width, height },
    { x: p.x - EDGE - width, y: top, width, height },
    { x: p.x + (p.width - width) / 2, y: p.y + p.height + EDGE + TITLE_BAR, width, height },
    { x: p.x + (p.width - width) / 2, y: p.y - EDGE - height, width, height },
  ];
  // A side has the room when the window stands there whole, without being pushed back over the player.
  for (const c of candidates) {
    const inside = c.x >= a.x && c.x + width <= a.x + a.width && c.y - TITLE_BAR >= a.y && c.y + height <= a.y + a.height;
    if (inside) return clampToArea(c, a, min);
  }
  // No side: each candidate pushed inside, and the four corners; the one over the least of the player.
  const pushed = [
    ...candidates,
    { x: a.x, y: a.y, width, height },
    { x: a.x + a.width - width, y: a.y, width, height },
    { x: a.x, y: a.y + a.height - height, width, height },
    { x: a.x + a.width - width, y: a.y + a.height - height, width, height },
  ].map((c) => clampToArea(c, a, min));
  let best = pushed[0];
  for (const c of pushed) if (overlap(c, p) < overlap(best, p)) best = c;
  return best;
}

/** A display, as the stored geometry knows it: its name and its size, so that another screen of
 *  the same name and another arrangement start from their own place. */
export function displayKey(d: { label: string; width: number; height: number }): string {
  return `${d.label || 'display'}:${Math.round(d.width)}x${Math.round(d.height)}`;
}

/** The display a rectangle is on: the one holding its middle, else the first. */
export function displayOf<T extends { area: Rect }>(r: Rect, displays: readonly T[]): T | null {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  return (
    displays.find((d) => cx >= d.area.x && cx < d.area.x + d.area.width && cy >= d.area.y && cy < d.area.y + d.area.height) ??
    displays[0] ??
    null
  );
}

/** A stored rectangle, or null for anything else that was in the store. */
export function parseSaved(raw: unknown): Rect | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (k: string) => (typeof r[k] === 'number' && Number.isFinite(r[k] as number) ? (r[k] as number) : null);
  const x = n('x'), y = n('y'), width = n('width'), height = n('height');
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}
