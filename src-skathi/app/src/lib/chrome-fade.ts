/**
 * How fast the controls and the title bar fade in and out: the viewer's choice, one for the window and
 * one for the mini player (Settings, General, the controls' card, under the hide delay — the delay
 * says when they go, this how long the going takes).
 *
 * Four named speeds rather than a slider, as with the delay. `normal` is the 0.25 s the bars have
 * always faded over, and the window's default; the mini player's is `fast`: its controls cover a
 * third of a small picture, are raised by every pass of the pointer across a corner of the screen,
 * and the owner asked for them faster there (2026-12-03). `off` is no
 * animation at all: they are there or not, in one frame.
 *
 * Pure: `chrome.svelte.ts` reads the choice and the mode into `chrome.fadeMs`, the page writes
 * `chromeFadeCss` as `--chrome-fade`, which every fading surface's `transition` reads, and `faded`
 * takes a surface off the page `fadeOffMs` after it starts to go.
 */

export type ChromeFade = 'off' | 'fast' | 'normal' | 'slow';
export const CHROME_FADE_CHOICES: readonly ChromeFade[] = ['off', 'fast', 'normal', 'slow'];

export const CHROME_FADE_MS: Readonly<Record<ChromeFade, number>> = {
  off: 0,
  fast: 120,
  normal: 250,
  slow: 400,
};

export const DEFAULT_CHROME_FADE: ChromeFade = 'normal';
export const DEFAULT_MINI_FADE: ChromeFade = 'fast';

/** A saved value, or the default when it is not one of the four. */
export function readFade(saved: unknown, fallback: ChromeFade): ChromeFade {
  return CHROME_FADE_CHOICES.find((c) => c === saved) ?? fallback;
}

/** The fade in force: the mini player's choice in the mini player, the window's elsewhere. */
export function fadeFor(mini: boolean, fade: ChromeFade, miniFade: ChromeFade): number {
  return CHROME_FADE_MS[mini ? miniFade : fade];
}

/// While the window's frame changes under the bars they leave this fast, whatever the choice
/// (`chrome.unsteady`), unless the choice is faster still.
export const UNSTEADY_MS = 50;

/**
 * `--chrome-fade`: no fade while the window changes into the mini player or back (`chrome.instant`),
 * a short one while its frame moves (`chrome.unsteady`), the viewer's otherwise.
 */
export function chromeFadeCss(s: { unsteady: boolean; instant: boolean; ms: number }): string {
  if (s.instant) return '0s';
  if (s.unsteady) return `${Math.min(UNSTEADY_MS, s.ms)}ms`;
  return `${s.ms}ms`;
}

/// How much later than the fade's end a faded surface is taken off the page: a little, so the
/// switch lands after the fade's last frame rather than on it (`faded.svelte.ts`).
const OFF_AFTER_MS = 50;

/** When a surface that started to fade out is taken off the page. */
export function fadeOffMs(ms: number): number {
  return ms + OFF_AFTER_MS;
}
