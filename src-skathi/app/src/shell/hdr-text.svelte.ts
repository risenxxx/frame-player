// What stands over an HDR picture is brighter than SDR white (ROADMAP-v2 V2-12, item 6).
//
// Over an HDR film the picture's highlights are several times the interface's white (2.6 times on a
// MacBook's own display, 4.3 on the Windows test monitor), and white text over them reads grey even on
// the dense shades (lib/hdr-picture.svelte.ts). While an HDR file is open this:
//
// - asks Skathi for an HDR target (`appWindow.hdrOutput`): a page colour alone does not put the window
//   in HDR, and on an SDR display the request changes nothing;
// - sets `html[data-hdr-text]` and the tones the rules in Overrides.svelte use, under
//   `@media (dynamic-range: high)`: today's three tones (white, #e8e8ec, #d6d6de) and the title bar's
//   mark, each `HDR_TEXT_LEVEL` times as bright, written as `color(srgb-linear …)`, the one form Skathi
//   keeps above white without a step (`hsl()` has one at l = 1, argon-chat/skathi#285). Skathi bounds
//   it by the display's current headroom; in an 8-bit window it is white.
//
// Windows: DWM composes a half-float window over the picture in linear light, where a black layer at
// alpha a lets 1 - a through; the 8-bit window every shade was chosen in lets through less. While the host
// reports the window in half float (`windowHdr`), the root gets `data-hdr-window` and each shade takes the
// alpha that lets through what it does in 8 bits (hdr-tones.ts `halfFloatAlpha`; the values are written
// in the components and Overrides.svelte). macOS composes both formats alike and its host has no such call.
import { appWindow, hostCall, optional } from '$host/native';
import { hdrPicture } from '$lib/hdr-picture.svelte';
import { brighter, HDR_TEXT_LEVEL, TONES } from './hdr-tones';

/** How often the window's format is read while it may be half float: the host's report has no event. */
const WINDOW_POLL_MS = 100;

/** Sets the tones once, then follows the file: the HDR request, `data-hdr-text`, and on Windows
 *  `data-hdr-window`. Once, from start.ts. */
export function installHdrText(): void {
  const root = document.documentElement;
  for (const [name, hex] of TONES) root.style.setProperty(name, brighter(hex, HDR_TEXT_LEVEL));
  const windowHdr = optional.windowHdr;
  $effect.root(() => {
    $effect(() => {
      const on = hdrPicture.on;
      root.toggleAttribute('data-hdr-text', on);
      hostCall(() => {
        appWindow.hdrOutput = on;
      }, undefined);
    });
    if (!windowHdr) return;
    // Read while an HDR file is open and until the window is back in 8 bits, which Skathi does two
    // seconds after the request is withdrawn.
    let timer: ReturnType<typeof setInterval> | undefined;
    const read = () => {
      const half = hostCall(() => windowHdr(), false);
      root.toggleAttribute('data-hdr-window', half);
      return half;
    };
    $effect(() => {
      if (!hdrPicture.on) return;
      clearInterval(timer);
      read();
      timer = setInterval(read, WINDOW_POLL_MS);
      return () => {
        clearInterval(timer);
        timer = setInterval(() => {
          if (!read()) clearInterval(timer);
        }, WINDOW_POLL_MS);
      };
    });
  });
}
