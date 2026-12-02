// Skathi loads an `@font-face` when the text needs it and, of a family split by `unicode-range`, only
// the subset that covers Latin (measured at a88f6683 with the face of that time in four subsets: the
// Cyrillic one stayed `unloaded` while Russian text was on screen). The family is one file now
// (scripts/make-font.sh), and every declared face of it is still loaded once, after the page's
// stylesheets are in. Nothing is fetched from outside the payload.
//
// Only the player's own font: `app.css` also declares "Han Punctuation" from the system's Chinese
// face (`local()`), and an explicit load turned those faces to `error` here (measured), where they
// had been left `unloaded` for Skathi's own matching.
export function loadDeclaredFonts(doc: Document = document, family = 'Onest'): void {
  const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return;
  fonts.forEach((face) => {
    if (face.status === 'unloaded' && face.family.replace(/["']/g, '') === family) face.load().catch(() => {});
  });
}
