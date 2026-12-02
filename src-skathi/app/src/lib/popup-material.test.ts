import { describe, expect, it } from 'vitest';

import { THEMES } from './appearance';
import { POPUP_MATERIAL, arrowValue, colorRgb, plateFill, popupMaterial } from './popup-material';

describe('the material of a menu in its own window', () => {
  it('is given for every theme', () => {
    for (const theme of THEMES) expect(POPUP_MATERIAL[theme]).toBeDefined();
  });

  it('never fills a plate over a material less than the text needs', () => {
    for (const theme of THEMES) {
      const m = popupMaterial(theme);
      // Under 0.8 the third level of text is below 4.5:1 over a white desktop (measured).
      if (m.backdrop === 'acrylic') expect(m.plate).toBeGreaterThanOrEqual(0.8);
      // Nothing behind the page: a plate that is not solid would show the desktop sharp.
      else expect(m.plate).toBe(1);
    }
  });

  it('falls back to the glass theme for a theme it does not know', () => {
    expect(popupMaterial('other' as never)).toBe(POPUP_MATERIAL.glass);
  });
});

describe('colorRgb', () => {
  it('reads the forms the themes write their plate in', () => {
    expect(colorRgb('rgba(20, 20, 26, 0.9)')).toEqual([20, 20, 26]);
    expect(colorRgb(' rgba(27,27,33,0.97) ')).toEqual([27, 27, 33]);
    expect(colorRgb('#111114')).toEqual([17, 17, 20]);
    expect(colorRgb('#abc')).toEqual([170, 187, 204]);
    expect(colorRgb('#11111480')).toEqual([17, 17, 20]);
    expect(colorRgb('rgb(1 2 3 / 50%)')).toEqual([1, 2, 3]);
  });

  it('answers null for what it cannot read', () => {
    expect(colorRgb('')).toBeNull();
    expect(colorRgb('var(--plate)')).toBeNull();
    expect(colorRgb('#12')).toBeNull();
    expect(colorRgb('#ggg')).toBeNull();
    expect(colorRgb('rgb(a, b, c)')).toBeNull();
  });
});

describe('plateFill', () => {
  it('fills the theme plate to the given part', () => {
    expect(plateFill('rgba(20, 20, 26, 0.9)', 0.9)).toBe('rgba(20, 20, 26, 0.9)');
    expect(plateFill('rgba(20, 20, 26, 0.9)', 0.72)).toBe('rgba(20, 20, 26, 0.72)');
    expect(plateFill('rgba(27, 27, 33, 0.97)', 1)).toBe('rgb(27, 27, 33)');
    expect(plateFill('#111114', 1)).toBe('rgb(17, 17, 20)');
  });

  it('leaves a colour it cannot read as it is', () => {
    expect(plateFill(' color-mix(in srgb, red, blue) ', 0.9)).toBe('color-mix(in srgb, red, blue)');
  });
});

describe('arrowValue', () => {
  it('steps by one, by ten with Shift, and stays in the range', () => {
    expect(arrowValue(0, 'ArrowRight', false)).toBe(1);
    expect(arrowValue(0, 'ArrowLeft', false)).toBe(-1);
    expect(arrowValue(5, 'ArrowRight', true)).toBe(15);
    expect(arrowValue(95, 'ArrowRight', true)).toBe(100);
    expect(arrowValue(-100, 'ArrowLeft', false)).toBe(-100);
    expect(arrowValue(3, 'ArrowLeft', false, 0, 10)).toBe(2);
  });
});
