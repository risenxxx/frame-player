/**
 * Whose digits stand in the interface's text: Onest's own, or those of Inter, Golos Text or Rubik
 * (the owner, «Детали 2» 17: to compare them in real use; no tabular digits, no Onest alternates).
 * Pure: the choice, as stored and as the stylesheet reads it (`data-digits` on the root, app.css).
 */

export const DIGIT_FACES = ['onest', 'inter', 'golos', 'rubik'] as const;
export type DigitFace = (typeof DIGIT_FACES)[number];

export const DIGITS_KEY = 'frameplayer.digits';
export const DEFAULT_DIGITS: DigitFace = 'onest';

/** The face's name, as the setting shows it (a name, the same in every language). */
export const DIGIT_FACE_NAME: Record<DigitFace, string> = {
  onest: 'Onest',
  inter: 'Inter',
  golos: 'Golos Text',
  rubik: 'Rubik',
};

/** The family app.css declares for a face's digits; none for Onest, whose digits are its own. */
export function digitFamily(face: DigitFace): string | null {
  return face === 'onest' ? null : `FP Digits ${face === 'golos' ? 'Golos' : face === 'inter' ? 'Inter' : 'Rubik'}`;
}

export function parseDigitFace(raw: string | null): DigitFace {
  return (DIGIT_FACES as readonly string[]).includes(raw ?? '') ? (raw as DigitFace) : DEFAULT_DIGITS;
}
