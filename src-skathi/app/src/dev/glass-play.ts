// A developer driver: panels of one kind of glass at fixed places, for captures that compare.
import { mpv } from '$host/native';

export function installGlassPlay(): void {
  // FPUI_GLASS_PLAY=native|<--shading value> (glass2, part B): panels of one kind at fixed
  // places, sizes and radii over the whole window, the app's bars kept away, so captures of runs of
  // different kinds compare pixel for pixel. FPUI_GLASS_PLAY_BG=page puts the photo (and the
  // Showcase card's scene) in Skathi's own frame instead of leaving the window to mpv's picture.
  const play = mpv.glassEnv('FPUI_GLASS_PLAY');
  if (play) {
    void import('$lib/chrome.svelte').then(({ chrome }) => (chrome.tuning = true));
    const root = document.createElement('div');
    root.className = 'gp';
    root.setAttribute('style', 'position:fixed;inset:0;z-index:2147483000;pointer-events:none;');
    if (mpv.glassEnv('FPUI_GLASS_PLAY_BG') === 'page') {
      const img = document.createElement('img');
      img.src = '/glass-photo.png';
      img.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;');
      root.appendChild(img);
    }
    // x, y, w, h, radius (CSS px): the card's lens, a control bar, a pill, a circle, a small chip.
    const boxes = [
      [40, 60, 220, 130, 36],
      [320, 60, 520, 64, 18],
      [320, 160, 300, 44, 22],
      [900, 50, 140, 140, 70],
      [680, 160, 120, 44, 12],
      [40, 300, 1040, 72, 18],
    ];
    for (const [x, y, w, h, r] of boxes) {
      const el = document.createElement('div');
      el.setAttribute('style', `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:${r}px;` +
        (play === 'native' ? '' : `--shading:${play};`));
      if (play === 'native') {
        const l = document.createElement('sk-layer');
        l.setAttribute('name', 'glass');
        l.setAttribute('style', 'position:absolute;inset:0;border-radius:inherit;');
        el.appendChild(l);
      }
      root.appendChild(el);
    }
    document.body.appendChild(root);
    // FPUI_GLASS_PLAY_FS=1: fullscreen in at 2 s and out at 7 s, in process (after it, the system
    // glass showed its other, clearer look in the drive runs).
    if (mpv.glassEnv('FPUI_GLASS_PLAY_FS') === '1') {
      void import('$lib/chrome.svelte').then((c) => {
        setTimeout(() => { console.log('[glass] play fullscreen'); void c.toggleFullscreen(); }, 2000);
        setTimeout(() => { console.log('[glass] play fullscreen-exit'); void c.toggleFullscreen(); }, 7000);
      });
    }
    console.log(`[glass] play ${play} bg ${mpv.glassEnv('FPUI_GLASS_PLAY_BG') || 'mpv'}`);
  }
}
