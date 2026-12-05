import { expect, it } from 'vitest';

import { endRows } from './menu-ends';

const row = (top: number, h = 32) => ({ top, bottom: top + h });

it('the first and the last row are the ends when only the inset is beyond them', () => {
  expect(endRows([row(6), row(38), row(70)], 6, 102)).toEqual({ top: 0, bottom: 2 });
});

it('a title above or a stepper below leaves that end without a row', () => {
  // A title of 26px first, a stepper of 40px last.
  expect(endRows([row(32), row(64)], 6, 136)).toEqual({ top: -1, bottom: -1 });
  expect(endRows([row(6), row(38)], 6, 110)).toEqual({ top: 0, bottom: -1 });
});

it('one row alone is both ends; no row is none', () => {
  expect(endRows([row(5)], 5, 37)).toEqual({ top: 0, bottom: 0 });
  expect(endRows([], 5, 37)).toEqual({ top: -1, bottom: -1 });
});

it('a fraction of a pixel of layout rounding is still the edge', () => {
  expect(endRows([row(6.5), row(38.5, 31.8)], 6, 71)).toEqual({ top: 0, bottom: 1 });
});
