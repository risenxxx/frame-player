import { describe, expect, it } from 'vitest';
import { ASIDE_GAP_PX, ASIDE_HOLD_PX, MIN_PIECE_PX, chapterIndexAt, cutSpan, hotPiece, pieceAt, pieceEdges, previewCovers, readoutAside } from './seek-segments';

describe('pieceEdges', () => {
  it('is one piece without chapters, and before the track has a width', () => {
    expect(pieceEdges([], 800)).toEqual([0, 1]);
    expect(pieceEdges([25, 75], 0)).toEqual([0, 1]);
  });
  it('puts every edge on a whole pixel', () => {
    const edges = pieceEdges([33.333, 66.667], 1001);
    expect(edges.map((e) => e * 1001)).toEqual([0, 334, 667, 1001]);
  });
  it('gives no gap to a boundary at either end of the track', () => {
    expect(pieceEdges([0, 0.5, 50, 99.6, 100], 1000)).toEqual([0, 0.5, 1]);
  });
  it('drops a boundary closer to the one before it than a piece can be', () => {
    // 1000 px: boundaries at 300, 304 and 320.
    expect(pieceEdges([30, 30.4, 32], 1000)).toEqual([0, 0.3, 0.32, 1]);
  });
  it('keeps a bar with more chapters than pixels for them a bar', () => {
    const marks = Array.from({ length: 199 }, (_, i) => (i + 1) / 2);
    const edges = pieceEdges(marks, 400);
    for (let i = 1; i < edges.length; i++) {
      expect(Math.round((edges[i] - edges[i - 1]) * 400)).toBeGreaterThanOrEqual(MIN_PIECE_PX);
    }
    expect(edges.length).toBe(41);
  });
  it('sorts what it is given', () => {
    expect(pieceEdges([75, 25], 1000)).toEqual([0, 0.25, 0.75, 1]);
  });
});

describe('pieceAt', () => {
  const edges = [0, 0.25, 0.75, 1];
  it('finds the piece a position is in', () => {
    expect(pieceAt(edges, 0)).toBe(0);
    expect(pieceAt(edges, 0.5)).toBe(1);
    expect(pieceAt(edges, 0.9)).toBe(2);
  });
  it('gives a position on a boundary to the piece that starts there', () => {
    expect(pieceAt(edges, 0.25)).toBe(1);
  });
  it('is past every piece at the end of the track', () => {
    expect(pieceAt(edges, 1)).toBe(3);
  });
});

describe('hotPiece', () => {
  // Three chapters on an 800px track with a 3px gap at 200 and 600: the pieces are 0-198.5, 201.5-598.5
  // and 601.5-800 in px.
  const W = 800;
  const edges = pieceEdges([25, 75], W);
  const at = (px: number) => hotPiece(edges, px / W);
  it('is none without a hover', () => {
    expect(hotPiece(edges, null)).toBe(-1);
    expect(hotPiece(edges, Number.NaN)).toBe(-1);
  });
  it('is the piece under the pointer', () => {
    expect(at(100)).toBe(0);
    expect(at(400)).toBe(1);
    expect(at(700)).toBe(2);
  });
  it('splits a gap at its middle, the boundary', () => {
    expect(at(199)).toBe(0);
    expect(at(199.9)).toBe(0);
    expect(at(200)).toBe(1);
    expect(at(201)).toBe(1);
    expect(at(599)).toBe(1);
    expect(at(600)).toBe(2);
  });
  it('holds the end pieces at and past the ends of the track', () => {
    expect(at(0)).toBe(0);
    expect(at(-30)).toBe(0);
    expect(at(800)).toBe(2);
    expect(at(830)).toBe(2);
  });
  it('is the whole track without chapters, and before the track has a width', () => {
    expect(hotPiece(pieceEdges([], W), 0.4)).toBe(0);
    expect(hotPiece(pieceEdges([25, 75], 0), 0.9)).toBe(0);
  });
  it('follows the pieces that were drawn, not boundaries too close to get a gap', () => {
    // 50% and 50.5% are 4px apart on 800px: the second gets no gap and its chapter no piece.
    const close = pieceEdges([50, 50.5], W);
    expect(close).toEqual([0, 0.5, 1]);
    expect(hotPiece(close, 0.503)).toBe(1);
  });
});

