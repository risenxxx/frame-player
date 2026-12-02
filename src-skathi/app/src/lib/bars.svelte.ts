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
    const measure = () => {
      const windowPx = window.innerHeight;
      bars.windowPx = windowPx;
      bars.windowW = window.innerWidth;
      if (!el) {
        bars.reach = 0;
        bars.insetX = 0;
        return;
      }
      // `offsetTop`, not the bounding rect: the bar is translated 10px down
      // while it is hidden, and the laid-out box is where it stands once
      // shown. Its offset parent is the page's root, which is the window.
      bars.reach = Math.max(0, windowPx - el.offsetTop);
      bars.insetX = Math.max(0, el.offsetLeft, window.innerWidth - el.offsetLeft - el.offsetWidth);
    };
    measure();
    window.addEventListener('resize', measure);
    // The bar's box changes with the mode rather than with the window — the
    // mini player gives it less padding — so it is observed rather than
    // assumed.
    const resized = new ResizeObserver(measure);
    if (el) resized.observe(el);
    // A theme or a layout is an attribute on the root, and may move the bar
    // without resizing it (a different distance from the bottom edge alone).
    const restyled = new MutationObserver(measure);
    restyled.observe(document.documentElement, { attributes: true });
    return () => {
      window.removeEventListener('resize', measure);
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
