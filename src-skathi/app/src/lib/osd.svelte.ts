/**
 * The on-screen popup.
 *
 * IINA-style: a "label: value" line, an optional bar under it and an optional
 * smaller second line. No icons — text labels give every action a similar
 * width, whereas an icon took space and said nothing about the point.
 *
 * Its own module because practically every other module raises one, and having
 * them all import the page component would be the dependency cycle to end them
 * all.
 */

/** `text` as a list is the parts of a line (a track's title and language), drawn with `Parts`. */
export type OsdState = { text: string | readonly string[]; sub?: string; progress?: number };

class Osd {
  current = $state<OsdState | null>(null);
  /**
   * Bumped by every popup. Asynchronous refinements (the actual position after
   * a keyframe seek) check it before writing, so they cannot overwrite a popup
   * that already outlived them.
   */
  seq = $state(0);
  /**
   * The popup that has just ended and is fading out (`.osd.leaving`, Osd.svelte).
   * It is no longer `current` — whatever waits for the screen to be free of a
   * popup (the end screen's announcement) does not wait for the fade — but it
   * stays mounted for `LEAVE_MS`, so it goes the way it came instead of
   * vanishing in the frame its timer ran out. A `showOsd` during the fade takes
   * the plate back.
   */
  leaving = $state<OsdState | null>(null);
}

/** The fade-out's length: the transition of `.osd.leaving` in Osd.svelte. */
export const LEAVE_MS = 150;

const state = new Osd();
let timer: ReturnType<typeof setTimeout> | undefined;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;

/** Retire the current popup into its fade-out. */
function leave() {
  clearTimeout(timer);
  if (!state.current) return;
  state.leaving = state.current;
  state.current = null;
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => (state.leaving = null), LEAVE_MS);
}

/** Current popup, or null. Read from markup. */
export function osd(): OsdState | null {
  return state.current;
}

/** The popup on screen, fading out included, and whether it is fading. Read from markup. */
export function osdPlate(): { state: OsdState; leaving: boolean } | null {
  if (state.current) return { state: state.current, leaving: false };
  return state.leaving ? { state: state.leaving, leaving: true } : null;
}

/** Sequence number of the popup on screen right now. */
export function osdSeq(): number {
  return state.seq;
}

/**
 * Raise a popup. It clears itself after a moment — unless `sticky`, which is for
 * an operation whose length is unknown: a "saving…" that vanished halfway would
 * read as the operation having finished, and finishing is exactly what has not
 * happened. A sticky popup waits for the next `showOsd` to replace it, so the
 * caller must always follow it with one, in a `finally` if need be.
 */
/**
 * Take down the popup raised as `seq`, if it is still the one on screen. For a
 * sticky popup whose wait ended with nothing to report: anything raised since
 * has replaced it and is left alone.
 */
export function dismissOsd(seq: number) {
  if (state.seq !== seq) return;
  leave();
}

export function showOsd(
  text: string | readonly string[],
  opts: { sub?: string; progress?: number; sticky?: boolean } = {},
) {
  clearTimeout(leaveTimer);
  state.leaving = null;
  state.current = { text, sub: opts.sub, progress: opts.progress };
  state.seq++;
  clearTimeout(timer);
  if (!opts.sticky) timer = setTimeout(leave, 1200);
}
