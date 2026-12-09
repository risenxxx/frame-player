// The arithmetic of the brighter text over an HDR picture (hdr-text.svelte.ts, which says what it is for):
// the tones above SDR white, and the shades' alphas for Windows' half-float window.

/** The level, in multiples of SDR white: fixed (the owner, by eye on both systems, 2026-12-07), not
 *  following the picture. */
export const HDR_TEXT_LEVEL = 1.8;

/** An sRGB hex colour (`#rrggbb`) with its light multiplied by `level`, as a relative `color(from … srgb-linear …)`:
 *  the engine converts the hex to linear light and scales it, and the result stays in `srgb-linear`, the one form
 *  Skathi keeps above white without a step (hdr-text.svelte.ts). Measured against the conversion written out here
 *  before (2026-12-09, macOS, an HDR10 picture): 10-bit captures at 1.8 byte for byte the same; at 0.5, where an
 *  8-bit capture sees every tone, 4 pixels 1 level apart (the old four decimals). */
export function brighter(hex: string, level: number): string {
  return `color(from ${hex} srgb-linear calc(r * ${level}) calc(g * ${level}) calc(b * ${level}))`;
}

/** The tones the rules use: today's white, text (#e8e8ec), dimmer text (#d6d6de), and the title bar's
 *  mark in two flat colours (its cream triangle, the middle of its amber corners: AppMark.svelte). */
export const TONES: readonly (readonly [string, string])[] = [
  ['--hdr-white', '#ffffff'],
  ['--hdr-text', '#e8e8ec'],
  ['--hdr-dim', '#d6d6de'],
  ['--hdr-mark', '#fff2dc'],
  ['--hdr-mark-edge', '#f0843a'],
];

/** The share of the picture a black layer at alpha a lets through in Windows' 8-bit window over an HDR10
 *  picture (measured with patches at 203, 400 and 1000 nits alike). */
const SHARE_8BIT: readonly (readonly [number, number])[] = [
  [0, 1],
  [0.2, 0.67],
  [0.35, 0.47],
  [0.5, 0.303],
  [0.65, 0.175],
  [0.72, 0.126],
  [0.8, 0.08],
  [0.9, 0.033],
  [0.95, 0.016],
  [1, 0],
];

/** The alpha a black layer needs in Windows' half-float window to let through what `a` lets through in
 *  the 8-bit one: 1 - the 8-bit share, interpolated between the measured points. */
export function halfFloatAlpha(a: number): number {
  const x = Math.min(1, Math.max(0, a));
  for (let i = 1; i < SHARE_8BIT.length; i++) {
    const [a1, s1] = SHARE_8BIT[i];
    if (x <= a1) {
      const [a0, s0] = SHARE_8BIT[i - 1];
      return 1 - (s0 + ((x - a0) / (a1 - a0)) * (s1 - s0));
    }
  }
  return 1;
}
