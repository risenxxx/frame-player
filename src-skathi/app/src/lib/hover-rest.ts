/**
 * When the seek preview opens under a hovering pointer (ROADMAP-v2 V2-16): the pure part of the gate
 * `seekbar.svelte.ts` keeps, beside `previewShown` (`drag-preview.ts`), which says whether it is drawn.
 *
 * A pointer on its way across the seekbar to somewhere else set the hover on its first move and opened the
 * popup for a few frames, which blinked. The gate opens only once the hover has lasted `delay` ms without a
 * break. Leaving the bar before that opens nothing. Once open, moving along the bar keeps it open with no new
 * wait, and a return within `grace` ms of leaving an open one opens it again at once, so scanning back and
 * forth never waits twice. A press is never delayed: it opens the gate at once, and the gate stays open
 * after the release while the pointer is still on the bar.
 *
 * Only the popup, the storyboard request and the end screen's cards wait for it; the bar's own time
 * readout does not.
 */

/**
 * The hover counts as one a viewer means: it has rested (the gate is open) or the bar is pressed. What
 * opens the preview, and what makes the end screen's cards step aside for it, so a pointer passing over
 * the bar moves neither.
 */
export function hoverEngaged(hovering: boolean, rested: boolean, pressed: boolean): boolean {
  return hovering && (rested || pressed);
}

export class HoverRest {
  /// The popup may be drawn.
  open = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /// When an open gate last closed: what the grace is counted from. A pass that never opened it leaves
  /// this alone, so a pass grants no grace.
  private closedAt = -Infinity;

  constructor(
    private readonly delay: number,
    private readonly grace: number,
    /// Called on every change of `open`, and only then.
    private readonly onChange: (open: boolean) => void,
  ) {}

  /// The hover's state now: `hovering` while the bar has a hover time, `pressed` while the bar is held.
  /// Called as often as the hover moves; a call that changes nothing does nothing.
  set(hovering: boolean, pressed = false) {
    if (!hovering) {
      this.cancel();
      if (this.open) {
        this.closedAt = Date.now();
        this.flip(false);
      }
      return;
    }
    if (this.open) return;
    if (pressed || Date.now() - this.closedAt <= this.grace) {
      this.cancel();
      this.flip(true);
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.flip(true);
    }, this.delay);
  }

  /// Back to the start, with no grace: the bar left the page.
  reset() {
    this.cancel();
    this.closedAt = -Infinity;
    if (this.open) this.flip(false);
  }

  private cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private flip(open: boolean) {
    this.open = open;
    this.onChange(open);
  }
}
