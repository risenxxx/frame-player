import { describe, expect, it } from 'vitest';
import { brighter, HDR_TEXT_LEVEL, halfFloatAlpha, TONES } from './hdr-tones';

describe('brighter', () => {
  it('asks the engine for the hex in linear light, each channel times the level', () => {
    expect(brighter('#ffffff', HDR_TEXT_LEVEL)).toBe('color(from #ffffff srgb-linear calc(r * 1.8) calc(g * 1.8) calc(b * 1.8))');
    expect(brighter('#808080', 2)).toBe('color(from #808080 srgb-linear calc(r * 2) calc(g * 2) calc(b * 2))');
  });
  it('gives every tone a colour above white only through color() in srgb-linear', () => {
    for (const [, hex] of TONES) expect(brighter(hex, HDR_TEXT_LEVEL)).toMatch(/^color\(from #[0-9a-f]{6} srgb-linear calc\(r \* [\d.]+\) calc\(g \* [\d.]+\) calc\(b \* [\d.]+\)\)$/);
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
