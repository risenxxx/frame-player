/**
 * Endless motion — a spinner, a pulse, a demonstration — as a Web Animation that is cancelled when
 * its element leaves, never as an `animation: … infinite` rule.
 *
 * Skathi 0.12 keeps a removed node under `sk-detached` until the script's garbage collector lets
 * it go, and its animator still counts a CSS animation on such a node as running: the window then
 * draws every frame until it quits (measured: a quarter to a half of a core with a paused stream,
 * from one spinner shown once). Taking the class or the `animation` off before removal did not stop
 * it; `Animation.cancel()` does, even on a detached node. So an endless animation on anything that
 * can be removed is started here and cancelled by the attachment's teardown, which Svelte runs when
 * the element goes and when the attachment expression changes (`{@attach on ? pulse : null}`).
 *
 * Keyframes carry their easing per keyframe, as a CSS `@keyframes` rule's timing function applies
 * per interval, so a rule moved here keeps its look exactly.
 */
import type { Attachment } from 'svelte/attachments';

interface LoopOptions {
  /** One iteration, in milliseconds (a CSS `0.8s` is 800). */
  duration: number;
  direction?: PlaybackDirection;
  /** `true`: no motion at all under `prefers-reduced-motion: reduce` — what a rule's own
   *  `@media (prefers-reduced-motion: reduce) { animation: none }` did. A spinner leaves it off:
   *  the motion is the message, and none of the spinners had that rule. */
  calm?: boolean;
}

function reducedMotionQuery(): MediaQueryList | null {
  try {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
  } catch {
    return null;
  }
}

/** An attachment that runs `keyframes` endlessly on its element and cancels them on teardown. A
 *  `calm` one follows the reduced-motion preference while the element is there, as the media query
 *  of a CSS rule did: cancelled when it turns on, started again when it turns off. */
export function loop(keyframes: Keyframe[], { duration, direction = 'normal', calm = false }: LoopOptions): Attachment<Element> {
  return (node) => {
    const el = node as HTMLElement;
    if (typeof el.animate !== 'function') return;
    let animation: Animation | null = null;
    const start = () => {
      animation ??= el.animate(keyframes, { duration, direction, iterations: Infinity, easing: 'linear' });
    };
    const stop = () => {
      animation?.cancel();
      animation = null;
    };
    const query = calm ? reducedMotionQuery() : null;
    const follow = () => (query?.matches ? stop() : start());
    follow();
    query?.addEventListener?.('change', follow);
    return () => {
      query?.removeEventListener?.('change', follow);
      stop();
    };
  };
}

/** The spinners' turn: `spin 0.8s linear infinite`. */
export const spin = loop([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 800 });

/** The watch-together panel's slightly slower turn (`0.9s`). */
export const roomSpin = loop([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 900 });

/** The corner chips' pulse while nothing arrives: `torchip-pulse 1.4s ease-in-out infinite`
 *  (0.35 → 1 → 0.35). */
export const chipPulse = loop(
  [
    { opacity: 0.35, easing: 'ease-in-out' },
    { opacity: 1, offset: 0.5, easing: 'ease-in-out' },
    { opacity: 0.35 },
  ],
  { duration: 1400 },
);

/** A fade to `to` and back, `ease-in-out infinite alternate` — the cast screen's waiting dot and the
 *  catalog's skeletons. */
export function fadeTo(to: number, duration: number, calm = false): Attachment<Element> {
  return loop(
    [
      { opacity: 1, easing: 'ease-in-out' },
      { opacity: to, easing: 'ease-in-out' },
    ],
    { duration, direction: 'alternate', calm },
  );
}
