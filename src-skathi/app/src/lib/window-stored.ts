/**
 * The window's stored preferences as far as the start needs them, read without
 * the rest of `window-prefs.svelte.ts` (a leaf: no imports).
 *
 * The shell places the window at its remembered frame before the page's first
 * frame (shell/start.ts `placeAtStoredFrame`): on Windows the window is on
 * screen from that frame, and the page laid out at the default size and then
 * shrunk or grew to the remembered one 155-215 ms later. `restoreGeometry`
 * reads the same entry after the page is mounted and stays the path that
 * decides; this is what lets the first frame already agree with it.
 */

export const WINDOW_PREFS_KEY = 'frameplayer.window';

export type StoredFrame = { x: number; y: number; w: number; h: number };

/**
 * The remembered frame (physical px, the outer frame) in the stored entry, or
 * null: none stored, "remember size and position" off, or an entry this reads
 * no frame from. `remember` counts only from a payload of version 2 on, as in
 * `loadWindowPrefs`; a frame under 100 px is never stored (`captureGeometry`).
 */
export function storedFrame(raw: string | null): StoredFrame | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as { v?: unknown; remember?: unknown; geometry?: Partial<Record<keyof StoredFrame, unknown>> | null };
    const v = typeof saved?.v === 'number' ? saved.v : 0;
    if (v < 2 || saved.remember !== true || !saved.geometry) return null;
    const { x, y, w, h } = saved.geometry;
    const n = (a: unknown): a is number => typeof a === 'number' && Number.isFinite(a);
    if (!n(x) || !n(y) || !n(w) || !n(h) || w < 100 || h < 100) return null;
    return { x, y, w, h };
  } catch {
    return null;
  }
}
