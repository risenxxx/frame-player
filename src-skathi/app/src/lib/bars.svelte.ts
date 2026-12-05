/**
 * Where the two bars are: the one source for everything placed against them.
 *
 * The control bar is not a fixed band at the bottom of the window. Its height
 * differs between the full window and the mini player, a theme may draw it as
 * a panel standing in from the window's edges, and the layout inside it may
 * change — so nothing that floats near it may carry a number somebody added
 * up from its paddings. The skip button was hung `108px` above the window's
 * bottom, which cleared a bar 96 high that reached the edge and sat 14px into
 * one 106 high that stood 16px in; the subtitles' lift took the bar's height
 * for the distance to its top edge and left the last line under the same 16.
 *
 * What is measured is the bar **as laid out and shown**, whether or not it is
 * on screen: `offsetTop` and `offsetHeight`, which a transform does not move
 * (the bar slides 10px down as it hides). So a thing placed from here does not
 * hop when the bar comes and goes; whether it should give way at all while the
 * bar is away is its own decision, from `chrome.idle` (the subtitles do, the
 * skip button stays).
 *
 * Two readers, one measurement:
 * - script (`bars.reach`, `bars.windowPx`; the title bar's height is
 *   `chrome.topBarPx`, bound by the bar itself);
 * - CSS, as custom properties on the root: `--bar-reach`, from the window's
 *   bottom edge to the control bar's top edge; `--bar-inset-x`, from the
 *   window's side to the bar's; `--top-reach`, the title bar's height;
 *   `--side-reach`, what the room's panel takes at the right, and `--side-low`,
 *   what it takes there just over the bar. Each is
 *   absent while its bar is not rendered, so every `var()` carries the
 *   fallback its rule had as a constant.
 */

import { chrome } from './chrome.svelte';

class Bars {
  /// The control bar. Bound by the bar; null whenever it is not rendered at
  /// all, which is the start screen.
  oscEl = $state<HTMLElement | null>(null);

  /// From the window's bottom edge to the control bar's top edge, in CSS
  /// pixels: the bar's height plus whatever it stands off the edge by. 0
  /// while there is no bar.
  reach = $state(0);

  /// From the window's side edge to the bar's, the larger of the two sides.
  insetX = $state(0);

  /// The window's height. State, so what is placed as a share of the window
  /// (`sub-pos` is one) recomputes when either number moves.
  windowPx = $state(0);
  /// And its width, for what a narrow one leaves out.
  windowW = $state(0);

  /// What the room's panel takes from the window's right side, its margins
  /// included; 0 while it is not beside the picture. Written by the panel.
  side = $state(0);
  /// The same just over the control bar, where the skip button stands.
  sideLow = $state(0);
}

export const bars = new Bars();

function setVar(name: string, px: number | null) {
  const style = document.documentElement.style;
  if (px === null) style.removeProperty(name);
  else style.setProperty(name, `${px}px`);
}

function measureEffect() {
  $effect(() => {
    const el = bars.oscEl;
    // Re-run (and so measure) when a live resize ends.
    const resizing = chrome.resizing;
    const size = () => {
      bars.windowPx = window.innerHeight;
      bars.windowW = window.innerWidth;
    };
    const measure = () => {
      size();
      if (!el) {
        bars.reach = 0;
        bars.insetX = 0;
        return;
      }
      // `offsetTop`, not the bounding rect: the bar is translated 10px down
      // while it is hidden, and the laid-out box is where it stands once
      // shown. Its offset parent is the page's root, which is the window.
      //
      // Not while the window is being resized by hand: the bar steps aside
      // then (`chrome.resizing`), and the two numbers do not belong to the same
      // moment — the observers saw the old height with the new layout and the
      // reverse, so the difference swung between 117 and 121 at every step of
      // a drag (Windows, 1.5x, measured). Each swing was a new `--bar-reach`
      // on the root, which restyles the whole page, several times per step: the
      // drag went by jerks. It is measured once the resize ends. Otherwise, a
      // pixel of difference is not news: both numbers are rounded to a whole
      // pixel on their own.
      if (resizing) return;
      const reach = Math.max(0, window.innerHeight - el.offsetTop);
      const insetX = Math.max(0, el.offsetLeft, window.innerWidth - el.offsetLeft - el.offsetWidth);
      if (Math.abs(reach - bars.reach) > 1) bars.reach = reach;
      if (Math.abs(insetX - bars.insetX) > 1) bars.insetX = insetX;
    };
    measure();
    window.addEventListener('resize', size);
    // The bar's box changes with the mode rather than with the window — the
    // mini player gives it less padding — so it is observed rather than
    // assumed; the root's box, so a change of the window is read once it has
    // been laid out.
    const resized = new ResizeObserver(measure);
    if (el) resized.observe(el);
    resized.observe(document.documentElement);
    // A theme or a layout is an attribute on the root, and may move the bar
    // without resizing it (a different distance from the bottom edge alone):
    // read at the next frame, after the layout for it. Not the root's `style`,
    // which is where the numbers measured here (and the accent's colours) are
    // written: measuring again on its own write is a loop.
    let frame = 0;
    const restyled = new MutationObserver((list) => {
      if (!list.some((m) => m.attributeName !== 'style')) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    restyled.observe(document.documentElement, { attributes: true });
    return () => {
      window.removeEventListener('resize', size);
      cancelAnimationFrame(frame);
      resized.disconnect();
      restyled.disconnect();
    };
  });
}

function publishEffect() {
  $effect(() => {
    const shown = bars.oscEl !== null && bars.reach > 0;
    setVar('--bar-reach', shown ? bars.reach : null);
    setVar('--bar-inset-x', shown ? bars.insetX : null);
  });
  $effect(() => {
    setVar('--top-reach', chrome.topBarPx > 0 ? chrome.topBarPx : null);
  });
  $effect(() => {
    setVar('--side-reach', bars.side > 0 ? bars.side : null);
    setVar('--side-low', bars.sideLow > 0 ? bars.sideLow : null);
  });
}

/**
 * Start the standing effects. **Must be called from a component's
 * initialization** — see the note on `initChrome` for what a `$effect` at a
 * module's top level costs.
 */
export function initBars() {
  measureEffect();
  publishEffect();
}
