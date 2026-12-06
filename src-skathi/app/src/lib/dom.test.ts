/** Copy over selected text belongs to the engine, not to the key bound to the copy chord. */

import { describe, expect, it } from 'vitest';

import { SELECTABLE, copiesSelection, dropStraySelection } from './dom';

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
  const make = (text: string) => {
    let cleared = false;
    return {
      sel: { toString: () => text, removeAllRanges: () => (cleared = true) },
      cleared: () => cleared,
    };
  };
  /** An element whose nearest match for the selector list is itself when `selectable`. */
  const el = (selectable: boolean) => ({
    closest: (s: string) => (s === SELECTABLE && selectable ? {} : null),
  });

  it('lets a selection go at a press on what cannot be selected (the room code, then the picture)', () => {
    const s = make('ABCD-12');
    dropStraySelection(el(false), s.sel);
    expect(s.cleared()).toBe(true);
  });
  it('lets a page-wide selection go too (Ctrl+A, then the picture)', () => {
    const s = make('everything on the page');
    dropStraySelection(el(false), s.sel);
    expect(s.cleared()).toBe(true);
  });
  it('leaves a press on selectable text to the engine, Shift+click included', () => {
    const s = make('H.264');
    dropStraySelection(el(true), s.sel);
    expect(s.cleared()).toBe(false);
  });
  it('lets it go at a press with no element', () => {
    const s = make('ABCD-12');
    dropStraySelection(null, s.sel);
    expect(s.cleared()).toBe(true);
  });
  it('does nothing without a selection', () => {
    const s = make('');
    dropStraySelection(el(false), s.sel);
    expect(s.cleared()).toBe(false);
    expect(() => dropStraySelection(el(false), null)).not.toThrow();
  });
});
