/**
 * Where things stand on the home screen, as arithmetic: which of the three layouts a window of this
 * size gets, what its cards and its columns measure, and which tab is up. Everything here follows
 * from the window and from how much there is to show, never from what a card holds or a picture
 * that arrives, so the first frame is the last one.
 *
 * Pure: the sizes are CSS pixels, the drawing is StartScreen's.
 */

export const HOME_LAYOUTS = ['center', 'columns', 'classic'] as const;
/// `center`: the name in the middle, a panel with two tabs along the bottom. `columns`: the name at
/// the left, what was watched at the right. `classic`: one centred column, as in version 1.
export type HomeLayout = (typeof HOME_LAYOUTS)[number];

/// "Continue watching", "Recently watched", the torrents.
export const HOME_TABS = ['recent', 'seen', 'torrents'] as const;
export type HomeTab = (typeof HOME_TABS)[number];
export type HomeHas = Record<HomeTab, boolean>;

export function asLayout(raw: unknown): HomeLayout {
  return HOME_LAYOUTS.includes(raw as HomeLayout) ? (raw as HomeLayout) : 'center';
}

export function asTab(raw: unknown): HomeTab {
  return HOME_TABS.includes(raw as HomeTab) ? (raw as HomeTab) : 'recent';
}

/** The tab that is up: the one remembered, while it has something, else the first that has; null with nothing in any. */
export function tabIn(wanted: HomeTab, has: HomeHas): HomeTab | null {
  if (has[wanted]) return wanted;
  return HOME_TABS.find((tab) => has[tab]) ?? null;
}

/** The tabs drawn: those with something in them. */
export function tabsOf(has: HomeHas): HomeTab[] {
  return HOME_TABS.filter((tab) => has[tab]);
}

/**
 * The two other layouts show the torrents as a section of their own, and the two lists of what was
 * watched as tabs over one rail: which of those is up. The same remembered tab as the centred
 * layout's, so that a change of layout keeps it.
 */
export function listIn(wanted: HomeTab, has: Pick<HomeHas, 'recent' | 'seen'>): 'recent' | 'seen' {
  return has.seen && (wanted === 'seen' || !has.recent) ? 'seen' : 'recent';
}

/// Between the cards of a rail, and between those of a grid across.
export const GAP = 16;
/// Between torrent cards, across and down.
export const TORRENT_GAP = 12;
/// A torrent's card, the same everywhere: the width gives way only where two would not stand side by
/// side otherwise. Its picture is 16:9 at the card's full height, whatever the width; the text takes
/// what is left.
export const TORRENT_W = 340;
export const TORRENT_H = 108;
export const TORRENT_PICTURE = (TORRENT_H * 16) / 9;
/// The least a card may be and still hold its lines: the picture and 120px of text.
export const TORRENT_MIN = TORRENT_PICTURE + 120;
/// The centred layout's large recent card, in a tall window: as tall with its caption as two rows of
/// torrents, which is why it is a number of its own and not the torrent card's width.
const LARGE_CARD = 320;
/// Under a frame: the gap, the line of the name, the line of what is left.
export const CAPTION = 49;

/// A window this tall has the panel of the centred layout at its larger size.
const TALL = 720;
/// Under this two columns are one.
const FOLD = 760;

export interface HomeSize {
  layout: HomeLayout;
  /// What the parts of the screen are drawn at.
  size: 'wide' | 'mid' | 'narrow';
  /// So low that the screen scrolls from its top.
  low: boolean;
  /// The window's side margin.
  pad: number;
  /// A card of the rail, and the rail itself.
  card: number;
  rail: number;
  /// The rail's frames are larger than a small frame is decoded.
  large: boolean;
  /// The rail's visible width, its own margins included, and those margins.
  view: number;
  railPad: { left: number; right: number };
  /// What stands in columns: how wide it is.
  body: number;
  /// The whole list: cards across.
  columns: number;
  /// Rows of torrent cards in the centred layout's panel.
  torrentRows: 1 | 2;
  /// The left column of the two.
  aside: number;
}

function cardHeight(width: number): number {
  return Math.ceil((width * 9) / 16) + CAPTION;
}

