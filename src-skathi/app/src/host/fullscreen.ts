// Fullscreen, between the page's one request and the host that carries it out.
//
// Through black in both directions when `fsAnimMs` is 0 (Skathi's `fade`; on Windows that is a
// plain switch and the page's own veil is the black).
//
// Windows `sklayer`, the default since Windows beta.7 (`FPUI_FS_ANIM=0` turns it off): no black.
// `html[data-fs-anim]` hides the page's veil and the interface for the transition (Root.svelte); the
// host animates the video's visual between its old box and the new one while the swap chain keeps its
// size, the picture keeping its shape, and resizes the chain once at the end (windows/mpv.rs `FsAnim`).
// On the way out the window stays fullscreen while the picture shrinks back, and is restored when the
// animation is over.
import { appWindow, hostCall, mpv, optional } from './native';
import { IS_WINDOWS } from './platform';

/** The length of the host's own fullscreen animation in ms; 0 when it has none. */
export const fsAnimMs: number = hostCall(() => (mpv as unknown as { fsAnimMs?: () => number }).fsAnimMs?.() ?? 0, 0);

let beginTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The interface off at once (`data-fs-anim`, Root.svelte) rather than over the bars' 250 ms fade;
 * `setFullscreen` puts it back once the bars are already idle-hidden under it. A transition that
 * never reaches `setFullscreen` gives it back after 2 s. Only under the host's animation.
 */
export function beginTransition(): void {
  const root = document.documentElement;
  root.toggleAttribute('data-fs-anim', true);
  clearTimeout(beginTimer);
  beginTimer = setTimeout(() => root.toggleAttribute('data-fs-anim', false), 2000);
}

/**
 * The fullscreen change is over: the host has nothing running or waiting (`fsBusy`; on Windows its queue and
 * its animation), the request the page last made has reached it, and the interface's mask (`data-fs-anim`) is
 * off, so that bars raised now fade in as they always do instead of appearing with the mask's removal. Looked
 * at once a frame; never sooner than the mask's own 150 ms after the request. Given up on after 3 s as a net
 * (the bars then come anyway): no way in or out is meant to reach it.
 */
