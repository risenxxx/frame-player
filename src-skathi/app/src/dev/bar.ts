// Developer drivers of the control bar's showing and hiding, in process: no system input.
import { appWindow, mpv } from '$host/native';

export function installReveal(): void {
  // FPUI_GLASS_REVEAL=N (glass2, part A): the real hide/reveal path (`chrome.tuning`, `pokeUi`), toggled
  // every N s, and for 700 ms after each toggle a line per painted frame: the native clock, the
  // bar's and the glass layer's computed opacity and the bar's transform.
  const rv = Number(mpv.glassEnv('FPUI_GLASS_REVEAL'));
  if (rv > 0) {
    void import('$lib/chrome.svelte').then(({ chrome, pokeUi }) => {
      let hide = true;
      const frames = (until: number) => {
        const osc = document.querySelector('.osc') as HTMLElement | null;
        const lay = document.querySelector('.glass-layer') as HTMLElement | null;
        if (osc) {
          const o = getComputedStyle(osc);
          const l = lay ? getComputedStyle(lay) : null;
          console.log(`[glass] frame t=${mpv.glassMs().toFixed(1)} osc ${o.opacity} ${o.transform} cls=${osc.className.replace(/svelte-\S+/g, '').trim()} layer ${l ? `${l.opacity} ${l.display}` : '-'}`);
        }
        if (mpv.glassMs() < until) requestAnimationFrame(() => frames(until));
      };
      setInterval(() => {
        chrome.tuning = hide;
        if (!hide) pokeUi();
        console.log(`[glass] reveal ${hide ? 'hide' : 'show'} t=${mpv.glassMs().toFixed(1)}`);
        hide = !hide;
        requestAnimationFrame(() => frames(mpv.glassMs() + 700));
      }, rv * 1000);
    });
  }
}

export function installBenchPhases(): void {
  // glass3: FPUI_GLASS_BENCH_PHASES=h,s (or s,h): each phase FPUI_GLASS_BENCH_PHASE_S seconds, the bar
  // held hidden (`chrome.tuning`, whatever the pointer does) or held shown (`data-glass-shown`).
  // FPUI_GLASS_BENCH_FS=1: fullscreen first, in process. Phases start FPUI_GLASS_BENCH_LEAD_S in.
  const phases = mpv.glassEnv('FPUI_GLASS_BENCH_PHASES');
  if (phases) {
    void import('$lib/chrome.svelte').then((c) => {
      const len = Number(mpv.glassEnv('FPUI_GLASS_BENCH_PHASE_S') || '65') * 1000;
      const lead = Number(mpv.glassEnv('FPUI_GLASS_BENCH_LEAD_S') || '4') * 1000;
      if (mpv.glassEnv('FPUI_GLASS_BENCH_FS') === '1') setTimeout(() => { console.log('[bench] fullscreen'); void c.toggleFullscreen(); }, 1000);
      const set = (p: string) => {
        c.chrome.tuning = p === 'h';
        document.documentElement.toggleAttribute('data-glass-shown', p === 's');
        if (p === 's') c.pokeUi();
      };
      set(phases.split(',')[0]);
      phases.split(',').forEach((p, i) =>
        setTimeout(() => { set(p); console.log(`[bench] phase ${p} start t=${mpv.glassMs().toFixed(0)}`); }, lead + i * len),
      );
      setTimeout(() => console.log(`[bench] phases done t=${mpv.glassMs().toFixed(0)}`), lead + phases.split(',').length * len);
    });
  }
}

export function installPoke(): void {
  // glass10 (test hooks, no system input). FPUI_GLASS_POKE=N: every N s the page's own activity poke (`pokeUi`, what a
  // mouse move calls), so the bar comes up and then goes on the real idle timer (`hideDelay`), with the cursor hide
  // that goes with it. FPUI_GLASS_POKE_LEAD=<s> before the first (default 3).
  const poke = Number(mpv.glassEnv('FPUI_GLASS_POKE'));
  if (poke > 0) {
    void import('$lib/chrome.svelte').then((c) => {
      const go = () => { c.pokeUi(); console.log(`[glass] poke t=${mpv.glassMs().toFixed(1)}`); };
      setTimeout(() => { go(); setInterval(go, poke * 1000); }, Number(mpv.glassEnv('FPUI_GLASS_POKE_LEAD') || '3') * 1000);
    });
  }
}

export function installPausedSeq(): void {
  // FPUI_GLASS_PAUSED_SEQ=1: paused at 6 s (on whatever frame is up), then the bar shown by a poke (and left to hide)
  // at 8 s, fullscreen in at 11, a poke at 14, fullscreen out at 17, a poke at 20, the window resized to 70 % at 23,
  // a poke at 26, back at 29, a poke at 32: each poke's bar is over a paused picture the layer was re-placed for.
  if (mpv.glassEnv('FPUI_GLASS_PAUSED_SEQ') === '1') {
    void Promise.all([import('$lib/chrome.svelte'), import('$host/mpv')]).then(([c, p]) => {
      const at = (s: number, m: string, f: () => unknown) => setTimeout(() => { console.log(`[glass] paused-seq ${m} t=${mpv.glassMs().toFixed(1)}`); void f(); }, s * 1000);
      const resize = (k: number) => { const b = appWindow.getBounds(); appWindow.setBounds({ ...b, width: Math.round(b.width * k), height: Math.round(b.height * k) }); };
      at(6, 'pause', () => p.command('set', ['pause', 'yes']));
      at(8, 'poke', () => c.pokeUi());
      at(11, 'fullscreen', () => c.toggleFullscreen());
      at(14, 'poke', () => c.pokeUi());
      at(17, 'fullscreen-exit', () => c.toggleFullscreen());
      at(20, 'poke', () => c.pokeUi());
      at(23, 'resize', () => resize(0.7));
      at(26, 'poke', () => c.pokeUi());
      at(29, 'resize-back', () => resize(1 / 0.7));
      at(32, 'poke', () => c.pokeUi());
    });
  }
}

export function installCycle(): void {
  // FPUI_GLASS_CYCLE=N: the bar forced shown for N s, then left to hide, alternately (measurements).
  const n = Number(mpv.glassCycle());
  if (n > 0) {
    // glass2: mpv's own drop counters, every 2 s, on the native clock.
    void import('$host/mpv').then((p) =>
      setInterval(async () => {
        const v = await Promise.all(
          ['frame-drop-count', 'vo-delayed-frame-count', 'mistimed-frame-count'].map((k) => p.getProperty(k, 'int64').catch(() => -1)),
        );
        console.log(`[glass] mpv t=${mpv.glassMs().toFixed(0)} drop ${v[0]} delayed ${v[1]} mistimed ${v[2]}`);
      }, 2000),
    );
    let on = false;
    setInterval(() => {
      on = !on;
      document.documentElement.toggleAttribute('data-glass-shown', on);
      console.log(`[glass] bar ${on ? 'shown' : 'hidden'} t=${Math.round(performance.now())}`);
    }, n * 1000);
  }
}
