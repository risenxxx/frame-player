// The start's cover (Windows), for a start that opens onboarding.
import { mpv, optional } from '$host/native';
import { IS_WINDOWS } from '$host/platform';
import { startCover } from '$host/window';

/// A start with a file given to the process (Windows): the page's base is black until the file is open.
///
/// Until a file is open the page is opaque in the app's dark base (`.player.no-video`), so that neither the
/// desktop nor an empty video layer shows. The page learns of a file given on the command line after its first
/// frame, so that frame was the dark base and the next the video layer's black: a step of colour in a window that
/// has just appeared (measured: two desktop frames of the base, KNOWN-ISSUES 51). The host knows before the page
/// runs (`startedWithFile`), so the root carries `data-start-file` from before the first frame and the base is
/// black under it (Overrides.svelte), until the picture is the window's or three seconds have passed (a file
/// that did not open leaves the start screen, whose base is the dark one). A host without the call, macOS, sets
/// nothing.
export function installStartBase(): void {
  let withFile = false;
  try {
    withFile = IS_WINDOWS && optional.startedWithFile?.() === true;
  } catch {
    withFile = false;
  }
  if (!withFile) return;
  const root = document.documentElement;
  root.setAttribute('data-start-file', '');
  const t0 = performance.now();
  const tick = () => {
    if (document.querySelector('.player:not(.no-video)') || performance.now() - t0 > 3000) root.removeAttribute('data-start-file');
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function installStartCover(): void {
  // The start's cover (Windows), for a start that opens onboarding. Its first second showed the page's parts one
  // after another: the bar as it is before the glass has its picture and the title strip, then the panel as
  // onboarding took the page over with the bars changing under it, and the sun a second later, when mpv's first
  // frame had been rendered (every desktop frame of a start, KNOWN-ISSUES 48). A black box over the whole page
  // from before its first frame, which is what the demo's own sky will be, gone in one step once the page has
  // its onboarding and the host has presented the demo's picture (two presents after mpv's playback-restart,
  // then two more frames of the page), or 1.5 s after the page's first frame whatever happened. The pointer
  // goes through it.
  //
  // The glass bar's first draw is drawn over everything, the box too, until the glass has its picture (a pale
  // plate for up to 200 ms, measured), and it is that first draw that builds the glass's pipeline: 1.4 s of this
  // thread, which onboarding has always spent before its window showed. So the bar stays out of sight under the
  // box, and a 4 px element with the bar's own effect (Overrides.svelte `.start-glass`) is what the first frame
  // draws in its place: the pipeline is built where it was, and the bar's first frame after the box finds it.
  //
  // Only a start that is going to open onboarding: no file given to the process, and onboarding not finished or
  // always on (onboarding.svelte.ts decides; this reads the same things before the page has run). A film opened
  // from the system and the start screen have no cover; a film has the same element once its picture has settled
  // in the window, with the bars held for it (chrome.svelte.ts `warmupEffect`).
  // FPUI_GLASS_START_COVER=0: none.
  const presents = (): number => {
    try {
      return optional.picturePresents?.() ?? -1;
    } catch {
      return -1;
    }
  };
  const willOnboard = (): boolean => {
    try {
      if (optional.startedWithFile?.() !== false) return false;
      return mpv.glassEnv('FPUI_ONBOARDING') === 'always' || __FP_ONBOARDING__ === 'always' || localStorage.getItem('frameplayer.onboardingDone') !== '1';
    } catch {
      return false;
    }
  };
  if (IS_WINDOWS && presents() >= 0 && mpv.glassEnv('FPUI_GLASS_START_COVER') !== '0' && willOnboard()) {
    const root = document.documentElement;
    const box = document.createElement('div');
    box.setAttribute('style', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:#000;pointer-events:none');
    const glass = document.createElement('div');
    glass.className = 'start-glass';
    glass.setAttribute('style', 'position:fixed;left:0;bottom:0;width:4px;height:4px;pointer-events:none');
    const rule = document.createElement('style');
    rule.textContent = 'html[data-start-cover] .osc { visibility: hidden !important; }';
    document.head?.appendChild(rule);
    (document.body ?? root).append(box, glass);
    root.setAttribute('data-start-cover', '');
    startCover.gone = new Promise<void>((done) => {
      let frames = 0, first = 0, settled = 0;
      const off = (why: string) => {
        root.removeAttribute('data-start-cover');
        box.remove();
        glass.remove();
        rule.remove();
        if (mpv.glassEnv('FPUI_GLASS_START_LOG') === '1') console.log(`[start] ${mpv.glassMs().toFixed(1)} page: cover off (${why}, frame ${frames})`);
        done();
      };
      const tick = () => {
        frames += 1;
        if (frames === 1) first = performance.now();
        const onboarding = root.hasAttribute('data-onboarding');
        if (!onboarding && frames >= 2) return off('no onboarding');
        if (onboarding) {
          if (presents() >= 2) settled += 1;
          if (settled >= 3) return off('picture presented');
          if (performance.now() - first > 1500) return off('1.5 s');
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
}