export function transitionSettled(): Promise<void> {
  return new Promise<void>((resolve) => {
    const t0 = performance.now();
    const look = () => {
      const at = performance.now() - t0;
      const terms = {
        mask: document.documentElement.hasAttribute('data-fs-anim'),
        pending: macTarget() !== null,
        // Not "the host has a target": at rest in fullscreen without a Space the macOS host's target is
        // `true` for as long as fullscreen lasts (the window's own state never says it), and this wait ran
        // into its give-up on every way in there. Windows' queue has no target when idle.
        host: hostCall(() => (optional.fsBusy ? optional.fsBusy() : (optional.fsTarget?.() ?? null) !== null), false),
        anim: hostCall(() => optional.fsAnimBusy?.() ?? false, false),
        run: fsRun !== null,
      };
      const busy = Object.values(terms).some(Boolean);
      // The give-up is a net, not a path: under a test sequence it says which term held it.
      if (at > 3000 && hostCall(() => mpv.glassEnv('FPUI_GLASS_SEQ'), '')) console.log(`[glass] settled gave up t=${mpv.glassMs().toFixed(0)} ${JSON.stringify(terms)} target ${fsTarget()} window ${appWindow.isFullscreen()}`);
      if ((at >= 200 && !busy) || at > 3000) resolve();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

/** Two frames: the interface as `beginTransition` left it is on screen before the window or the picture moves. */
const presented = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

/**
 * The host's fullscreen queue, when it has one. The page asks for the state it wants, at once (chrome.svelte.ts,
 * `windowTransition.queued`); the host owns the transition, runs one at a time, goes on to the last request when
 * more came meanwhile (an even number of toggles cancels out), and reports through `isFullscreen` the state it is
 * heading to while anything runs or waits (`fsTarget`), the window's own state otherwise. A host without these
 * calls keeps the old behaviour: no queue, the page's veil and the real state.
 */
export const fsQueued: boolean = hostCall(() => optional.fsQueued?.() ?? false, false);

/**
 * macOS: a Space of its own or the screen where the window is (fullscreen.rs `set_space`); the setting is
 * offered only when the host lets it decide (no `FPUI_FULLSCREEN`), which is when this is a function.
 */
export const setFullscreenSpace: ((on: boolean) => void) | null = hostCall(() => optional.fsSpaceSetting?.() ?? false, false)
  ? (on) => hostCall(() => optional.fsSpace?.(on), undefined)
  : null;

export const fsTarget = (): boolean | null => hostCall(() => optional.fsTarget?.() ?? null, null);

// Windows: the host decides (windows/mpv.rs `FsQueue`), this carries each step out.
let fsRun: Promise<void> | null = null;
let doneTimer: ReturnType<typeof setTimeout> | undefined;
function fsDone() {
  clearTimeout(doneTimer);
  doneTimer = setTimeout(() => document.documentElement.toggleAttribute('data-fs-anim', false), 150);
}
async function fsStep(on: boolean) {
  const root = document.documentElement;
  clearTimeout(beginTimer);
  clearTimeout(doneTimer);
  root.toggleAttribute('data-fs-anim', true);
  // The same two frames as before, so that no frame of the moving picture carries the interface at its old
  // place (beta.8: 40 ms of the bars at the fullscreen layout on the way out, measured).
  await presented();
  if (!optional.fsWanted!(on)) return; // a toggle came back before anything moved
  if (on) {
    mpv.fsAnimEnter(fsAnimMs);
    appWindow.setFullscreen(true);
    await new Promise((r) => setTimeout(r, fsAnimMs));
  } else if (mpv.fsAnimExit(fsAnimMs)) {
    await new Promise((r) => setTimeout(r, fsAnimMs));
    appWindow.setFullscreen(false);
  } else {
    appWindow.setFullscreen(false);
  }
  // The interface's mask comes off as it did with one transition; the next step waits for the host as well.
  fsDone();
  const until = performance.now() + 1000;
  while (hostCall(() => optional.fsAnimBusy?.() ?? false, false) && performance.now() < until) {
    await new Promise((r) => requestAnimationFrame(r));
  }
}
async function fsSteps(first: 'enter' | 'exit'): Promise<void> {
  let step: string = first;
  try {
    while (step === 'enter' || step === 'exit') {
      await fsStep(step === 'enter');
      step = optional.fsNext!(appWindow.isFullscreen());
    }
  } catch (e) {
    // The host's queue must not be left running: put it back to idle on the window's real state.
    console.warn('fullscreen step failed:', e);
    const actual = appWindow.isFullscreen();
    hostCall(() => (optional.fsRequest?.(actual, actual), optional.fsNext?.(actual)), undefined);
  } finally {
    fsRun = null;
  }
  fsDone();
}
function setFullscreenQueued(on: boolean): Promise<void> | null {
  const step = optional.fsRequest!(on, appWindow.isFullscreen());
  if (step === 'queued') return fsRun;
  if (step === 'none') {
    fsDone();
    return null;
  }
  fsRun = fsSteps(step);
  return fsRun;
}

/**
 * macOS: the page's latest request until the host has it. The page asks in the same tick as the key or click,
 * but the request reaches the host two frames later (below); in between a resize makes the page re-read
 * `isFullscreen`, and the host's target alone would take the request back (REPORT s46).
 */
let macPending: boolean | null = null;
export function macTarget(): boolean | null {
  if (macPending === null) return null;
  if (fsTarget() === macPending || (fsTarget() === null && appWindow.isFullscreen() === macPending)) macPending = null;
  return macPending;
}
/** For the window log only: the request as it stands, without settling it. */
export const macPendingNow = (): boolean | null => macPending;

/** The fullscreen state asked for; the promise, when there is one, ends with the transition. */
export function setFullscreen(on: boolean): Promise<void> | null {
  if (fsAnimMs <= 0) {
    appWindow.setFullscreen(on, { transition: 'fade' });
    return null;
  }
  const root = document.documentElement;
  clearTimeout(beginTimer);
  root.toggleAttribute('data-fs-anim', true);
  const done = () => setTimeout(() => root.toggleAttribute('data-fs-anim', false), 150);
  // macOS: AppKit animates snapshots of the window, taken when the transition starts, so the hidden
  // interface has to be on screen first (two frames, as version 1's veil waits); otherwise the bars
  // ride along in the snapshot and cross-fade against the picture (measured, REPORT s33). Both ways;
  // the interface comes back `fsAnimMs` later, after AppKit's ~550 ms.
  if (!IS_WINDOWS) {
    macPending = on;
    // The state, not a toggle: the host queues a request that comes while a transition runs and applies
    // the latest one after it (fullscreen.m `fpui_fs_want`); Skathi's `setFullscreen` compares with the
    // window's style mask, already the target's mid-transition, and quick requests were lost (REPORT s46).
    // FPUI_GLASS_FS_LATE=<ms>: the request that much later, as when the page's frames are slow (a simulation).
    const late = Number(hostCall(() => mpv.glassEnv('FPUI_GLASS_FS_LATE'), '')) || 0;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const go = () => {
          mpv.fsWant(on);
          setTimeout(done, fsAnimMs);
        };
        if (late > 0) setTimeout(go, late);
        else go();
      }),
    );
    return null;
  }
  if (optional.fsRequest && optional.fsNext && optional.fsWanted) return setFullscreenQueued(on);
  // A Windows host without the queue: one transition at a time is not enforced, as before beta.10.
  return presented().then(() => {
    if (on) {
      mpv.fsAnimEnter(fsAnimMs);
      appWindow.setFullscreen(true);
      setTimeout(done, fsAnimMs);
      return;
    }
    if (!mpv.fsAnimExit(fsAnimMs)) {
      appWindow.setFullscreen(false);
      done();
      return;
    }
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        appWindow.setFullscreen(false);
        done();
        resolve();
      }, fsAnimMs),
    );
  });
}

/**
 * Whether the window is fullscreen, as the page should take it: while the host's queue runs or waits, the
 * state it is heading to (`fsTarget`); on macOS before that the page's own request on its way to the host.
 */
export function isFullscreen(): boolean {
  return (IS_WINDOWS ? null : macTarget()) ?? fsTarget() ?? appWindow.isFullscreen();
}

/** macOS: fullscreen owns the window's size, from the page's request to the end of the way out, either kind. */
export function fsOwnsSize(): boolean {
  return !IS_WINDOWS && (macPending === true || hostCall(() => optional.fsOwnsSize?.() ?? false, false));
}
