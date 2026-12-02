// When an animated move of the window has really ended. Skathi's `setBounds` with `animate` says
// nothing at its end, and its last step lands some frames after the duration asked for (measured:
// 250 to 275 ms into a glide of 240 ms). What follows a glide must not reach the window before that
// step: the shape's hold did, in every start, and Skathi then fitted the window to the new ratio at
// a width the animation had not finished (KNOWN-ISSUES 59). Pure: the window is read by the caller.

export interface GlideSample {
  /** When the window was read, ms on any one clock. */
  at: number;
  width: number;
  height: number;
}

export type GlideEnd =
  /** The animation has time left, or the window is still moving. */
  | 'wait'
  /** The window has the size asked for. */
  | 'there'
  /** The window stopped at another size: something else has it (a drag, a pinch, a limit, the screen). */
  | 'still'
  /** It kept changing past the limit: whoever moves it now is not the glide. */
  | 'late';

/**
 * A size within this of the one asked for is that size: the window takes whole points, and half a point is
 * asked for whenever a physical size is odd. Not a whole point: the animation's last step but one is that
 * near (1318x553 on the way to 1318x552, measured), and it is not the end.
 */
export const GLIDE_SLACK = 0.5;
/** No change for this long after the duration: the animation is over, wherever the window is. */
export const GLIDE_QUIET_MS = 80;
/** Past the duration by this much, nobody is waited for any longer. */
export const GLIDE_LIMIT_MS = 500;

/**
 * What the samples taken since a glide began say of it. `due` is when its duration ends; `samples` are in
 * the order they were taken, the last one being the window now.
 */
export function glideEnd(asked: { width: number; height: number }, due: number, samples: readonly GlideSample[]): GlideEnd {
  const last = samples[samples.length - 1];
  if (!last || last.at < due) return 'wait';
  if (Math.abs(last.width - asked.width) <= GLIDE_SLACK && Math.abs(last.height - asked.height) <= GLIDE_SLACK) return 'there';
  if (last.at - due >= GLIDE_LIMIT_MS) return 'late';
  // The oldest sample of the run of equal sizes the last one ends.
  let since = last.at;
  for (let i = samples.length - 2; i >= 0; i--) {
    if (samples[i].width !== last.width || samples[i].height !== last.height) break;
    since = samples[i].at;
  }
  return last.at - Math.max(since, due) >= GLIDE_QUIET_MS ? 'still' : 'wait';
}
