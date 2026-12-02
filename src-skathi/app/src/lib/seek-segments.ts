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
