import { describe, expect, it } from 'vitest';

import { TORRENT_GAP, TORRENT_H, TORRENT_MIN, TORRENT_PICTURE, asLayout, asTab, gridCard, homeSize, inView, railLength, railStep, tabIn, torrentGrid } from './home-layout';

describe('what is remembered', () => {
  it('takes what it knows and falls back', () => {
    expect(asLayout('columns')).toBe('columns');
    expect(asLayout(undefined)).toBe('center');
    expect(asLayout('grid')).toBe('center');
    expect(asTab('torrents')).toBe('torrents');
    expect(asTab(3)).toBe('recent');
  });

  it('shows another tab while the remembered one has nothing', () => {
    expect(tabIn('torrents', { recent: true, torrents: true })).toBe('torrents');
    expect(tabIn('torrents', { recent: true, torrents: false })).toBe('recent');
    expect(tabIn('recent', { recent: false, torrents: true })).toBe('torrents');
    expect(tabIn('recent', { recent: false, torrents: false })).toBeNull();
  });
});

describe('homeSize', () => {
  it('makes one column of two where they do not fit', () => {
    expect(homeSize('columns', 760, 600).layout).toBe('columns');
    expect(homeSize('columns', 759, 600).layout).toBe('classic');
    expect(homeSize('center', 480, 320).layout).toBe('center');
  });

  it('has a larger panel in a tall window, and one height for both tabs', () => {
    expect(homeSize('center', 1280, 719)).toMatchObject({ card: 200, torrentRows: 1, large: false });
    expect(homeSize('center', 1280, 720)).toMatchObject({ card: 320, torrentRows: 2, large: true });
    for (const [w, h] of [[480, 320], [560, 800], [960, 600], [1100, 736], [1280, 800], [1600, 1000]]) {
      const s = homeSize('center', w, h);
      const rows = s.torrentRows * TORRENT_H + (s.torrentRows - 1) * TORRENT_GAP;
      expect(s.rail).toBeGreaterThanOrEqual(rows);
      // The panel leaves the name block its room, except where the screen scrolls anyway.
      if (!s.low) expect(h - 48 - (34 + 12 + s.rail + 22)).toBeGreaterThan(290);
    }
  });

  it('never gives a column less than nothing', () => {
    for (let w = 480; w <= 2400; w += 20) {
      for (const layout of ['center', 'columns', 'classic'] as const) {
        const s = homeSize(layout, w, 700);
        expect(s.body).toBeGreaterThan(300);
        expect(s.view).toBeLessThanOrEqual(w);
        expect(torrentGrid(s.body, 2).width).toBeGreaterThanOrEqual(TORRENT_MIN);
      }
    }
  });
});

describe('torrentGrid', () => {
  it('is two across when there is more than one and both fit', () => {
    expect(torrentGrid(900, 1)).toEqual({ columns: 1, width: 340 });
    expect(torrentGrid(900, 2)).toEqual({ columns: 2, width: 340 });
    expect(torrentGrid(640, 7)).toEqual({ columns: 2, width: 314 });
    expect(torrentGrid(630, 7)).toEqual({ columns: 1, width: 340 });
    expect(torrentGrid(300, 7)).toEqual({ columns: 1, width: 300 });
  });

  it('keeps the picture 16:9 at full height and the text readable', () => {
    expect(TORRENT_PICTURE).toBe(192);
    expect(TORRENT_MIN - TORRENT_PICTURE).toBeGreaterThanOrEqual(120);
  });
});

describe('gridCard', () => {
  it('fills the row with its gaps', () => {
    expect(gridCard(1220, 5)).toBeCloseTo(231.2);
    expect(gridCard(520, 2)).toBe(252);
  });
});

describe('a rail', () => {
  it('is as long as what is in it', () => {
    expect(railLength(0, 200, 16, { left: 40, right: 40 })).toBe(0);
    expect(railLength(3, 200, 16, { left: 40, right: 40 })).toBe(712);
  });

  it('counts what is in view, and the next', () => {
    const s = homeSize('center', 1280, 600);
    expect(inView(0, s)).toBe(7);
    expect(inView(216, s)).toBe(8);
  });

  it('is walked by the arrows, a column at a time', () => {
    expect(railStep('ArrowRight', 0, 3, 1)).toBe(1);
    expect(railStep('ArrowRight', 2, 3, 1)).toBeNull();
    expect(railStep('ArrowLeft', 0, 3, 1)).toBeNull();
    expect(railStep('ArrowDown', 0, 3, 1)).toBeNull();
    expect(railStep('End', 0, 3, 1)).toBe(2);
    // 0 2 4
    // 1 3
    expect(railStep('ArrowRight', 1, 5, 2)).toBe(3);
    expect(railStep('ArrowRight', 3, 5, 2)).toBe(4);
    expect(railStep('ArrowRight', 4, 5, 2)).toBeNull();
    expect(railStep('ArrowDown', 4, 5, 2)).toBeNull();
    expect(railStep('ArrowDown', 2, 5, 2)).toBe(3);
    expect(railStep('ArrowUp', 3, 5, 2)).toBe(2);
    expect(railStep('ArrowUp', 2, 5, 2)).toBeNull();
    expect(railStep('KeyA', 2, 5, 2)).toBeNull();
  });
});
