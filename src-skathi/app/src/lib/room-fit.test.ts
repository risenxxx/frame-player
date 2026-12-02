import { describe, expect, it } from 'vitest';

import { roomFit } from './room-fit';

/// [window, the control bar's reach]
const at = (w: number, h: number, reach = 112, inset = 16) => roomFit(w, h, 48, reach, inset);

describe("the room's panel", () => {
  it('stands beside the film, over the control bar', () => {
    const f = at(1280, 800);
    expect(f).toMatchObject({ top: 50, bottom: 124, inset: 16, width: 392, sheet: false, low: false, side: 420 });
    expect(at(960, 600)).toMatchObject({ width: 360, sheet: false, low: false });
  });

  it('is in line with a bar that is a panel, and 12 from the edge by one that is not', () => {
    expect(at(1280, 800, 98, 0).inset).toBe(12);
    expect(at(1280, 800, 98, 16).inset).toBe(16);
  });

  it('is low in a low window, and beside the film still', () => {
    expect(at(960, 401)).toMatchObject({ sheet: false, low: true });
    expect(at(640, 400)).toMatchObject({ sheet: false, low: true });
  });

  it('goes across a narrow window and takes nothing from a side there', () => {
    const f = at(480, 320);
    expect(f).toMatchObject({ sheet: true, low: true, width: 448, side: 0 });
  });

  it('never reaches the control bar where there is room for it at all', () => {
    for (const [w, h] of [[480, 320], [640, 400], [960, 401], [1280, 800], [2560, 1440]]) {
      const f = at(w, h);
      expect(f.bottom).toBeGreaterThan(112);
      expect(h - f.top - f.bottom).toBeGreaterThanOrEqual(110);
    }
  });

  it('ends over the skip button where it can, and is stood beside where it cannot', () => {
    const tall = roomFit(1280, 800, 48, 112, 16, true);
    expect(tall.bottom).toBe(at(1280, 800).bottom + 62);
    expect(tall.sideLow).toBe(0);
    expect(tall.side).toBe(420);
    const low = roomFit(960, 401, 48, 112, 16, true);
    expect(low.bottom).toBe(at(960, 401).bottom);
    expect(low.sideLow).toBe(low.side);
  });

  it('has the window to itself in the smallest mini player', () => {
    expect(roomFit(240, 135, 0, 75, 0)).toMatchObject({ top: 8, bottom: 8, sheet: true });
  });
});
