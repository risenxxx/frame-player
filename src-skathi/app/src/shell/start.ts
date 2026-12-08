// What is done before the page runs, in the order it has always been done: the host's events
// connected, the look's first attributes, the developer drivers (`src/dev`, each behind its own
// `FPUI_*` switch), the window's wiring. Imported first by `main.ts`, for its side effects.
import { connectHostEvents, connectOverlayEvents, overlayBand, overlayFull, titleBarAtTop } from '$host/connect';
import { beginTransition, fsAnimMs, fsQueued, setFullscreenSpace, transitionSettled } from '$host/fullscreen';
import { alsoObserve } from '$host/mpv';
import { appWindow, mpv } from '$host/native';
import { IS_WINDOWS } from '$host/platform';
import { connectWindowEvents, connectWindowInput } from '$host/window';
import { installBenchPhases, installCycle, installPausedSeq, installPoke, installReveal } from '../dev/bar';
import { installFsAt, installFsLoop, installFsRoundtrip } from '../dev/fullscreen';
import { installGlassDrive } from '../dev/glass-drive';
import { installGlassPlay } from '../dev/glass-play';
import { installMenuDrive } from '../dev/menu-drive';
import { installCounters, installSeekHold, installStep } from '../dev/mpv';
import { installRzProbe } from '../dev/rz-probe';
import { installSeekbarDriversMac } from '../dev/seekbar-macos';
import { installSeekbarDriversWindows } from '../dev/seekbar-windows';
import { installScrim } from '../dev/scrim';
import { installSeq } from '../dev/seq';
import { installSettingsDrive } from '../dev/settings-drive';
import { installGlassWarmupSwitch, installStartLog } from '../dev/start-log';
import { installThumbLog } from '../dev/thumb-log';
import { OSD_PROPERTIES } from './glass-content';
import { installHdrText } from './hdr-text.svelte';
import { applyLook, glassMode } from './look';
import { installStartBase, installStartCover } from './start-cover';
import { placeAtStoredFrame } from './stored-frame';
// A leaf (no imports): the chrome reads it, so importing the chrome itself here would be a cycle.
import { windowTransition } from '$lib/window-transition';
import { startWindowSize } from '$lib/window-size';

