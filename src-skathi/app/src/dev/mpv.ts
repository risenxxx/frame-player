// Developer drivers that talk to mpv on a timer: its drop counters, frame steps, a frame to hold.
import { mpv } from '$host/native';

export function installCounters(): void {
  // FPUI_GLASS_COUNTERS=<ms>: mpv's drop counters every <ms>, on the native clock (frame pacing).
  const counters = Number(mpv.glassEnv('FPUI_GLASS_COUNTERS'));
  if (counters > 0) {
    void import('$host/mpv').then((p) =>
      setInterval(async () => {
        const v = await Promise.all(
          ['frame-drop-count', 'vo-delayed-frame-count', 'mistimed-frame-count'].map((k) => p.getProperty(k, 'int64').catch(() => -1)),
        );
        console.log(`[glass] mpv t=${mpv.glassMs().toFixed(0)} drop ${v[0]} delayed ${v[1]} mistimed ${v[2]}`);
      }, counters),
    );
  }
}

export function installStep(): void {
  // FPUI_GLASS_STEP=<ms>: frame steps in process: paused, a `frame-step` every <ms> from 5 s on,
  // logged with the native clock.
  const step = Number(mpv.glassEnv('FPUI_GLASS_STEP'));
  if (step > 0) {
    void import('$host/mpv').then((p) => {
      let k = 0;
      setTimeout(() => {
        void p.command('set', ['pause', 'yes']);
        setInterval(() => {
          k++;
          void p.command('frame-step', []);
          console.log(`[glass] step ${k} t=${mpv.glassMs().toFixed(1)}`);
        }, step);
      }, 5000);
    });
  }
}

export function installSeekHold(): void {
  // FPUI_GLASS_SEEK=<s> (glass4): paused on that frame, for captures of the same picture.
  const seekTo = mpv.glassEnv('FPUI_GLASS_SEEK');
  if (seekTo) {
    // Twice: a window that comes up frontmost may be told to play after the first.
    const hold = (ms: number) => setTimeout(() => {
      void import('$host/mpv').then(async (p) => {
        await p.command('set', ['pause', 'yes']);
        await p.command('seek', [seekTo, 'absolute+exact']);
        console.log(`[glass] seek ${seekTo}`);
        const r = document.querySelector('.osc')?.getBoundingClientRect();
        if (r) console.log(`[glass] osc ${r.left} ${r.top} ${r.width} ${r.height}`);
        // glass-shader-v3: each control's box, for per-control contrast.
        document.querySelectorAll('.osc button, .osc .time').forEach((el, i) => {
          const b = (el as HTMLElement).getBoundingClientRect();
          const id = el.getAttribute('aria-label') || el.getAttribute('title') || (el as HTMLElement).className.replace(/svelte-\S+/g, '').trim() || `#${i}`;
          if (b.width > 0) console.log(`[glass] ctl ${b.left.toFixed(1)} ${b.top.toFixed(1)} ${b.width.toFixed(1)} ${b.height.toFixed(1)} ${id}`);
        });
      });
    }, ms);
    hold(2500);
    hold(5000);
  }
}
