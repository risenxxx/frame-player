/** Copy over selected text belongs to the engine, not to the key bound to the copy chord. */

import { describe, expect, it } from 'vitest';

import { copiesSelection, dropStraySelection } from './dom';

const sel = (text: string) => ({ toString: () => text });

describe('copiesSelection', () => {
  it('lets the system copy chord through over selected text', () => {
    expect(copiesSelection('meta+KeyC', true, sel('report'))).toBe(true);
    expect(copiesSelection('ctrl+KeyC', false, sel('report'))).toBe(true);
  });

  it('keeps the chord for the player when nothing is selected', () => {
    expect(copiesSelection('meta+KeyC', true, sel(''))).toBe(false);
    expect(copiesSelection('ctrl+KeyC', false, null)).toBe(false);
    expect(copiesSelection('ctrl+KeyC', false, undefined)).toBe(false);
  });

  it('is only the copy chord of this system', () => {
    expect(copiesSelection('ctrl+KeyC', true, sel('x'))).toBe(false);
    expect(copiesSelection('meta+KeyC', false, sel('x'))).toBe(false);
    expect(copiesSelection('shift+ctrl+KeyC', false, sel('x'))).toBe(false);
    expect(copiesSelection('KeyC', false, sel('x'))).toBe(false);
  });
});

describe('dropStraySelection', () => {
  const make = (text: string, inside: unknown) => {
    const box = { nodeType: 1, parentNode: null, contains: (o: unknown) => o === inside };
    const textNode = { nodeType: 3, parentNode: box, contains: () => false };
    let cleared = false;
    return {
      sel: {
        toString: () => text,
        rangeCount: 1,
        getRangeAt: () => ({ commonAncestorContainer: textNode }),
        removeAllRanges: () => (cleared = true),
      },
      cleared: () => cleared,
    };
  };
  it('lets a selection go when the press is outside it (the room code, then the picture)', () => {
    const s = make('ABCD-12', 'code');
    dropStraySelection('picture', s.sel);
    expect(s.cleared()).toBe(true);
  });
  it('keeps it for a press inside the selected text', () => {
    const s = make('ABCD-12', 'code');
    dropStraySelection('code', s.sel);
    expect(s.cleared()).toBe(false);
  });
  it('does nothing without a selection', () => {
    const s = make('', 'code');
    dropStraySelection('picture', s.sel);
    expect(s.cleared()).toBe(false);
    expect(() => dropStraySelection('picture', null)).not.toThrow();
  });
});
