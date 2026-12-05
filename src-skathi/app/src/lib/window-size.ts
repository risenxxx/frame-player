/**
 * The window's size as two custom properties on the root, `--win-w` and
 * `--win-h` (CSS px): what the page's stylesheets use where they would have
 * written viewport units (KNOWN-ISSUES 75).
 *
 * Skathi parses every rule block with a viewport unit again at each change of
 * the viewport and restyles the whole page for it (argon-chat/skathi#230): at
 * every step of a live resize, about a seventh of the main thread on a Mac,
 * whose window waits for the page's frame. These two are written at every
 * resize event except during a live resize by hand, when they are written once,
 * at the release. What they size (a dialog's cap, a tooltip's, a menu's) is
 * the window's at the press until then; the bars and the floating surfaces are
 * away meanwhile (`chrome.unsteady`).
 *
 * The settings' window of its own writes the same two on its root for what is
 * drawn in it (SettingsHost.svelte). `viewport-units.test.ts` keeps the units
 * out of the page's sources.
 */

let held = false;

/** Writes the window's size now. */
export function writeWindowSize() {
  const style = document.documentElement.style;
  style.setProperty('--win-w', `${window.innerWidth}px`);
  style.setProperty('--win-h', `${window.innerHeight}px`);
}

/** The first write, and the one listener; called once, before the first paint (shell/start.ts). */
export function startWindowSize() {
  writeWindowSize();
  window.addEventListener('resize', () => {
    if (!held) writeWindowSize();
  });
}

/** A live resize by hand begins (true) or ends (false; the size is written then). */
export function holdWindowSize(on: boolean) {
  held = on;
  if (!on) writeWindowSize();
}
