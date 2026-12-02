/**
 * The accent, pure: the colours that go with one, the set to choose from and the rule for a colour
 * that is not in the set (the viewer's own, the system's).
 *
 * A component never sees this. It reads the tokens (`tokens`) off the root element, where
 * `accent.svelte.ts` writes them; `app.css` holds the violet's as the sheet's own values.
 *
 * Everything is OKLCH: a hue and a lightness the eye agrees with, so the same rule holds for every
 * hue. The contrast each colour keeps is asserted over the whole set and over every hue
 * (accent.test.ts): 4.5 for what stands on the fill and for coloured text, 3 for lines and glyphs.
 */

export interface Accent {
  /// What a primary button is filled with, at rest and under the pointer.
  fill: string;
  hover: string;
  /// A line or a glyph: focus, the chosen card, progress. Never the app's mark (`AppMark`).
  line: string;
  /// Accent-coloured text.
  text: string;
  /// Text and glyphs on the fill.
  on: string;
}

export interface States {
  error: string;
  warn: string;
  ok: string;
}

/// The surfaces the rule is held against: a sheet, a card on it, the lightest fill of a control, and
/// the glass bar over a white picture (measured: white on it is 5.2).
export const SHEET = '#1d1d23';
export const CARD = '#2a2a31';
export const CONTROL = '#34343c';
export const GLASS = '#6c6c6e';

// ---- Colour ----------------------------------------------------------------

type Triple = [number, number, number];

