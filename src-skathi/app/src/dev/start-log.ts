// A developer driver: the page's side of the start-up trace.
import { mpv } from '$host/native';
import { chrome } from '$lib/chrome.svelte';
import { curtain } from '$lib/curtain.svelte';
import { player } from '$lib/player.svelte';

export function installStartLog(): void {
  // FPUI_GLASS_START_LOG=1: the page's side of the start-up trace (the host's: `[start]` lines, rz.rs), on the
  // host's clock: this module run, the page's first frames, and the first frame in which each of the things a
  // start brings is in the document (the top bar, the control bar, the start screen, onboarding's panel).
  if (mpv.glassEnv('FPUI_GLASS_START_LOG') === '1') {
    const note = (what: string) => console.log(`[start] ${mpv.glassMs().toFixed(1)} page: ${what}`);
    note(`stub (performance.now ${performance.now().toFixed(0)})`);
    const want: [string, string][] = [['top bar', '.topbar'], ['control bar', '.osc'], ['start screen', '.home-page'], ['onboarding panel', '.onb-panel'], ['onboarding root flag', 'html[data-onboarding]'], ['player root', '.player']];
    let frames = 0;
    // The control bar's visibility through the start, frame by frame, with what decides it: each change is a
    // line (`bar ...`), for the first 600 frames. The bar's opacity is the computed one (its fade included).
    // A frame that came 40 ms or more after the one before is a line of its own (`long frame`): the interface's
    // thread held, by a pipeline built in the frame or anything else.
    let last = '';
    let prev = 0;
    const tick = () => {
      frames += 1;
      const at = performance.now();
      if (prev && at - prev >= 40) note(`long frame ${(at - prev).toFixed(0)} ms (frame ${frames})`);
      prev = at;
      if (frames <= 3) note(`frame ${frames}`);
      for (let i = want.length - 1; i >= 0; i--) if (document.querySelector(want[i][1])) { note(`${want[i][0]} in the document (frame ${frames})`); want.splice(i, 1); }
      const osc = document.querySelector<HTMLElement>('.osc');
      const op = osc ? Number(getComputedStyle(osc).opacity).toFixed(2) : '-';
      const state = `bar ${osc ? osc.className.replace(/svelte-\w+/g, '').trim().replace(/\s+/g, '.') : 'absent'} op=${op} idle=${chrome.idle} unsteady=${chrome.unsteady} warming=${chrome.warming} bare=${curtain.bare} curtain=${curtain.on} hushed=${chrome.hushed} shown=${chrome.uiVisible} pic=${player.videoW > 0 && player.sourceTransfer !== null} panel=${!!document.querySelector('.onb-panel')}`;
      if (state !== last) { note(`${state} (frame ${frames})`); last = state; }
      if ((want.length || frames < 600) && frames < 2000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

export function installGlassWarmupSwitch(): void {
  // FPUI_GLASS_WARMUP=0: no warm-up of the glass before the bars' first show and no hold for it
  // (chrome.svelte.ts `warmupEffect`): the bar's first frame builds the effect, as before.
  if (mpv.glassEnv('FPUI_GLASS_WARMUP') === '0') chrome.glassCold = false;
}
