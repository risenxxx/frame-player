// A developer driver: the seek preview's frames, logged as they change.
import { mpv } from '$host/native';

export function installThumbLog(): void {
  // FPUI_GLASS_THUMBLOG=1: the preview's frames (their source's tail, floor or not, loaded or not), per
  // painted frame, when they change.
  if (mpv.glassEnv('FPUI_GLASS_THUMBLOG')) {
    let last = '';
    // The same state as a square at FPUI_GLASS_THUMBLOG=x,y (one frame: blue, with a floor: magenta, none: black), so a capture carries it.
    const at = mpv.glassEnv('FPUI_GLASS_THUMBLOG').split(',').map(Number);
    let mark: HTMLElement | null = null;
    if (at.length === 2) {
      mark = document.createElement('div');
      mark.style.cssText = `position:fixed;left:${at[0]}px;top:${at[1]}px;width:8px;height:8px;z-index:99999;background:#000`;
      document.body.appendChild(mark);
    }
    let flip = 0;
    const log = () => {
      if (mark) {
        const n = document.querySelectorAll('.hovertip .thumbwrap img').length;
        flip ^= 1;
        mark.style.background = n === 0 ? '#000' : n === 1 ? (flip ? '#0000ff' : '#0000c0') : (flip ? '#ff00ff' : '#c000c0');
      }
      const now = [...document.querySelectorAll('.hovertip .thumbwrap img')].map((e) => {
        const i = e as HTMLImageElement;
        return `${i.src.slice(-5)}${i.classList.contains('floor') ? ':floor' : ''}${i.classList.contains('fading') ? ':fading' : ''}:${i.complete ? 'c' : 'n'}${i.naturalWidth}`;
      }).join(' ');
      if (now !== last) console.log(`[glass] thumbs t=${mpv.glassMs().toFixed(1)} ${now || '-'}`);
      last = now;
      requestAnimationFrame(log);
    };
    requestAnimationFrame(log);
  }
}
