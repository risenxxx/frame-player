// The Windows host's seekbar drivers: FPUI_GLASS_SCRUB and FPUI_GLASS_HOVER there.
import { IS_WINDOWS, mpv } from '$host/native';

export function installSeekbarDriversWindows(): void {
  // FPUI_GLASS_SCRUB and FPUI_GLASS_HOVER are each host's own drivers under one name: the measurement scripts of
  // each system (kept outside the repository) are written against its own, so both stay, chosen by the platform.
  // Windows: FPUI_GLASS_SCRUB=<n> drags / FPUI_GLASS_HOVER=<n> sweeps: the seekbar's own pointer handlers (seek.svelte.ts) called
  // with pointer-like objects at the bar's coordinates, every FPUI_GLASS_SCRUB_MS (default 50) from 10 % to 60 % of
  // the bar in 2 % steps; the bar is held shown by `data-glass-shown`. FPUI_GLASS_SCRUB_LEAD=<s> before the first
  // (default 4), 3 s between gestures.
  const scrub = Number(mpv.glassEnv('FPUI_GLASS_SCRUB'));
  const hover = Number(mpv.glassEnv('FPUI_GLASS_HOVER'));
  if (IS_WINDOWS && (scrub > 0 || hover > 0)) {
    void Promise.all([import('$lib/seek.svelte'), import('$lib/chrome.svelte'), import('$lib/thumbs.svelte')]).then(([s, c, th]) => {
      const stepMs = Number(mpv.glassEnv('FPUI_GLASS_SCRUB_MS') || '50');
      const lead = Number(mpv.glassEnv('FPUI_GLASS_SCRUB_LEAD') || '4') * 1000;
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const ev = (f: number) => {
        const el = s.seek.wrapEl!;
        const r = el.getBoundingClientRect();
        // The seekbar's handlers also look for the hover preview inside their element (seek.svelte.ts): without
        // `querySelector` the first move threw and the driver stopped after its `start` line.
        const target = { setPointerCapture() {}, releasePointerCapture() {}, getBoundingClientRect: () => el.getBoundingClientRect(), matches: (q: string) => el.matches(q), querySelector: (q: string) => el.querySelector(q) };
        return { clientX: r.left + r.width * f, clientY: r.top + r.height / 2, pointerId: 1, button: 0, currentTarget: target, target: el } as unknown as PointerEvent;
      };
      if (hover > 0) {
        let lastLoading = false;
        let lastSrc: string | null = null;
        setInterval(() => {
          if (th.thumbs.loading !== lastLoading) { lastLoading = th.thumbs.loading; console.log(`[glass] hover loading ${lastLoading} t=${mpv.glassMs().toFixed(1)}`); }
          if (th.thumbs.src !== lastSrc) { lastSrc = th.thumbs.src; console.log(`[glass] hover src ${lastSrc ? lastSrc.slice(0, 24) : 'null'} base ${th.thumbs.base ? 'set' : 'none'} t=${mpv.glassMs().toFixed(1)}`); }
        }, 4);
      }
      void (async () => {
        await sleep(lead);
        for (let g = 0; g < Math.max(scrub, hover); g++) {
          document.documentElement.toggleAttribute('data-glass-shown', true);
          c.pokeUi();
          await sleep(500);
          const dragging = scrub > 0;
          const what = dragging ? 'scrub' : 'hover';
          console.log(`[glass] ${what} ${g} start t=${mpv.glassMs().toFixed(1)}`);
          if (dragging) s.onSeekDown(ev(0.1));
          for (let f = 0.1; f <= 0.6001; f += 0.02) {
            s.onSeekMove(ev(f));
            console.log(`[glass] ${what} move ${f.toFixed(2)} value ${(dragging ? s.seek.value : (s.seek.hoverTime ?? -1)).toFixed(3)} t=${mpv.glassMs().toFixed(1)}`);
            await sleep(stepMs);
          }
          if (dragging) s.onSeekUp(ev(0.6));
          console.log(`[glass] ${what} ${g} end t=${mpv.glassMs().toFixed(1)}`);
          await sleep(1500);
          s.seek.hoverTime = null;
          document.documentElement.toggleAttribute('data-glass-shown', false);
          await sleep(1500);
        }
      })();
    });
  }
}
