/**
 * What a click and a double click on the picture do: two choices, as every player with such settings has
 * them (IINA, MPC-HC, MPC-BE, Elmedia), shown as two rows in onboarding's Habits step and in Settings,
 * General (ClickChoices.svelte). The pure part; the state and its storage are `windowPrefs`.
 *
 * **Telling the two apart costs no wait**, and that is kept from the single setting this replaced:
 * - a click that pauses pauses at once, every click of a double click too, so a double click's second
 *   click undoes its first and the double click is left to go fullscreen alone (the trade-off and why
 *   it was taken: `onVideoClick`);
 * - a click that goes fullscreen goes at once, and the second click of a double click is not a click
 *   (`detail` 2): a double click is one change, never in and out again. So with fullscreen on a single
 *   click the double click cannot also be fullscreen, and is nothing (`doubleInForce`);
 * - with either one set to nothing, the other acts at once: there is nothing to wait for.
 */

export type ClickAction = 'pause' | 'fullscreen' | 'none';
export type DoubleAction = 'fullscreen' | 'none';

export interface VideoClicks {
  one: ClickAction;
  two: DoubleAction;
}

/// In this order on the screen.
export const CLICK_CHOICES: readonly ClickAction[] = ['pause', 'fullscreen', 'none'];
export const DOUBLE_CHOICES: readonly DoubleAction[] = ['fullscreen', 'none'];

export const DEFAULT_CLICKS: VideoClicks = { one: 'pause', two: 'fullscreen' };

/**
 * The single setting that came before (`videoClick`) as the two: `both` is pause and fullscreen,
 * `pause` is pause and nothing. `fullscreen` was offered as "Nothing" and did nothing on a click while a
 * double click still went fullscreen: it becomes nothing and nothing, what the word promised (the owner,
 * 2026-12-04). Anything else is the default.
 */
export function migrateVideoClick(old: unknown): VideoClicks {
  if (old === 'pause') return { one: 'pause', two: 'none' };
  if (old === 'fullscreen') return { one: 'none', two: 'none' };
  return { ...DEFAULT_CLICKS };
}

/// The stored pair, or the old single value moved over when the pair was never stored.
export function readClicks(saved: { clickOne?: unknown; clickTwo?: unknown; videoClick?: unknown }): VideoClicks {
  const one = CLICK_CHOICES.find((c) => c === saved.clickOne);
  const two = DOUBLE_CHOICES.find((c) => c === saved.clickTwo);
  if (one && two) return { one, two };
  const from = migrateVideoClick(saved.videoClick);
  return { one: one ?? from.one, two: two ?? from.two };
}

/// Whether a double click may be this: not fullscreen beside a click that is fullscreen already.
export function doubleOffered(one: ClickAction, two: DoubleAction): boolean {
  return !(one === 'fullscreen' && two === 'fullscreen');
}

/// What a double click does: the chosen one where it is offered, otherwise nothing.
export function doubleInForce(c: VideoClicks): DoubleAction {
  return doubleOffered(c.one, c.two) ? c.two : 'none';
}

/// What a click does, by its count (`MouseEvent.detail`: 2 for the second click of a double click).
export function clickAction(c: VideoClicks, detail: number): ClickAction {
  if (c.one === 'fullscreen' && detail >= 2) return 'none';
  return c.one;
}
