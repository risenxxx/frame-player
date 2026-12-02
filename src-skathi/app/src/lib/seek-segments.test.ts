import { describe, expect, it } from 'vitest';
import { MIN_PIECE_PX, cutSpan, pieceAt, pieceEdges } from './seek-segments';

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
