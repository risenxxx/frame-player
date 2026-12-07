import { mpv } from '$host/native';

/// For choosing a shade by eye, not for shipping:
/// - `FPUI_GLASS_SCRIM=<density>[,<curve>]`: the shade under the bottom bar (the classic bar and the mini
///   player), its density at the window's edge (0.76 shipped) and how it goes to nothing: `holdNN` (held
///   for the first NN hundredths of its height, then one S-curve; `hold30` shipped, `hold45` over an HDR picture), `today5` (the five
///   stops it had before).
/// - `FPUI_GLASS_MINIPLAY=<alpha>`: the plate under the mini player's play button.
/// - `FPUI_GLASS_MINISCRIM=<px>`: how far above the mini player's bar its shade starts (40 shipped).
/// Set on the elements themselves, over whatever the stylesheet says, HDR picture or not.
export function installScrim(): void {
  // `FPUI_GLASS_SCRIM_LOG=1`: the bottom shade's reach over its bar, each time it changes.
  if (mpv.glassEnv('FPUI_GLASS_SCRIM_LOG')) {
    let last = '';
    setInterval(() => {
      const el = document.querySelector<HTMLElement>('.oscscrim');
      const bar = el?.parentElement?.getBoundingClientRect();
      const r = el?.getBoundingClientRect();
      const now = r && bar ? `reach ${(bar.top - r.top).toFixed(0)}px height ${r.height.toFixed(0)}px mini ${!!el?.closest('.player.mini')} shown ${getComputedStyle(el!).display}` : 'none';
      if (now !== last) console.log(`[glass] scrim ${(last = now)}`);
    }, 200);
  }
  const scrim = mpv.glassEnv('FPUI_GLASS_SCRIM');
  const play = Number(mpv.glassEnv('FPUI_GLASS_MINIPLAY') || NaN);
  const reach = Number(mpv.glassEnv('FPUI_GLASS_MINISCRIM') || NaN);
  if (!scrim && !(play >= 0) && !(reach >= 0)) return;
  const [d, curve = 'hold30'] = scrim.split(',');
  const top = Math.min(1, Number(d) || 0.76);
  const S = (a: number, t: number) => {
    const x = Math.min(1, Math.max(0, (t - a) / (1 - a)));
    return x * x * x * (x * (x * 6 - 15) + 10);
  };
  const held = Number(/^hold(\d+)$/.exec(curve)?.[1] ?? NaN) / 100;
  const stops = held >= 0
    ? Array.from({ length: 25 }, (_, i) => `rgba(0,0,0,${(top * (1 - S(held, i / 24))).toFixed(4)}) ${((i / 24) * 100).toFixed(2)}%`)
    : [[0.76, 0], [0.65, 45], [0.61, 58], [0.42, 72], [0.17, 87], [0, 100]].map(([a, at]) => `rgba(0,0,0,${((a * top) / 0.76).toFixed(4)}) ${at}%`);
  const gradient = `linear-gradient(to top, ${stops.join(', ')})`;
  setInterval(() => {
    if (scrim) for (const el of document.querySelectorAll<HTMLElement>('.oscscrim')) if (el.style.background !== gradient) el.style.background = gradient;
    // Only while the window is the mini player: left on the element, it shortened the full window's shade too.
    if (reach >= 0) for (const el of document.querySelectorAll<HTMLElement>('.oscscrim')) el.style.top = el.closest('.player.mini') ? `-${reach}px` : '';
    if (play >= 0) for (const el of document.querySelectorAll<HTMLElement>('.mini-play')) el.style.background = `rgba(0,0,0,${play})`;
  }, 250);
}
