/**
 * The interface's type: its text face (Onest, Inter, Golos Text or Rubik) and whose digits stand in
 * that text, "auto" (the text face's own) or another of the four (the owner, task 13; the digits came
 * first, «Детали 2» 17: no tabular digits, no Onest alternates). Pure: the choice, as stored, and the
 * two families the stylesheet's stacks read (`--face-digits, --face`, app.css).
 *
 * The faces other than Onest are brought to Onest's x-height, line box and weight in their files
 * (scripts/make-faces.py), so nothing here sizes or weighs them.
 */

export const FACES = ['onest', 'inter', 'golos', 'rubik'] as const;
export type Face = (typeof FACES)[number];
export type DigitsChoice = 'auto' | Face;
export const DIGITS_CHOICES: readonly DigitsChoice[] = ['auto', ...FACES];

export const FACE_KEY = 'frameplayer.font';
export const DIGITS_KEY = 'frameplayer.digits';
export const DEFAULT_FACE: Face = 'onest';
export const DEFAULT_DIGITS: DigitsChoice = 'auto';

/** The face's name, as the setting shows it (a name, the same in every language). */
export const FACE_NAME: Record<Face, string> = {
  onest: 'Onest',
  inter: 'Inter',
  golos: 'Golos Text',
  rubik: 'Rubik',
};

const SHORT: Record<Face, string> = { onest: 'Onest', inter: 'Inter', golos: 'Golos', rubik: 'Rubik' };

/** The family app.css declares for a face's whole text. */
export function textFamily(face: Face): string {
  return face === 'onest' ? 'Onest' : `FP ${SHORT[face]}`;
}

/** The family app.css declares for a face's ten digits alone. */
export function digitsFamily(face: Face): string {
  return `FP Digits ${SHORT[face]}`;
}

/** Whose digits are drawn: the text face's under "auto". */
export function digitsFace(face: Face, digits: DigitsChoice): Face {
  return digits === 'auto' ? face : digits;
}

/**
 * The two custom properties the stacks begin with. Digits of the text's own face need no family of
 * their own: the text family stands in both places.
 */
export function faceVars(face: Face, digits: DigitsChoice): { '--face': string; '--face-digits': string } {
  const d = digitsFace(face, digits);
  const text = `'${textFamily(face)}'`;
  return { '--face': text, '--face-digits': d === face ? text : `'${digitsFamily(d)}'` };
}

/** The families whose files the choice needs, to be loaded at once (`shell/fonts.ts`). */
export function familiesFor(face: Face, digits: DigitsChoice): string[] {
  const d = digitsFace(face, digits);
  return d === face ? [textFamily(face)] : [textFamily(face), digitsFamily(d)];
}

export function parseFace(raw: string | null): Face {
  return (FACES as readonly string[]).includes(raw ?? '') ? (raw as Face) : DEFAULT_FACE;
}

/** What was stored; before the text face could be chosen, Onest's digits were stored as nothing. */
export function parseDigits(raw: string | null): DigitsChoice {
  return (DIGITS_CHOICES as readonly string[]).includes(raw ?? '') ? (raw as DigitsChoice) : DEFAULT_DIGITS;
}
