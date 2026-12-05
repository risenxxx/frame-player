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

/// How long after a file's arrival (or after the hold that kept its bars away) what is not the viewer's
/// still does not raise them: the window's focus at a launch or a hand-off reaches the page a few hundred
/// ms either side of the file's `filename` (the owner, Windows: 2 starts of 6 had the bars up on their
/// own after 023fbd9f).
export const OPEN_QUIET_MS = 1000;

/**
 * A file being opened owns the bars until it is on screen (the setting "show the controls when a file
 * opens", `windowPrefs.barOnOpen`).
 *
 * An open by one of the open verbs (`loadFiles`: a launch with a file, a hand-off to the running copy, the
 * start screen, a drop, the Open dialog, a link, a torrent) begins it; the file's arrival says whether the
 * bars are to come up for it (the setting at the open: once, from their first frame, for the whole delay,
 * through `HideCountdown`). From the open until `OPEN_QUIET_MS` after the arrival, or after the hold over
 * the bars that follows it, a wake (the window's focus, the page made visible) is not taken for the
 * viewer: at a launch it is the system's activation, and its order against the file decided whether the
 * bars came up with nobody at the pointer. A move of the pointer or a key ends it at once. A file the queue
 * moves on to is no open: nothing here changes for it.
 *
 * Pure: `chrome.svelte.ts` gives it the timers and tells it the steps.
 */
export class OpenQuiet {
  private timer: unknown;
  /// `opening` until the file arrives, `arrived` until the quiet runs out.
  private phase: 'none' | 'opening' | 'arrived' = 'none';
  /// The bars are owed a show at the arrival.
  private show = false;

  constructor(
    private readonly clock: Pick<CountdownClock, 'setTimer' | 'clearTimer'>,
    private readonly graceMs = OPEN_QUIET_MS,
  ) {}

  /// An open began; `show` is the viewer's setting.
  opening(show: boolean) {
    this.clear();
    this.phase = 'opening';
    this.show = show;
  }

  /// The file is there. `show`: raise the bars for it now (they wait for any hold themselves). `quiet`: an
  /// open is behind it and the setting is off, so bars that only a wake raised go (a hand-off's activation
  /// that came before the file). `null`: no open behind it (the queue moved on), nothing changes.
  arrived(held: boolean): 'show' | 'quiet' | null {
    const show = this.show;
    this.show = false;
    if (this.phase === 'none') return show ? 'show' : null;
    const opened = this.phase === 'opening';
    this.phase = 'arrived';
    if (held) this.clear();
    else this.runOut();
    return show ? 'show' : opened ? 'quiet' : null;
  }

  /// A hold over the bars began: the quiet waits for its end.
  hold() {
    if (this.phase === 'arrived') this.clear();
  }

  /// The hold ended: the quiet runs out from here.
  release() {
    if (this.phase === 'arrived') this.runOut();
  }

  /// The viewer moved the pointer or pressed a key: wakes count again. A show owed is still owed (the bars
  /// come up for the file at its arrival, as asked, whatever happened before).
  input() {
    this.clear();
    this.phase = 'none';
  }

  /// The open failed: no file is coming.
  failed() {
    this.input();
    this.show = false;
  }

  /// A wake now would be the open's, not the viewer's.
  get quiet(): boolean {
    return this.phase !== 'none';
  }

  private clear() {
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timer = undefined;
  }

  private runOut() {
    this.clear();
    this.timer = this.clock.setTimer(() => {
      this.timer = undefined;
      this.phase = 'none';
    }, this.graceMs);
  }
}
