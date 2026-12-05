/**
 * A value the page sets and mpv reports back, held against its own echoes.
 *
 * A write of the volume is done when `setProperty` returns, but its
 * property-change comes later, from mpv's event thread, in batches — up to 9
 * units behind a fast drag (measured, KNOWN-ISSUES 98). A mirror that waited
 * for them drew the volume popup's knob, fill and tooltip a frame or two
 * behind the pointer, so at each turn of a drag back and forth it stood on a
 * value the pointer had already left and then leapt; and a key or wheel step
 * taken before the last one's report was counted from the value before it.
 *
 * So the mirror takes the value at once (`sent`), and a report is believed
 * (`accept`) only once mpv has reported the value last sent — every report
 * before that one is an echo of an earlier write. A report that never comes
 * (dropped in a queue overflow, or mpv holding the value to its own limit)
 * ends the hold after `holdMs`: the 1 s resync is then believed as before.
 */
export class Setpoint {
  private value: number | null = null;
  private at = 0;

  constructor(private readonly holdMs = 1000) {}

  /** The page has just written `value`. */
  sent(value: number, now: number): void {
    this.value = value;
    this.at = now;
  }

  /** Whether a report of `value` (from mpv's events or a read) may go into the mirror. */
  accept(value: number, now: number): boolean {
    if (this.value === null) return true;
    if (Math.abs(value - this.value) < 1e-6 || now - this.at > this.holdMs) {
      this.value = null;
      return true;
    }
    return false;
  }

  /** Something else is changing the value (a toggle, a script): every report counts again. */
  forget(): void {
    this.value = null;
  }
}
