// The arithmetic of the brighter text over an HDR picture (hdr-text.svelte.ts, which says what it is for):
// the tones above SDR white, and the shades' alphas for Windows' half-float window.

/** The level, in multiples of SDR white: fixed (the owner, by eye on both systems, 2026-12-07), not
 *  following the picture. */
export const HDR_TEXT_LEVEL = 1.8;

/** An sRGB hex colour (`#rrggbb`) with its light multiplied by `level`, as `color(srgb-linear …)`. */
export function brighter(hex: string, level: number): string {
  const lin = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return `color(srgb-linear ${lin.map((c) => (c * level).toFixed(4)).join(' ')})`;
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
