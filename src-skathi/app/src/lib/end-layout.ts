/**
 * The end screen's arithmetic: how large the row may be in the room it has, how
 * long the countdown has left, what a card calls its entry.
 */

import { episodeMarker, parseEpisode } from './format';
import { episodeCode } from './recents';

/** One size of the row, in CSS pixels. */
export interface EndSize {
  /// A card's width; 0 is a button with a glyph in place of the card.
  card: number;
  /// Lines of the entry's name under the frame; 0 is a tooltip instead.
  nameLines: 0 | 1 | 2;
  /// The replay button, and the glyph buttons beside it when there are no cards.
  replay: number;
  /// Between the cards and the replay button.
  gap: number;
  /// Between the row and the two actions.
  below: number;
  /// Cancel and hide. Without them Escape and a click on the picture remain.
  actions: boolean;
}

/// Largest first.
const SIZES: readonly EndSize[] = [
  { card: 288, nameLines: 2, replay: 84, gap: 40, below: 28, actions: true },
  { card: 224, nameLines: 2, replay: 72, gap: 28, below: 18, actions: true },
  { card: 176, nameLines: 1, replay: 64, gap: 24, below: 14, actions: true },
  { card: 144, nameLines: 1, replay: 56, gap: 20, below: 12, actions: true },
  { card: 112, nameLines: 0, replay: 48, gap: 20, below: 10, actions: true },
  { card: 0, nameLines: 0, replay: 44, gap: 16, below: 10, actions: true },
  { card: 0, nameLines: 0, replay: 32, gap: 12, below: 0, actions: false },
];

/// The card's text, as the stylesheet has it: the label with the space over it,
/// a line of the name, the actions' height.
const LABEL_H = 26;
const NAME_LINE_H = 20;
export const ACTIONS_H = 30;

/// The least width the actions need, in the longest language: with the cards,
/// and without them, where the seconds stand beside them.
const ACTIONS_W = 264;
const ACTIONS_W_BARE = 320;

/// Kept from the title bar, the control bar and the window's sides.
export const END_MARGIN_X = 16;
export const END_MARGIN_Y = 8;

/// The wide row is for a window with room around it.
const WIDE_FROM = 1100;

export function rowHeight(s: EndSize): number {
  const row = s.card
    ? Math.max((s.card * 9) / 16 + LABEL_H + s.nameLines * NAME_LINE_H, s.replay)
    : s.replay;
  return row + (s.actions ? s.below + ACTIONS_H : 0);
}

export function rowWidth(s: EndSize): number {
  const row = 2 * (s.card || s.replay) + s.replay + 2 * s.gap;
  return s.actions ? Math.max(row, s.card ? ACTIONS_W : ACTIONS_W_BARE) : row;
}

/** The largest row that fits between the two bars. */
export function endSize(windowW: number, windowH: number, top: number, bottom: number): EndSize {
  const w = windowW - 2 * END_MARGIN_X;
  const h = windowH - top - bottom - 2 * END_MARGIN_Y;
  const fits = (s: EndSize) =>
    rowWidth(s) <= w && rowHeight(s) <= h && (s !== SIZES[0] || windowW >= WIDE_FROM);
  return SIZES.find(fits) ?? SIZES[SIZES.length - 1];
}

/** Whole seconds until a moment, as a countdown says them: never 0 while it runs. */
export function secondsLeft(endsAt: number, now: number): number {
  return Math.max(1, Math.ceil((endsAt - now) / 1000));
}

/**
 * What a card calls its entry: an episode by its number and what is left to
 * say, cut from the name the entry already has and nothing else. The show is
 * the one that has just ended. `Show S01E05 Snow` is `S01E05 Snow`,
 * `Show S01E05` is `S01E05 Show`. A title that is the
 * episode's own, with the number only in the file's name, takes it from there;
 * a link's path is not a name, so it never does.
 */
export function entryName(
  entry: { title: string; path: string },
  isLink: boolean,
): string {
  const marker = episodeMarker(entry.title);
  if (marker) {
    const rest = entry.title.slice(marker.end).replace(/^[\s._\-–—:,)\]]+/, '').trim();
    const show = entry.title.slice(0, marker.index).replace(/[\s._\-–—:,([]+$/, '').trim();
    return `${episodeCode(marker)} ${rest || show}`.trim();
  }
  const named = isLink ? null : parseEpisode(entry.path);
  return named ? `${episodeCode(named)} ${entry.title}` : entry.title;
}
