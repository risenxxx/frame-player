import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { DIGIT_FACES, digitFamily, parseDigitFace } from './digit-face';

it('reads what was stored, and Onest for anything else', () => {
  expect(parseDigitFace('rubik')).toBe('rubik');
  expect(parseDigitFace(null)).toBe('onest');
  expect(parseDigitFace('comic')).toBe('onest');
});

it('every face but Onest has its family declared, for the digits alone, and a stack that puts it first', () => {
  const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
  for (const face of DIGIT_FACES) {
    const family = digitFamily(face);
    if (!family) continue;
    const decl = css.slice(css.indexOf(`font-family: '${family}';`));
    expect(decl.slice(0, 300)).toMatch(new RegExp(`url\\('/fonts/digits-${face}\\.woff2'\\)[\\s\\S]*unicode-range: U\\+0030-0039;`));
    expect(css).toContain(`html[data-digits='${face}'] body`);
    expect(css).toMatch(new RegExp(`'FP Digits [A-Za-z]+', 'Onest'`));
  }
});
