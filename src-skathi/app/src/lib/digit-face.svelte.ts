/**
 * The digits' face in force, and the one way to change it: stored, written on the root
 * (`data-digits`, which app.css reads), and its file loaded at once, as Onest's is (`shell/fonts.ts`:
 * Skathi loads a face split by `unicode-range` only when it decides the text needs it). Applied before
 * the first paint from `shell/look.ts`, and live from the settings.
 */
import { DIGITS_KEY, digitFamily, parseDigitFace, type DigitFace } from './digit-face';

class DigitState {
  face = $state<DigitFace>('onest');
}
export const digits = new DigitState();

function read(): DigitFace {
  try {
    return parseDigitFace(localStorage.getItem(DIGITS_KEY));
  } catch {
    return parseDigitFace(null);
  }
}

function apply(face: DigitFace) {
  const root = document.documentElement;
  if (face === 'onest') root.removeAttribute('data-digits');
  else root.setAttribute('data-digits', face);
  loadDigits();
}

/// The chosen face's file, loaded now. At the first paint the page's stylesheets are not in yet and
/// nothing is declared to load: `main.ts` asks again once they are, as it does for Onest (measured: left
/// to Skathi, the face stayed `unloaded` and Onest's digits were drawn).
export function loadDigits() {
  const family = digitFamily(digits.face);
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!family || !fonts) return;
  fonts.forEach((f) => {
    if (f.status === 'unloaded' && f.family.replace(/["']/g, '') === family) f.load().catch(() => {});
  });
}

/** The stored choice, on the root before the first paint. */
export function startDigits() {
  digits.face = read();
  apply(digits.face);
}

export function setDigits(face: DigitFace) {
  digits.face = face;
  try {
    if (face === 'onest') localStorage.removeItem(DIGITS_KEY);
    else localStorage.setItem(DIGITS_KEY, face);
  } catch {
    // not kept past this run
  }
  apply(face);
}
