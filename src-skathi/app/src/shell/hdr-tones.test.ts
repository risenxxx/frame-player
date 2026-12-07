import { describe, expect, it } from 'vitest';
import { brighter, HDR_TEXT_LEVEL, halfFloatAlpha, TONES } from './hdr-tones';

describe('brighter', () => {
  it('writes white as the level, in linear light', () => {
    expect(brighter('#ffffff', HDR_TEXT_LEVEL)).toBe('color(srgb-linear 1.8000 1.8000 1.8000)');
  });
  it('decodes sRGB before it multiplies', () => {
    // #808080 is 0.2159 in linear light.
    expect(brighter('#808080', 2)).toBe('color(srgb-linear 0.4317 0.4317 0.4317)');
    expect(brighter('#000000', 2)).toBe('color(srgb-linear 0.0000 0.0000 0.0000)');
  });
  it('gives every tone a colour above white only through color()', () => {
    for (const [, hex] of TONES) expect(brighter(hex, HDR_TEXT_LEVEL)).toMatch(/^color\(srgb-linear [\d.]+ [\d.]+ [\d.]+\)$/);
  });
});

describe('halfFloatAlpha', () => {
  it('keeps the ends', () => {
    expect(halfFloatAlpha(0)).toBe(0);
    expect(halfFloatAlpha(1)).toBe(1);
    expect(halfFloatAlpha(-1)).toBe(0);
    expect(halfFloatAlpha(2)).toBe(1);
  });
  it('is one minus the 8-bit share at a measured point, and denser between them', () => {
    expect(halfFloatAlpha(0.5)).toBeCloseTo(0.697, 3);
    expect(halfFloatAlpha(0.9)).toBeCloseTo(0.967, 3);
    for (let a = 0.01; a < 1; a += 0.01) expect(halfFloatAlpha(a)).toBeGreaterThan(a);
  });
});

/** Every `rgba(r, g, b, a)` alpha in `text`, in order. */
const alphas = (text: string) => [...text.matchAll(/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\)/g)].map((m) => Number(m[1]));

const components = import.meta.glob('../lib/components/*.svelte', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** The body of the first rule in `file` whose selector is exactly `selector`. */
function rule(file: string, selector: string): string {
  const css = components[file] ?? '';
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} in ${file}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
}

describe("Windows' half-float shades", () => {
  // Each half-float rule is the HDR one with every alpha through halfFloatAlpha, to the third decimal.
  const pairs: [string, string, string][] = [
    ['../lib/components/TopBar.svelte', '.topscrim.hdr', ':global(html[data-hdr-window]) .topscrim.hdr'],
    ['../lib/components/Osc.svelte', '.oscscrim.hdr', ':global(html[data-hdr-window]) .oscscrim.hdr'],
    ['../lib/components/MiniButton.svelte', '.mini-play.hdr', ':global(html[data-hdr-window]) .mini-play.hdr'],
    ['../lib/components/MiniButton.svelte', '.mini-play.hdr:hover', ':global(html[data-hdr-window]) .mini-play.hdr:hover'],
    ['../lib/components/PreciseHint.svelte', '.precise-hint.hdr > span', ':global(html[data-hdr-window]) .precise-hint.hdr > span'],
    [
      '../lib/components/SeekBar.svelte',
      ".hovertip.hdr:not([data-place='near']):not([data-place='overlap']) .tiptext",
      ":global(html[data-hdr-window]) .hovertip.hdr:not([data-place='near']):not([data-place='overlap']) .tiptext",
    ],
  ];
  for (const [file, hdr, half] of pairs)
    it(`${half} follows ${hdr}`, () => {
      const want = alphas(rule(file, `    ${hdr}`)).map((a) => Number(halfFloatAlpha(a).toFixed(3)));
      expect(want.length).toBeGreaterThan(0);
      expect(alphas(rule(file, half))).toEqual(want);
    });
});
