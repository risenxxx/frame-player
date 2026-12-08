/**
 * The seekbar's track as pieces with a gap at every chapter boundary: where the
 * pieces end, and what part of a span (the A–B band, a stretch a torrent has on
 * disk) falls into each.
 *
 * A gap is nothing drawn, so every layer of the track has to stop at it: the
 * track is one element per piece, and whatever lies along it is cut to the
 * pieces it crosses. The arithmetic is here, apart from the component, because
 * it is the part that can be wrong at the ends: a boundary on the track's own
 * end, two boundaries closer than a piece can be drawn, a span that starts
 * exactly where a piece does.
 */

/// The least distance, in pixels, between two gaps and between a gap and the
/// track's end. A boundary nearer than this to the one kept before it (or to
/// either end) gets no gap: a file with a chapter every few seconds would
/// otherwise turn the bar into a row of dots, and a piece shorter than the
/// track is tall stops reading as a piece of a line. Ten leaves six pixels of
/// track between two gaps of four.
export const MIN_PIECE_PX = 10;

/// The pieces' edges as fractions of the track, from 0 to 1 inclusive: `marks`
/// are chapter boundaries in percent, `width` the track's in pixels. Each edge
/// is on a whole pixel, so a gap of an even width has both sides on the pixel
/// grid. A track that has not been measured yet (`width` 0) is one piece.
export function pieceEdges(marks: readonly number[], width: number, minPiece = MIN_PIECE_PX): number[] {
  if (!(width > 0)) return [0, 1];
  const edges = [0];
  let last = 0;
  for (const mark of [...marks].sort((a, b) => a - b)) {
    const px = Math.round((mark / 100) * width);
    if (px - last < minPiece || width - px < minPiece) continue;
    edges.push(px / width);
    last = px;
  }
  edges.push(1);
  return edges;
}

/// The piece a position (a fraction of the track) is in. A position on an edge
/// belongs to the piece that starts there, and the track's end to no piece:
/// every piece before the returned index is wholly behind the position.
export function pieceAt(edges: readonly number[], at: number): number {
  let i = 0;
  while (i < edges.length - 1 && at >= edges[i + 1]) i++;
  return i;
}

/// The piece the hovered place is in, which the bar draws thicker (SeekBar.svelte, `.seekpiece.hot`), or
/// -1 for none: no hover, or a place that is not a number. `at` is a fraction of the track, clamped to it,
/// so a pointer past either end (the hit band is the row's whole width) is over the piece at that end.
/// A gap is split at its middle, which is the boundary itself: its left half belongs to the piece before
/// it, its right half to the piece after (`pieceAt`), so moving across a gap hands the thickening over
/// once, where the chapter changes, and never leaves the bar with no piece thickened.
export function hotPiece(edges: readonly number[], at: number | null): number {
  if (at === null || !Number.isFinite(at) || edges.length < 2) return -1;
  return Math.min(edges.length - 2, pieceAt(edges, Math.min(1, Math.max(0, at))));
}

/// The part of a span inside one piece, in percent of that piece.
export interface Cut {
  piece: number;
  left: number;
  width: number;
  /// Whether the span's own start and end are in this piece (and not a cut
  /// made by a gap): where a span that has ends drawn draws them.
  head: boolean;
  tail: boolean;
}

/// A span (`from`..`to`, fractions of the track) cut to the pieces it crosses.
/// A span of no length (the A mark alone) is one cut of no width in the piece
/// that holds it.
export function cutSpan(edges: readonly number[], from: number, to: number): Cut[] {
  const cuts: Cut[] = [];
  const last = edges.length - 2;
  for (let i = 0; i <= last; i++) {
    const a = edges[i];
    const b = edges[i + 1];
    const len = b - a;
    if (!(len > 0)) continue;
    const head = from >= a && (from < b || i === last);
    const tail = to <= b && (to > a || (i === 0 && to >= a) || (head && to === from));
    const l = Math.max(from, a);
    const r = Math.min(to, b);
    if (r <= l && !(head && to === from)) continue;
    cuts.push({ piece: i, left: ((l - a) / len) * 100, width: (Math.max(0, r - l) / len) * 100, head, tail });
  }
  return cuts;
}

/// A first chapter that starts within this of the film's start covers it: a
/// muxer writes 0, or a frame's worth past it, and either is "from the start".
export const CHAPTER_FROM_START_S = 1;

/// The chapter a position of the preview is in, or null where the film has no
/// chapter: before the first one, when that one starts later than
/// `CHAPTER_FROM_START_S` (a Matroska file may begin its chapters anywhere; an
/// MP4's muxer moves the first to 0). `starts` are the chapters' start times,
/// in the list's order, which is mpv's (by time).
export function chapterIndexAt(starts: readonly number[], time: number): number {
  for (let i = starts.length - 1; i >= 0; i--) {
    if (time >= starts[i]) return i;
  }
  return starts.length > 0 && starts[0] <= CHAPTER_FROM_START_S ? 0 : -1;
}

/// A box in the window's CSS pixels.
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/// How near, in CSS pixels, the preview may come to one of the bar's time readouts before that
/// readout steps aside: overlap, plus this much air.
export const ASIDE_GAP_PX = 4;

/// Whether the hover preview covers a time readout, which then steps aside. The preview's box is
/// centred on `mid` (the pointer's place, which the caller knows exactly) and `width` wide as it is
/// drawn, a long chapter title capped and cut; `top` and `bottom` are its lines'. A box with no
/// width (one not laid out yet) covers nothing.
export function previewCovers(mid: number, width: number, top: number, bottom: number, readout: Box, gap = ASIDE_GAP_PX): boolean {
  if (!(width > 0) || readout.right <= readout.left) return false;
  const left = mid - width / 2;
  const right = mid + width / 2;
  return left < readout.right + gap && right > readout.left - gap && top < readout.bottom && bottom > readout.top;
}

/// How much farther, in CSS pixels, a readout that has stepped aside wants the preview to be before it
/// comes back. The preview's width changes with its digits (proportional ones: 81 to 89px for the same
/// title in the mini player, measured), and near either end of the bar its middle stands still, clamped:
/// with one threshold, a hover stepped along there put the readout aside and back on every other move,
/// and the time over the bar's end blinked (the owner, beta.76). Larger than half of that range.
export const ASIDE_HOLD_PX = 6;

/// `previewCovers` with a memory: a readout that is aside (`was`) stays aside until the preview is clear
/// of it by `ASIDE_HOLD_PX` more than the gap that put it there.
export function readoutAside(was: boolean, mid: number, width: number, top: number, bottom: number, readout: Box): boolean {
  return previewCovers(mid, width, top, bottom, readout, was ? ASIDE_GAP_PX + ASIDE_HOLD_PX : ASIDE_GAP_PX);
}
