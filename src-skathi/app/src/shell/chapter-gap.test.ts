import { describe, expect, it } from 'vitest';
import { chapterGapArg } from './chapter-gap';

describe('chapterGapArg', () => {
  it('takes a width in CSS px, with or without the unit', () => {
    expect(chapterGapArg('2')).toBe('2px');
    expect(chapterGapArg('4px')).toBe('4px');
    expect(chapterGapArg(' 2.5 ')).toBe('2.5px');
  });
  it('leaves the stylesheet its own for anything else', () => {
    for (const v of ['', '0', '-2', 'notch', '3em', '40', 'px']) expect(chapterGapArg(v)).toBe('');
  });
});
