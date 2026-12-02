// FPUI_GLASS_LOG=1 or FPUI_OSC_LOG=1 (beta.14): why the control bar hides at once on Windows, where
// the same CSS fades on macOS. Each line goes to the host's stderr (`[fp-osc] t=…`, the host's
// clock, `frameplayer.log` for an installed copy):
//   - `hide start` / `show start` when `chrome.idle` flips, with what made it flip, the fade's length
//     and whether the cursor was already hidden;
//   - for the next WINDOW_MS, the bar's computed opacity, transform, visibility and classes each time
//     one of them changes, sampled every SAMPLE_MS by a timer, not by requestAnimationFrame: a frame
//     request would make Skathi draw, and whether it draws at all is one of the questions;
//   - `gone` / `removed` when the bar is taken off the page;
//   - `cursor hidden` / `cursor shown` when `chrome.cursorHidden` flips (Windows hides it in the
//     same flush as the bar; macOS waits for the window buttons and 120 ms).
// On Windows the host also turns on Skathi's own log for the same window: one `[sk-present]` line
// per draw of the page, presented or skipped and why. A fade that is animated but never drawn shows
// changing opacities here and no `[sk-present]` lines between them.
import { untrack } from 'svelte';
import { chrome } from '$lib/chrome.svelte';

const WINDOW_MS = 400;
const SAMPLE_MS = 4;

interface Host {
  oscLogLine(line: string): void;
  oscLogPresents(ms: number): void;
}

export function installOscLog(host: Host) {
  const log = (line: string) => {
    try {
      host.oscLogLine(line);
    } catch {
      console.log(`[fp-osc] ${line}`);
    }
  };
  let run = 0;
  const watch = (what: string) => {
    const mine = ++run;
    const start = performance.now();
    let last = '';
    let sawBar = false;
    const sample = () => {
      if (mine !== run) return;
      const el = document.querySelector('.osc') as HTMLElement | null;
      let now: string;
      if (!el) {
        now = sawBar ? 'removed' : 'no bar on the page';
      } else {
        sawBar = true;
        const s = getComputedStyle(el);
        const cls = el.className.replace(/svelte-\S+/g, '').replace(/\s+/g, ' ').trim();
        now = `opacity ${s.opacity} transform ${s.transform} visibility ${s.visibility} transition ${s.transitionDuration || '-'} class "${cls}"`;
      }
      if (now !== last) {
        log(`${what} +${(performance.now() - start).toFixed(1)} ms: ${now}`);
        last = now;
      }
      if (performance.now() - start < WINDOW_MS) setTimeout(sample, SAMPLE_MS);
      else log(`${what} window over (+${WINDOW_MS} ms)`);
    };
    sample();
  };
  $effect.root(() => {
    $effect(() => {
      const idle = chrome.idle;
      untrack(() => {
        const fade = getComputedStyle(document.querySelector('.player') ?? document.documentElement).getPropertyValue('--chrome-fade') || '';
        const why = `tuning ${chrome.tuning} unsteady ${chrome.unsteady} hushed ${chrome.hushed} mayHide ${chrome.mayHide} pointerIdle ${chrome.pointerIdle}`;
        log(`${idle ? 'hide' : 'show'} start (${why}; --chrome-fade "${fade.trim()}"; cursor ${chrome.cursorHidden ? 'hidden' : 'shown'})`);
        try {
          host.oscLogPresents(WINDOW_MS);
        } catch {
          /* a host without it */
        }
        watch(idle ? 'hide' : 'show');
      });
    });
    $effect(() => {
      const hidden = chrome.cursorHidden;
      untrack(() => log(`cursor ${hidden ? 'hidden' : 'shown'}`));
    });
  });
}
