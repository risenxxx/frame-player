import { describe, expect, it } from 'vitest';
import { storedFrame } from './window-stored';

const entry = (o: Record<string, unknown>) => JSON.stringify(o);
const g = { x: 300, y: 200, w: 2400, h: 1350 };

describe('the remembered frame the shell places the window at', () => {
  it('is the stored frame when remembering is on', () => {
    expect(storedFrame(entry({ v: 3, remember: true, geometry: g }))).toEqual(g);
    // A frame on a monitor left of or above the main one.
    expect(storedFrame(entry({ v: 3, remember: true, geometry: { ...g, x: -2000, y: -300 } }))).toEqual({ ...g, x: -2000, y: -300 });
  });

  it('is none when remembering is off, or from a payload before version 2', () => {
    expect(storedFrame(entry({ v: 3, remember: false, geometry: g }))).toBeNull();
    expect(storedFrame(entry({ v: 3, geometry: g }))).toBeNull();
    expect(storedFrame(entry({ remember: true, geometry: g }))).toBeNull();
    expect(storedFrame(entry({ v: 1, remember: true, geometry: g }))).toBeNull();
  });

  it('is none for nothing stored, a broken entry or a frame nobody stores', () => {
    expect(storedFrame(null)).toBeNull();
    expect(storedFrame('')).toBeNull();
    expect(storedFrame('{')).toBeNull();
    expect(storedFrame('null')).toBeNull();
    expect(storedFrame(entry({ v: 3, remember: true, geometry: null }))).toBeNull();
    expect(storedFrame(entry({ v: 3, remember: true, geometry: { ...g, w: 80 } }))).toBeNull();
    expect(storedFrame(entry({ v: 3, remember: true, geometry: { ...g, h: '900' } }))).toBeNull();
  });
});
