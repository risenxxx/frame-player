/**
 * The countdown that hides the bars after the pointer rests, counted from when they are on screen.
 *
 * It used to start at the poke that raised them. While the bars are held away (`chrome.unsteady`: a file
 * opened over no picture, the window moving to the film's shape; the glass's first draw, `chrome.warming`)
 * a poke still counted, so the bars came up with most of the delay spent and went again at once: opening a
 * film at launch with the pointer moving, they were up for 0.85 s of the 1.2 s on a Mac (measured), and on
 * Windows, behind the glass's first draw, not at all (the owner, beta.81). So a poke during a hold waits for
 * its end, and a countdown begins only after the bars' first frame on screen: a frame drawn late (a pipeline
 * built in it) is not taken out of the time they stand.
 *
 * Pure: `chrome.svelte.ts` gives it the timers and the frames, and says when a hold begins and ends.
 */

export interface CountdownClock {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /// `fn` once the next frame has been drawn.
  afterFrame(fn: () => void): void;
}

/// Frames waited after the bars are let up: the one that applies the change, and the one after it, which
/// is not drawn before the first is done.
const SHOWN_AFTER_FRAMES = 2;

export class HideCountdown {
  private timer: unknown;
  /// Bumped by anything that cancels: a frame wait that comes back after it does nothing.
  private run = 0;
  /// Between letting the bars up and their first frame drawn.
  private waiting = false;
  private ms = 0;
  /// A poke came during a hold, and the countdown is owed when the hold ends.
  pending = false;

  constructor(
    private readonly clock: CountdownClock,
    private readonly hide: () => void,
  ) {}

  /**
   * The pointer moved, a key, a focus: the bars are to stand `ms` from now. `held`: they are kept away
   * for now. `up`: they are already on screen, so the time counts from here.
   */
  poke(ms: number, s: { held: boolean; up: boolean }) {
    this.cancel();
    this.ms = ms;
    if (s.held) this.pending = true;
    else this.arm(!s.up);
  }

  /// A hold began: a countdown under way is put back to owed, as the bars are going away.
  hold() {
    if (this.timer === undefined && !this.waiting) return;
    this.cancel();
    this.pending = true;
  }

  /// The hold ended: a countdown owed starts once the bars are drawn.
  release() {
    if (!this.pending) return;
    this.cancel();
    this.arm(true);
  }

  /// The bars were sent away by something other than the rest (a fullscreen change, the mini player).
  stop() {
    this.cancel();
  }

  private cancel() {
    this.run += 1;
    this.waiting = false;
    this.pending = false;
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timer = undefined;
  }

  private arm(afterShown: boolean) {
    const run = this.run;
    const start = () => {
      if (run !== this.run) return;
      this.waiting = false;
      this.timer = this.clock.setTimer(() => {
        if (run !== this.run) return;
        this.timer = undefined;
        this.hide();
      }, this.ms);
    };
    if (!afterShown) return start();
    this.waiting = true;
    let left = SHOWN_AFTER_FRAMES;
    const frame = () => {
      if (run !== this.run) return;
      if (--left <= 0) start();
      else this.clock.afterFrame(frame);
    };
    this.clock.afterFrame(frame);
  }
}
