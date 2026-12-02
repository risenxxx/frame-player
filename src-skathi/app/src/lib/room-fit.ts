/**
 * Where the room's panel stands: beside the film, under the title bar and over
 * the control bar, or across the window where there is no room beside.
 */

export interface RoomFit {
  top: number;
  bottom: number;
  /// From the window's side, both sides in a sheet.
  inset: number;
  width: number;
  /// Across the window: nothing of the film is beside it.
  sheet: boolean;
  /// Little height: the head is one row and the actions scroll with the rest.
  low: boolean;
  /// What it takes from the window's right side, for what stands there.
  side: number;
  /// The same just over the control bar, where the skip button is: 0 when the
  /// panel ends over the button.
  sideLow: number;
}

/// The least inset, and the space over the control bar.
export const ROOM_INSET = 12;
/// Under the title bar.
const UNDER_TITLE = 2;

/// A panel and as much film again beside it: below this it is a sheet.
const BESIDE_FROM = 640;
const WIDE_FROM = 1100;
const WIDTH = 360;
const WIDTH_WIDE = 392;

const LOW_BELOW = 340;
/// Less than this between the bars is no panel at all; it then has the window.
const LEAST = 110;

/// The skip button and the space under it, and what a panel keeps for itself
/// where it makes way: the button moved beside it would stand on the subtitles.
const SKIP = 62;
const SKIP_LEAVES = 200;

export function roomFit(
  windowW: number,
  windowH: number,
  topBar: number,
  barReach: number,
  barInset: number,
  skip = false,
): RoomFit {
  const inset = Math.max(ROOM_INSET, barInset);
  const sheet = windowW < BESIDE_FROM;
  const width = sheet ? Math.max(0, windowW - 2 * inset) : windowW >= WIDE_FROM ? WIDTH_WIDE : WIDTH;
  let top = topBar + UNDER_TITLE;
  let bottom = barReach + ROOM_INSET;
  if (windowH - top - bottom < LEAST) top = bottom = 8;
  const over = skip && !sheet && windowH - top - bottom - SKIP >= SKIP_LEAVES;
  if (over) bottom += SKIP;
  const side = sheet ? 0 : inset + width + ROOM_INSET;
  return {
    top,
    bottom,
    inset,
    width,
    sheet,
    low: windowH - top - bottom < LOW_BELOW,
    side,
    sideLow: over ? 0 : side,
  };
}