export function homeSize(chosen: HomeLayout, w: number, h: number): HomeSize {
  const layout = chosen === 'columns' && w < FOLD ? 'classic' : chosen;
  const size = w >= 1000 ? 'wide' : w >= 700 ? 'mid' : 'narrow';
  const pad = { wide: 40, mid: 24, narrow: 20 }[size];
  const base = { layout, size, low: h < 400, pad, large: false, torrentRows: 1, aside: 0 } as const;

  if (layout === 'center') {
    const tall = h >= TALL;
    const card = tall ? LARGE_CARD : size === 'narrow' ? 176 : 200;
    return {
      ...base,
      card,
      // Two rows of torrents are as tall as one large card, to a pixel: the panel's height is one
      // number whichever tab is up.
      rail: Math.max(cardHeight(card), tall ? 2 * TORRENT_H + TORRENT_GAP : TORRENT_H),
      large: tall,
      view: w,
      railPad: { left: pad, right: pad },
      body: w - 2 * pad,
      columns: w >= 1500 ? 6 : { wide: 5, mid: 4, narrow: 2 }[size],
      torrentRows: tall ? 2 : 1,
    };
  }

  if (layout === 'columns') {
    const wide = size === 'wide';
    const aside = wide ? 440 : 368;
    const side = wide ? { left: 52, right: 48 } : { left: 28, right: 28 };
    const body = w - aside - side.left - side.right;
    const card = wide ? 212 : 228;
    return {
      ...base,
      card,
      rail: cardHeight(card),
      view: body + side.right,
      railPad: { left: 0, right: side.right },
      body,
      columns: body >= 900 ? 4 : body >= 600 ? 3 : 2,
      aside,
    };
  }

  const inner = size === 'narrow' ? pad : 24;
  const body = Math.min(900, w - 2 * inner);
  const card = w < 500 ? 176 : 200;
  return {
    ...base,
    card,
    rail: cardHeight(card),
    view: body,
    railPad: { left: 0, right: 0 },
    body,
    columns: size === 'narrow' ? 2 : 4,
  };
}

/// The steps a card's width is rounded up to, in device pixels: a few sizes rather than one per
/// window width, and never so far over the drawn size that it is drawn below 0.8 of it, where
/// Skathi's resampler keeps a second, smaller copy of the picture besides the decode. Finer under
/// `POSTER_FINE`, where one coarse step would be more than that.
const POSTER_STEP = 64;
const POSTER_FINE = 320;
const POSTER_MAX = 960;

/**
 * The width to ask a card's picture at: its CSS width at the display's scale, rounded up to a step.
 * **A poster is decoded at the size it is drawn**: Skathi keeps the decoded pixels of every picture it
 * shows besides the texture, and a picture drawn below 0.8 of its size gets a second copy on top.
 */
export function posterWidth(cssWidth: number, scale: number): number {
  const device = Math.max(1, cssWidth) * (scale > 0 ? scale : 1);
  const step = device > POSTER_FINE ? POSTER_STEP : POSTER_STEP / 2;
  return Math.min(POSTER_MAX, Math.ceil(device / step) * step);
}

/** How many of the rail's cards are in view or next to it, for a rail scrolled by `x`. */
export function inView(x: number, size: Pick<HomeSize, 'view' | 'card'>): number {
  return Math.ceil((x + size.view) / (size.card + GAP)) + 1;
}

/** A rail's length: `count` things of one width, its margins included. */
export function railLength(count: number, width: number, gap: number, pad: { left: number; right: number }): number {
  return count > 0 ? pad.left + count * width + (count - 1) * gap + pad.right : 0;
}

/** A card of the whole list: its column's width. */
export function gridCard(body: number, columns: number): number {
  return (body - (columns - 1) * GAP) / columns;
}

/** Torrent cards in a column of the page: two across when there is more than one and both fit. */
export function torrentGrid(body: number, count: number): { columns: 1 | 2; width: number } {
  const two = count > 1 && body >= 2 * TORRENT_MIN + TORRENT_GAP;
  const room = two ? Math.floor((body - TORRENT_GAP) / 2) : body;
  return { columns: two ? 2 : 1, width: Math.min(TORRENT_W, room) };
}

/**
 * Which card an arrow key leads to from `at`, in a rail of `rows` filled a column at a time, or
 * null where there is none that way.
 */
export function railStep(key: string, at: number, count: number, rows: number): number | null {
  let to: number;
  if (key === 'Home') to = 0;
  else if (key === 'End') to = count - 1;
  else if (key === 'ArrowLeft') to = at - rows;
  else if (key === 'ArrowRight') to = Math.min(at + rows, Math.floor((count - 1) / rows) > Math.floor(at / rows) ? count - 1 : at);
  else if (key === 'ArrowUp') to = at % rows > 0 ? at - 1 : at;
  else if (key === 'ArrowDown') to = at % rows < rows - 1 ? at + 1 : at;
  else return null;
  return to >= 0 && to < count && to !== at ? to : null;
}