const rgb = (hex: string): Triple => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Triple;
const hex = (c: readonly number[]) =>
  `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encoded = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function oklab(color: string): Triple {
  const [r, g, b] = rgb(color).map(linear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function linearOf(L: number, C: number, H: number): Triple {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (c: Triple) => c.every((v) => v >= -0.0005 && v <= 1.0005);

/** Lightness, chroma and hue of a colour. */
export function oklch(color: string): Triple {
  const [L, a, b] = oklab(color);
  return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

/** The colour, with as much of the chroma asked for as a screen has there. */
export function fromOklch(L: number, C: number, H: number): string {
  for (let c = C; c >= 0; c -= 0.002) {
    const at = linearOf(L, c, H);
    if (inGamut(at)) return hex(at.map((v) => encoded(Math.max(0, v))));
  }
  return hex([L, L, L]);
}

/** The most chroma a screen has at a lightness of a hue. */
function maxChroma(L: number, H: number): number {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 18; i++) {
    const c = (lo + hi) / 2;
    if (inGamut(linearOf(L, c, H))) lo = c;
    else hi = c;
  }
  return lo;
}

/** The lightness a hue is strongest at. */
function cusp(H: number): number {
  let best: [number, number] = [0, 0];
  for (let L = 0.4; L <= 0.96; L += 0.01) {
    const c = maxChroma(L, H);
    if (c > best[1]) best = [L, c];
  }
  return best[0];
}

function luminance(color: string): number {
  const [r, g, b] = rgb(color).map(linear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** How far apart two colours are to the eye (OKLab; white and black are 1 apart). */
export function distance(a: string, b: string): number {
  const p = oklab(a);
  const q = oklab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

// ---- The rule --------------------------------------------------------------

/// No colour of its own: text on white is dark, and a line is an off-white.
export const WHITE: Accent = { fill: '#ffffff', hover: '#e2e2e8', line: '#f4f4f8', text: '#f4f4f8', on: '#141418' };
/// Under this chroma a colour is a grey.
const GREY = 0.03;

/** What goes with a fill: the text on it, its hover, the line and the text in its hue. */
export function accentOf(fill: string, on?: string): Accent {
  const [L, C, H] = oklch(fill);
  if (C < GREY) return WHITE;
  const ink = on ?? (contrast(fill, '#ffffff') >= 4.5 ? '#ffffff' : fromOklch(0.19, Math.min(0.06, C), H));
  // Away from what stands on it: darker under white, lighter under a dark text.
  const up = Math.min(0.95, L + 0.06);
  const hover = ink === '#ffffff' ? fromOklch(L - 0.06, C, H) : fromOklch(up, Math.min(C, maxChroma(up, H)), H);
  let l = L;
  let line = fill;
  while (Math.min(contrast(line, CARD), contrast(line, SHEET)) < 4 && l < 0.9) {
    l += 0.01;
    line = fromOklch(l, Math.min(C, maxChroma(l, H)), H);
  }
  let t = Math.max(l, 0.78);
  let text = fromOklch(t, Math.min(C, maxChroma(t, H), 0.15), H);
  while (contrast(text, CONTROL) < 4.6 && t < 0.96) {
    t += 0.01;
    text = fromOklch(t, Math.min(C, maxChroma(t, H), 0.14), H);
  }
  return { fill, hover, line, text, on: ink };
}

/**
 * An accent by its hue (degrees) and its level (0 to 1, how juicy). The lightness is the rule's:
 * where the hue is strongest, moved until what stands on the fill can be read.
 */
export function accentOfHue(hue: number, level: number): Accent {
  const H = ((hue % 360) + 360) % 360;
  const j = Math.min(1, Math.max(0, level));
  let L = cusp(H);
  const white = L < 0.62;
  const chroma = (l: number) => Math.min(maxChroma(l, H), 0.235) * (0.45 + 0.55 * j);
  const ink = fromOklch(0.19, 0.05, H);
  if (white) {
    L = Math.min(0.62, L + 0.08);
    while (contrast(fromOklch(L, chroma(L), H), '#ffffff') < 4.6) L -= 0.005;
  } else {
    L = Math.min(0.86, Math.max(0.66, L));
    while (contrast(fromOklch(L, chroma(L), H), ink) < 5) L += 0.005;
  }
  return accentOf(fromOklch(L, chroma(L), H), white ? '#ffffff' : ink);
}

/** A glyph that is on, on the control bar: light enough in its hue for a bar over any picture. */
export function barGlyph(a: Accent): string {
  const [, C, H] = oklch(a.text);
  if (C < GREY) return '#ffffff';
  let color = a.text;
  for (let l = oklch(a.text)[0]; contrast(color, GLASS) < 3.1 && l < 0.97; l += 0.01) color = fromOklch(l, Math.min(C, maxChroma(l, H)), H);
  return color;
}

/** The system's accent: its hue at full strength, and white for a grey (macOS Graphite). */
export function accentOfSystem(color: string): Accent {
  const [, C, H] = oklch(color);
  return C < GREY ? WHITE : accentOfHue(H, 1);
}

// ---- The set ---------------------------------------------------------------

export const ACCENT_IDS = ['violet', 'orange', 'blue', 'cyan', 'emerald', 'red', 'fuchsia', 'white'] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

/// Written out, so that a start computes nothing; the test holds each to the rule. The violet was
/// chosen by eye and is not the rule's. `orange` is the terracotta #f97316 (2026-12-02; it was
/// #f0903c): the id stays, so a stored choice of the old orange is the new one.
export const ACCENTS: Record<AccentId, Accent> = {
  violet: { fill: '#6063f1', hover: '#5054de', line: '#818cf8', text: '#a5b4fc', on: '#ffffff' },
  orange: { fill: '#f97316', hover: '#ff9257', line: '#f97316', text: '#ff9a65', on: '#270900' },
  blue: { fill: '#1f6feb', hover: '#025cd6', line: '#3c86ff', text: '#8db8ff', on: '#ffffff' },
  cyan: { fill: '#00bdf0', hover: '#4bd0ff', line: '#00bdf0', text: '#27c9fc', on: '#001721' },
  emerald: { fill: '#0fbf66', hover: '#38d378', line: '#0fbf66', text: '#60d388', on: '#001a08' },
  red: { fill: '#e0263c', hover: '#c9002c', line: '#fa4451', text: '#ff9592', on: '#ffffff' },
  fuchsia: { fill: '#ff4d9d', hover: '#ff7caf', line: '#ff4d9d', text: '#ff8eb8', on: '#270514' },
  white: WHITE,
};
export const DEFAULT_ACCENT: AccentId = 'violet';

// ---- The states ------------------------------------------------------------

export const STATES: States = { error: '#ff9a9a', warn: '#f1de7c', ok: '#7fd8a4' };
/// What a state is drawn in when the accent is too near its own colour.
export const SPARE_STATES: States = { error: '#ff8fd0', warn: '#ff9f4a', ok: '#8cc8ff' };
const NEAR_LINE = 0.095;
const NEAR_TEXT = 0.045;

/// How far a state's colour is from the accent's line and text, 1 being just far enough.
const clear = (a: Accent, color: string) => Math.min(distance(a.line, color) / NEAR_LINE, distance(a.text, color) / NEAR_TEXT);

/**
 * The states beside an accent: their own colours, and for one too near the accent its spare. The
 * glyph and the word beside a state stay in any case; this keeps the colour from saying "chosen".
 */
export function statesFor(a: Accent): States {
  const pick = (k: keyof States) => {
    const own = clear(a, STATES[k]);
    return own < 1 && clear(a, SPARE_STATES[k]) > own ? SPARE_STATES[k] : STATES[k];
  };
  return { error: pick('error'), warn: pick('warn'), ok: pick('ok') };
}

/** Near enough to be told apart from the accent by a component's reader: for the tests. */
export function isClear(a: Accent, color: string, slack = 1): boolean {
  return clear(a, color) >= slack;
}

// ---- The primary button's three states ------------------------------------

/// Under the pointer everything lightens (the owner's choice of «Детали 2», 15): a white veil of 10 %
/// over what a control rests on, 16 % while it is pressed. The page's other controls take the veils
/// as tokens (`--veil-hover`, `--veil-press` in app.css); the primary button's fill is counted here.
export const VEIL_HOVER = 0.1;
export const VEIL_PRESS = 0.16;

/** A colour with white laid over it at `alpha`, as the screen composes it (sRGB). */
export function veiled(color: string, alpha: number): string {
  return hex(rgb(color).map((v) => v * (1 - alpha) + alpha));
}

/**
 * What the primary button rests, hovers and is pressed at. White on the fill: the rest is a step
 * darker than the fill, so that its press, the lightest of the three, still keeps 4.5:1 with white
 * (the violet rests at #4d4ad7-ish instead of #6063f1). A dark text on the fill: the fill itself, which
 * only gains on lightening. White, the accent without a colour: #e4e4ea, a step under white.
 */
export function primaryStates(a: Accent): { rest: string; hover: string; press: string } {
  let rest = a.fill;
  if (a.on === '#ffffff') {
    let [L] = oklch(a.fill);
    const [, C, H] = oklch(a.fill);
    while (contrast(veiled(rest, VEIL_PRESS), '#ffffff') < 4.5 && L > 0.3) {
      L -= 0.005;
      rest = fromOklch(L, C, H);
    }
  } else if (a.fill === '#ffffff') rest = '#e4e4ea';
  return { rest, hover: veiled(rest, VEIL_HOVER), press: veiled(rest, VEIL_PRESS) };
}

// ---- The tokens ------------------------------------------------------------

const triple = (color: string) => rgb(color).map((v) => Math.round(v * 255)).join(', ');

/** The custom properties of an accent, as `app.css` names them. */
export function tokens(a: Accent): Record<string, string> {
  const s = statesFor(a);
  return {
    '--accent': a.fill,
    '--accent-rest': primaryStates(a).rest,
    '--accent-hover': primaryStates(a).hover,
    '--accent-press': primaryStates(a).press,
    '--accent-hi': a.line,
    '--accent-text': a.text,
    '--accent-bar': barGlyph(a),
    '--on-accent': a.on,
    '--accent-rgb': triple(a.fill),
    '--accent-hi-rgb': triple(a.line),
    '--ok': s.ok,
    '--warn': s.warn,
    '--error': s.error,
    '--error-rgb': triple(s.error),
  };
}

// ---- The choice ------------------------------------------------------------

export type AccentChoice = AccentId | 'system' | 'own';

export interface AccentPick {
  choice: AccentChoice;
  /// The viewer's own colour, kept while another is chosen.
  hue: number;
  level: number;
}

export const ACCENT_KEY = 'frameplayer.accent';
/// Where the own colour begins: a hue the set has nothing near.
export const DEFAULT_PICK: AccentPick = { choice: DEFAULT_ACCENT, hue: 150, level: 1 };

const isChoice = (v: unknown): v is AccentChoice => v === 'system' || v === 'own' || ACCENT_IDS.includes(v as AccentId);
const within = (v: unknown, most: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(most, Math.max(0, v)) : fallback;

/** What is stored, whatever state it is in. */
export function parsePick(text: string | null): AccentPick {
  try {
    const o = JSON.parse(text ?? '') as Record<string, unknown>;
    return {
      choice: isChoice(o.choice) ? o.choice : DEFAULT_PICK.choice,
      hue: within(o.hue, 359, DEFAULT_PICK.hue),
      level: within(o.level, 1, DEFAULT_PICK.level),
    };
  } catch {
    return DEFAULT_PICK;
  }
}

/** A colour as the host says it. Anything else is no colour. */
export const systemColor = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null);

/** The accent of a pick. A system that says no colour is the default's. */
export function accentFor(pick: AccentPick, system: string | null): Accent {
  if (pick.choice === 'own') return accentOfHue(pick.hue, pick.level);
  if (pick.choice === 'system') return system ? accentOfSystem(system) : ACCENTS[DEFAULT_ACCENT];
  return ACCENTS[pick.choice];
}
