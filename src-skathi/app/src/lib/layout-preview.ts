/**
 * When the picture of a home layout is shown beside the card that picks it (Settings, Appearance; the
 * onboarding's habits): after the pointer has rested on a card for `SHOW_MS`, at once from one card to
 * the next while one is up, `HIDE_MS` after the pointer left, at once for the keyboard's focus, and
 * gone at Escape (the owner's choice of «Детали 2», 7). A touch has no hover and shows nothing.
 *
 * Pure but for the timers, which are handed in, so the rules are tested without a page.
 */

export const SHOW_MS = 350;
export const HIDE_MS = 120;

export interface Timers {
  set: (f: () => void, ms: number) => number;
  clear: (id: number) => void;
}

export class PreviewHover<T> {
  shown: T | null = null;
  private timer = 0;

  constructor(
    private readonly onChange: (shown: T | null) => void,
    private readonly timers: Timers,
  ) {}

  private put(v: T | null) {
    this.timers.clear(this.timer);
    this.timer = 0;
    if (this.shown === v) return;
    this.shown = v;
    this.onChange(v);
  }

  private later(v: T | null, ms: number) {
    this.timers.clear(this.timer);
    this.timer = this.timers.set(() => {
      this.timer = 0;
      this.put(v);
    }, ms);
  }

  /** The pointer came onto a card (not a touch). */
  enter(v: T) {
    if (this.shown !== null) this.put(v);
    else this.later(v, SHOW_MS);
  }

  /** The pointer left the card, or the picture. */
  leave() {
    if (this.shown === null) this.put(null);
    else this.later(null, HIDE_MS);
  }

  /** The keyboard's focus came onto a card. */
  focus(v: T) {
    this.put(v);
  }

  /** Escape: true when there was a picture to take away. */
  escape(): boolean {
    const had = this.shown !== null;
    this.put(null);
    return had;
  }
}
