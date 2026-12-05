import { describe, expect, it } from 'vitest';
import { isIdeographic } from './ideographic';

describe('isIdeographic', () => {
  it('takes Han, kana and Hangul', () => {
    expect(isIdeographic('第二章 开端')).toBe(true);
    expect(isIdeographic('はじまり')).toBe(true);
    expect(isIdeographic('カタカナ')).toBe(true);
    expect(isIdeographic('제1장')).toBe(true);
    expect(isIdeographic('𠀋')).toBe(true);
  });
  it('leaves Latin, Cyrillic and the rest on the baseline', () => {
    expect(isIdeographic('Intro')).toBe(false);
    expect(isIdeographic('Начало')).toBe(false);
    expect(isIdeographic('Épilogue')).toBe(false);
    expect(isIdeographic('Ελλάδα')).toBe(false);
  });
  it('lets the first letter decide, past digits, spaces and punctuation', () => {
    expect(isIdeographic('1. 第一章')).toBe(true);
    expect(isIdeographic('「序章」')).toBe(true);
    expect(isIdeographic('第二章 Intro')).toBe(true);
    expect(isIdeographic('Episode 第二章')).toBe(false);
    expect(isIdeographic('— Глава 第二')).toBe(false);
  });
  it('is not ideographic without a letter', () => {
    expect(isIdeographic('')).toBe(false);
    expect(isIdeographic('1984')).toBe(false);
    expect(isIdeographic('…')).toBe(false);
  });
});
