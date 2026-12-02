// A developer driver: the page's side of the start-up trace.
import { mpv } from '$host/native';

export function installStartLog(): void {
  // FPUI_GLASS_START_LOG=1: the page's side of the start-up trace (the host's: `[start]` lines, rz.rs), on the
  // host's clock: this module run, the page's first frames, and the first frame in which each of the things a
  // start brings is in the document (the top bar, the control bar, the start screen, onboarding's panel).
  if (mpv.glassEnv('FPUI_GLASS_START_LOG') === '1') {
    const note = (what: string) => console.log(`[start] ${mpv.glassMs().toFixed(1)} page: ${what}`);
    note(`stub (performance.now ${performance.now().toFixed(0)})`);
    const want: [string, string][] = [['top bar', '.topbar'], ['control bar', '.osc'], ['start screen', '.home-page'], ['onboarding panel', '.onb-panel'], ['onboarding root flag', 'html[data-onboarding]'], ['player root', '.player']];
    let frames = 0;
    const tick = () => {
      frames += 1;
      if (frames <= 3) note(`frame ${frames}`);
      for (let i = want.length - 1; i >= 0; i--) if (document.querySelector(want[i][1])) { note(`${want[i][0]} in the document (frame ${frames})`); want.splice(i, 1); }
      if (want.length && frames < 2000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}
