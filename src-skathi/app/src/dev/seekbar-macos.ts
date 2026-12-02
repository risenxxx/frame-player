// The macOS host's seekbar drivers: FPUI_GLASS_HOVER and FPUI_GLASS_SCRUB there.
import { IS_WINDOWS, mpv } from '$host/native';

export function installSeekbarDriversMac(): void {
  // FPUI_GLASS_SCRUB and FPUI_GLASS_HOVER are each host's own drivers under one name: the measurement scripts of
  // each system (kept outside the repository) are written against its own, so both stay, chosen by the platform.
  const scrub = Number(mpv.glassEnv('FPUI_GLASS_SCRUB'));
  const hover = Number(mpv.glassEnv('FPUI_GLASS_HOVER'));
  // macOS: FPUI_GLASS_HOVER=<ms> (glass10): the seekbar hovered in process, a pointermove every <ms> to a
  // new spot from FPUI_GLASS_HOVER_AT ms on (FPUI_GLASS_HOVER_STOP ms: stop, the preview closed);
  // every painted frame logs the preview's state (the image, its previous frame, the loader).
  if (!IS_WINDOWS && hover > 0) {
    const at = Number(mpv.glassEnv('FPUI_GLASS_HOVER_AT') || '8000');
    const stop = Number(mpv.glassEnv('FPUI_GLASS_HOVER_STOP') || '0');
    let k = 0; let on = true;
    const log = () => {
      const img = document.querySelector('.hovertip img.thumb:not(.fading):not(.floor)') as HTMLImageElement | null;
      const wrap = document.querySelector('.hovertip .thumbwrap');
      const spin = document.querySelector('.hovertip .spinner');
      const tip = document.querySelector('.hovertip') as HTMLElement | null;
      const r = tip?.getBoundingClientRect();
      console.log(`[glass] hoverframe t=${mpv.glassMs().toFixed(1)} k=${k} img=${img ? (img.src || '').length : -1} prev=${document.querySelector('.hovertip img.thumb.floor') ? 1 : 0} loading=${wrap?.classList.contains('loading') ? 1 : 0} spinner=${spin?.classList.contains('on') ? 1 : 0} tip=${r ? `${r.left.toFixed(0)},${r.top.toFixed(0)},${r.width.toFixed(0)},${r.height.toFixed(0)}` : '-'}`);
      if (on) requestAnimationFrame(log);
    };
    setTimeout(() => {
      const id = setInterval(() => {
        const w = document.querySelector('.seekwrap') as HTMLElement | null;
        if (!w) return;
        const r = w.getBoundingClientRect();
        k++;
        const x = r.left + r.width * (0.05 + 0.9 * (((k * 37) % 100) / 100));
        const y = r.top + r.height / 2;
        w.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true, pointerType: 'mouse' }));
        console.log(`[glass] hover ${k} x=${x.toFixed(0)} t=${mpv.glassMs().toFixed(1)}`);
      }, hover);
      requestAnimationFrame(log);
      if (stop > 0) setTimeout(() => {
        clearInterval(id); on = false;
        document.querySelector('.seekwrap')?.dispatchEvent(new MouseEvent('mouseleave'));
        console.log(`[glass] hover stop t=${mpv.glassMs().toFixed(1)}`);
      }, stop - at);
    }, at);
  }
  // macOS: FPUI_GLASS_SCRUB=<ms> (glass10): a seekbar drag, in process: paused, then a keyframe seek every
  // <ms> to a pseudo-random frame between 5 s and 55 s (the sync clip is all keyframes, one colour a
  // frame), logged with the native clock.
  if (!IS_WINDOWS && scrub > 0) {
    void import('$host/mpv').then((p) => {
      let k = 0;
      setTimeout(() => {
        void p.command('set', ['pause', 'yes']);
        setInterval(() => {
          k++;
          const frame = 120 + ((k * 7919) % 1200);
          const t = (frame / 24).toFixed(4);
          void p.command('seek', [t, 'absolute+keyframes']);
          console.log(`[glass] scrub ${k} frame ${frame} t=${mpv.glassMs().toFixed(1)}`);
        }, scrub);
      }, 5000);
    });
  }
}
