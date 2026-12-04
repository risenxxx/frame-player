/**
 * Whether the title-bar announcement folds to the mark alone.
 *
 * The film's title comes first and the update button stays whole, so the
 * announcement is what gives way. The title is centred in the window and
 * bounded by the wider of the two side clusters on both sides (`.title`'s
 * `max-width` in TopBar, from `chrome.barSide`), so the question is: with the
 * button at its full width, would the cluster leave the title less room than
 * the title's own width? If so, fold. Asked of the *full* width whatever is
 * drawn now, so folding cannot make the answer change back — no flicker at the
 * edge.
 */
export interface BarWidths {
  /** The window's width. */
  window: number;
  /** The brand cluster on the left (Windows); 0 on macOS, where it is in `chrome`. */
  brand: number;
  /** The right-hand cluster as it is drawn now. */
  chrome: number;
  /** The announcement as it is drawn now (full or folded), margin included. */
  drawn: number;
  /** The announcement at its full width, margin included. */
  full: number;
  /** The title's own width, unclipped; 0 when there is no title. */
  title: number;
  /** The gap the page keeps between the title and a cluster (BAR_TITLE_GAP). */
  gap: number;
}

/** The same bound `.title` uses: `min(46vw, 100vw - 2 * side)`. */
export function titleRoom(window: number, side: number): number {
  return Math.max(0, Math.min(window * 0.46, window - 2 * side));
}

export function foldAnnouncement(w: BarWidths): boolean {
  if (w.title <= 0) return false;
  const side = Math.max(w.brand, w.chrome - w.drawn + w.full) + w.gap;
  return w.title > titleRoom(w.window, side);
}
