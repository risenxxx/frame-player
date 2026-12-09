/**
 * The skip that takes itself: a countdown on the skip button, in seconds of
 * playback, after which the offer is taken without a hand on the mouse.
 *
 * In playback time rather than on a wall clock, for the reasons the skip
 * button's bar is: a paused film freezes the countdown with nobody arranging
 * it, and the countdown cannot run out over a frame that is not moving.
 *
 * **Only an offer the film played into.** The countdown starts when the
 * position is met inside the first `AUTO_ARM` seconds of what is offered — the
 * film reached it by playing. A viewer who seeks into the middle of an opening
 * or the credits went there to watch it, and gets the plain button.
 */

/// The length of the countdown, in seconds of playback.
export const AUTO_SKIP_SECONDS = 5;

/// How far into an offer the position may first be met and still start it.
/// Position reports come several times a second; this is room for a slow one,
/// not for a seek.
export const AUTO_ARM_SECONDS = 2;

/// A jump forward between two position reports larger than this is a seek, not
/// playback: reports come several times a second while the film plays.
export const AUTO_JUMP_SECONDS = 1.5;

/// A running countdown: the offer it belongs to (`SkipHint.from`), the
/// position it started from, and the last position it was told.
export interface AutoSkip {
  from: number;
  start: number;
  last: number;
}

/// The offer as the countdown needs it: which one, and where it begins.
export interface AutoOffer {
  from: number;
  start: number;
}

/// One position report: the countdown afterwards, whether to take the offer
/// now, and whether it was stopped for good (`stopped`: a seek, which the
/// caller keeps as a refusal so it does not start again inside the window).
///
/// Every seek a viewer makes is a key or a press, and those stop the countdown
/// before any report arrives (`refuseAutoSkip`); this is the net under them,
/// for a seek from elsewhere (a room's host, a chapter list). A seek shorter
/// than a report gap is not told from playback and counts as such. `offer` is null when nothing is offered or it is not to be taken
/// by itself (switched off, refused, a room or a television in charge).
export function autoStep(
  current: AutoSkip | null,
  offer: AutoOffer | null,
  pos: number,
): { auto: AutoSkip | null; fire: boolean; stopped?: boolean } {
  if (!offer) return { auto: null, fire: false };
  if (!current || current.from !== offer.from) {
    const into = pos - offer.start;
    const played = into >= 0 && into <= AUTO_ARM_SECONDS;
    return { auto: played ? { from: offer.from, start: pos, last: pos } : null, fire: false };
  }
  // A seek forward inside the offer is the viewer choosing a place in it: the
  // countdown stops, as it would not have started for a seek into it.
  if (pos > current.last + AUTO_JUMP_SECONDS) return { auto: null, fire: false, stopped: true };
  // A step back inside the offer starts the countdown again from there.
  if (pos < current.start) return { auto: { from: current.from, start: pos, last: pos }, fire: false };
  if (pos >= current.start + AUTO_SKIP_SECONDS) return { auto: null, fire: true };
  return { auto: { ...current, last: pos }, fire: false };
}

/// What is left of a running countdown at `pos`: a share for the button's
/// fill (1 at the start, 0 when it is taken) and whole seconds for its label.
export function autoLeft(current: AutoSkip, pos: number): { share: number; seconds: number } {
  const left = Math.min(AUTO_SKIP_SECONDS, Math.max(0, current.start + AUTO_SKIP_SECONDS - pos));
  return { share: left / AUTO_SKIP_SECONDS, seconds: Math.max(1, Math.ceil(left)) };
}