describe('cutSpan', () => {
  const edges = [0, 0.25, 0.5, 1];
  it('cuts a span to the pieces it crosses, with its own ends in the first and the last', () => {
    expect(cutSpan(edges, 0.125, 0.625)).toEqual([
      { piece: 0, left: 50, width: 50, head: true, tail: false },
      { piece: 1, left: 0, width: 100, head: false, tail: false },
      { piece: 2, left: 0, width: 25, head: false, tail: true },
    ]);
  });
  it('keeps a span inside one piece whole', () => {
    expect(cutSpan(edges, 0.3125, 0.4375)).toEqual([{ piece: 1, left: 25, width: 50, head: true, tail: true }]);
  });
  it('starts a span that begins on a boundary in the piece after it, and ends one before', () => {
    expect(cutSpan(edges, 0.25, 0.5)).toEqual([{ piece: 1, left: 0, width: 100, head: true, tail: true }]);
  });
  it('keeps a span of no length, wherever it is', () => {
    expect(cutSpan(edges, 0.375, 0.375)).toEqual([{ piece: 1, left: 50, width: 0, head: true, tail: true }]);
    expect(cutSpan(edges, 0.25, 0.25)).toEqual([{ piece: 1, left: 0, width: 0, head: true, tail: true }]);
    expect(cutSpan(edges, 0, 0)).toEqual([{ piece: 0, left: 0, width: 0, head: true, tail: true }]);
    expect(cutSpan(edges, 1, 1)).toEqual([{ piece: 2, left: 100, width: 0, head: true, tail: true }]);
  });
  it('covers the whole track with one cut per piece', () => {
    expect(cutSpan(edges, 0, 1).map((c) => [c.piece, c.left, c.width, c.head, c.tail])).toEqual([
      [0, 0, 100, true, false],
      [1, 0, 100, false, false],
      [2, 0, 100, false, true],
    ]);
  });
});

describe('chapterIndexAt', () => {
  it('finds the chapter a position is in, its start included', () => {
    expect(chapterIndexAt([0, 6, 14], 0)).toBe(0);
    expect(chapterIndexAt([0, 6, 14], 5.99)).toBe(0);
    expect(chapterIndexAt([0, 6, 14], 6)).toBe(1);
    expect(chapterIndexAt([0, 6, 14], 20)).toBe(2);
  });

  it('has no chapter before a first one that starts late', () => {
    expect(chapterIndexAt([8, 14], 0)).toBe(-1);
    expect(chapterIndexAt([8, 14], 7.9)).toBe(-1);
    expect(chapterIndexAt([8, 14], 8)).toBe(0);
  });

  it('takes a first chapter a moment past the start as covering it', () => {
    expect(chapterIndexAt([0.042, 6], 0)).toBe(0);
    expect(chapterIndexAt([1, 6], 0.5)).toBe(0);
  });

  it('has none without chapters', () => {
    expect(chapterIndexAt([], 3)).toBe(-1);
  });
});

describe('previewCovers', () => {
  // A time readout at the bar's left end, 50px wide, on the line from 10 to 27.
  const time = { left: 0, right: 50, top: 10, bottom: 27 };
  it('covers a readout it overlaps, or comes within the gap of', () => {
    expect(previewCovers(100, 120, 8, 30, time)).toBe(true); // 40..160
    expect(previewCovers(100, 2 * (100 - 50 - ASIDE_GAP_PX) + 1, 8, 30, time)).toBe(true);
  });
  it('leaves a readout the box stays clear of by more than the gap', () => {
    expect(previewCovers(100, 2 * (100 - 50 - ASIDE_GAP_PX), 8, 30, time)).toBe(false);
    expect(previewCovers(100, 60, 8, 30, time)).toBe(false); // 70..130
  });
  it('leaves a readout on another line', () => {
    expect(previewCovers(60, 120, -40, 10, time)).toBe(false); // above it, touching
    expect(previewCovers(60, 120, 27, 40, time)).toBe(false); // below it
  });
  it('covers nothing before it has a width, or a readout without one', () => {
    expect(previewCovers(20, 0, 8, 30, time)).toBe(false);
    expect(previewCovers(20, 100, 8, 30, { left: 0, right: 0, top: 10, bottom: 27 })).toBe(false);
  });
});

describe('readoutAside', () => {
  // The mini player's left end, measured on beta.76: the readout's right edge at 56, the preview's middle
  // clamped at 103, and its text 81 to 89px wide as the digits change under a hover stepped toward the end.
  const time = { left: 18, right: 56, top: 190, bottom: 205 };
  const widths = [83, 85, 87, 87, 88, 84, 84, 85, 81, 88, 88, 89, 88, 85];
  it('goes aside once and stays, where one threshold went back and forth', () => {
    let flat = false, held = false, flatFlips = 0, heldFlips = 0;
    for (const w of widths) {
      const f = previewCovers(103, w, 190, 205, time);
      const h = readoutAside(held, 103, w, 190, 205, time);
      if (f !== flat) flatFlips++;
      if (h !== held) heldFlips++;
      flat = f;
      held = h;
    }
    expect(flatFlips).toBeGreaterThan(2);
    expect(heldFlips).toBe(1);
    expect(held).toBe(true);
  });
  it('comes back once the preview is clear by the hold as well as the gap', () => {
    const clear = 2 * (103 - 56 - ASIDE_GAP_PX - ASIDE_HOLD_PX);
    expect(readoutAside(true, 103, clear + 1, 190, 205, time)).toBe(true);
    expect(readoutAside(true, 103, clear, 190, 205, time)).toBe(false);
  });
  it('goes aside at the gap alone, as before', () => {
    const near = 2 * (103 - 56 - ASIDE_GAP_PX);
    expect(readoutAside(false, 103, near, 190, 205, time)).toBe(false);
    expect(readoutAside(false, 103, near + 1, 190, 205, time)).toBe(true);
  });
  it('comes back at once when the preview leaves the line', () => {
    expect(readoutAside(true, 103, 120, 160, 186, time)).toBe(false);
  });
});
