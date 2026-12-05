/**
 * Whether a line of text is ideographic: its first letter Han, kana or Hangul. The seek preview's one
 * row (SeekBar.svelte) stands such a chapter title on the time's middle rather than on its baseline:
 * an ideograph has no alphabetic baseline, it hangs below it in its em box (1.6px at 12px, measured in
 * task 31), so on the time's baseline a 12px title beside 13px digits sat visibly low. The first letter
 * decides, so "第二章 Intro" is ideographic and "Episode 第二章" is not; digits, spaces and punctuation
 * before it decide nothing, and a line with no letter at all is not ideographic.
 * Ranges rather than `\p{Script=…}`: nothing here depends on the engine's Unicode tables.
 */

/** Han (with its radicals and iteration marks), kana, bopomofo and Hangul. */
const IDEO: readonly (readonly [number, number])[] = [
  [0x2e80, 0x2fdf],
  [0x3005, 0x3007],
  [0x3021, 0x3029],
  [0x3038, 0x303b],
  [0x3040, 0x30ff],
  [0x3100, 0x318f],
  [0x31a0, 0x31ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0xff66, 0xff9f],
  [0x20000, 0x3ffff],
];

/** What decides nothing: below the letters of Latin-1, general punctuation, CJK punctuation, full-width forms. */
const NEUTRAL: readonly (readonly [number, number])[] = [
  [0x0000, 0x0040],
  [0x005b, 0x0060],
  [0x007b, 0x00bf],
  [0x00d7, 0x00d7],
  [0x00f7, 0x00f7],
  [0x2000, 0x2bff],
  [0x3000, 0x303f],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
];

const within = (c: number, ranges: readonly (readonly [number, number])[]) => ranges.some(([a, b]) => c >= a && c <= b);

export function isIdeographic(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    if (within(c, IDEO)) return true;
    if (!within(c, NEUTRAL)) return false;
  }
  return false;
}