// mpv's events, Now Playing's commands, the green button, the title bar at the top edge, a live resize.
connectHostEvents();
// macOS, fullscreen without a Space: the host shows the title bar while the pointer is at the top edge
// (fullscreen.m, "The title bar"), also above the window, in the strip beside a camera housing, where the page
// sees no pointer. The interface stays up for as long as the bar does: the window buttons are the page's to
// show (`windowButtons`), and the bar without the page's own top bar under it would be three buttons on the picture.
let topbarPoke: ReturnType<typeof setInterval> | undefined;
titleBarAtTop.on((on) => {
  clearInterval(topbarPoke);
  topbarPoke = undefined;
  if (!on) return;
  const poke = () => void import('$lib/chrome.svelte').then((c) => c.pokeUi());
  poke();
  // Shorter than the shortest rest that hides the interface (chrome.svelte.ts `STOP_MS`).
  topbarPoke = setInterval(poke, 150);
});
// On a layer route the picture is a native layer under the page, so the window has to be
// see-through wherever the page paints nothing.
try {
  if (mpv.layerRoute()) (appWindow as unknown as { backdrop: string }).backdrop = 'transparent';
} catch {
  /* a host without the call */
}
// Windows: the remembered frame, asked for before the first paint (stored-frame.ts).
placeAtStoredFrame();
// The window's size for the stylesheets, before the first paint and outside the block below (lib/window-size.ts).
startWindowSize();
// What stands over an HDR picture brighter than SDR white, and the window's HDR request (hdr-text.svelte.ts).
installHdrText();
// One block: a host without one of the calls a step makes ends the steps there, as it always has.
try {
  const g = glassMode();
  // FPUI_GLASS_LOG=1 / FPUI_OSC_LOG=1: the control bar's hide and show, frame by frame (dev/osc-log.svelte.ts).
  if (typeof mpv.oscLog === 'function' && mpv.oscLog()) void import('../dev/osc-log.svelte').then((m) => m.installOscLog(mpv));
  installGlassDrive();
  applyLook(g);
  installFsRoundtrip();
  installThumbLog();
  installStartBase();
  installStartCover();
  installStartLog();
  installGlassWarmupSwitch();
  installSeq();
  installScrim();
  installSettingsDrive();
  installMenuDrive();
  installCounters();
  installStep();
  installSeekHold();
  installGlassPlay();
  installReveal();
  installBenchPhases();
  installFsAt();
  installFsLoop();
  installRzProbe();
  installPoke();
  installPausedSeq();
  installSeekbarDriversWindows();
  installSeekbarDriversMac();
  installCycle();
} catch {
  /* a host without the call */
}
// macOS: the traffic lights where version 1 has them. Its window grows the title bar to 66 pt with
// an empty toolbar and lets AppKit place them; Skathi centres them in our 48 pt bar at (12, 17),
// 7 pt left of version 1's and 2 pt lower. (19, 19) puts the three discs on version 1's pixels
// (measured, window captures of both, ui-port REPORT section 33). Skathi's setter takes the close
// button's origin in its title-bar container, keeps it across hide/show and fullscreen, and moves
// the tracking areas with the buttons.
if (!IS_WINDOWS) {
  try {
    (appWindow as unknown as { setTrafficLightPosition(p: { x: number; y: number }): void }).setTrafficLightPosition({ x: 19, y: 19 });
  } catch {
    /* a host without the call */
  }
}
// Windows: the overlay element (subtitles and mpv's OSD, Root.svelte) is the bottom third of the
// video until the host sees text above that; the host then follows whatever size the element has.
if (IS_WINDOWS) document.documentElement.toggleAttribute('data-sk-overlay-band', true);
// Windows: rules for its text rasterizer only (Overrides.svelte, `font-dilation`).
if (IS_WINDOWS) document.documentElement.toggleAttribute('data-sk-windows', true);
connectOverlayEvents();
overlayFull.on((full) => document.documentElement.toggleAttribute('data-sk-overlay-full', full));
// macOS, FPUI_OVL_BAND=auto (off by default): the overlay element becomes a bottom band of the
// fraction of the window's height the host asks for, following what mpv drew.
overlayBand.on((f) => {
  const o = document.querySelector('sk-surface[name=overlay]') as HTMLElement | null;
  if (!o) return;
  if (f >= 1) {
    o.style.removeProperty('top');
    o.style.removeProperty('bottom');
    o.style.removeProperty('height');
    return;
  }
  o.style.setProperty('top', 'auto');
  o.style.setProperty('bottom', '0px');
  o.style.setProperty('height', `${(f * 100).toFixed(1)}%`);
});

// The glass bar's rectangle needs the picture's margins (glass-content.ts): observed with the page's own list.
alsoObserve(OSD_PROPERTIES);

// The page's veil comes down before fullscreen is asked for (chrome.svelte.ts `presentVeil`), so
// under the host's animation it is away for good, not per transition (Root.svelte).
if (fsAnimMs > 0) document.documentElement.toggleAttribute('data-fs-anim-on', true);
// Both ways and on both systems, the bars go before the transition and stay away after it until the
// viewer moves the pointer or presses a key that raises them (chrome.svelte.ts `hushForTransition`).
// Pointer reports during the transition plus 300 ms are not activity: the window changing under a
// resting pointer sends one.
windowTransition.hushChrome = true;
windowTransition.graceMs = (fsAnimMs > 0 ? fsAnimMs : 300) + 300;
if (fsAnimMs > 0) windowTransition.begin = beginTransition;
windowTransition.settled = transitionSettled;
windowTransition.queued = fsQueued;
if (setFullscreenSpace) windowTransition.fsSpace = setFullscreenSpace;

connectWindowEvents();
connectWindowInput();
