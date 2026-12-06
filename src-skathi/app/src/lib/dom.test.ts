/** Copy over selected text belongs to the engine, not to the key bound to the copy chord. */

import { describe, expect, it } from 'vitest';

import { copiesSelection } from './dom';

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
