// The context menu's driver: steps of the page's own state at given times, in process, for captures and
// measurements of the menu inside the window and in windows of its own (lib/components/PopupContextMenu.svelte).
//   FPUI_GLASS_MENU=popup | window     the switch, for a run (a viewer's is the setting; lib/popup-menu.svelte.ts)
//   FPUI_GLASS_MENU_SEQ=<step>@<ms>,…
// Steps: ctx:<x>:<y>[:<submenu>] | ctx:off (the menu at that point of the player's window, as a right click leaves it),
// theme:<glass|matte|minimal>, lang:<ru|en|zh>, move:<x>:<y> (the player's window), mini, minimize, restore,
// mmove:<selector> (a pointer move as an event on the element), wheel:<selector> (a wheel notch up on it), click:<selector>, clickn:<n>:<selector>, focus:<selector>, set:<selector>=<value> (a slider's value and its input
// event), pdown:<selector> / pup:<selector> (a pointer press and release as events on the element), key:<code>[:shift]
// (a keydown on the body; a code the page has no action for is a mark for the capturing script), blur (the window's
// blur event), state, boxes:<label>, counters, bench:<times>:<period ms>.
import { appWindow, mpv } from '$host/native';
import { setPopupMenuForced } from '$lib/popup-menu.svelte';

const log = (line: string) => console.log(`[menu] t=${mpv.glassMs().toFixed(0)} ${line}`);
const frames = (n: number) =>
  new Promise<void>((done) => {
    const step = () => (n-- > 0 ? requestAnimationFrame(step) : done());
    step();
  });

export function installMenuDrive(): void {
  const forced = mpv.glassEnv('FPUI_GLASS_MENU');
  if (forced === 'popup' || forced === 'window') setPopupMenuForced(forced === 'popup');
  const seq = mpv.glassEnv('FPUI_GLASS_MENU_SEQ');
  if (!seq) return;
  void Promise.all([import('$lib/overlays.svelte'), import('$host/mpv'), import('$lib/popup-menu.svelte'), import('$lib/picture-adjust.svelte')]).then(([o, p, pm, pa]) => {
    const counters = async () => {
      const v = await Promise.all(
        ['frame-drop-count', 'vo-delayed-frame-count', 'decoder-frame-drop-count'].map((k) => p.getProperty(k, 'int64').catch(() => -1)),
      );
      return { drop: v[0], delayed: v[1], decoder: v[2] };
    };
    const state = async () => {
      const a = document.activeElement;
      const menus = [...document.querySelectorAll('.popmenu, .ctxmenu')].map((el) => `${el.className.replace(/svelte-\S+/g, '').trim().replace(/\s+/g, '.')}[${el.querySelectorAll('[data-active]').length ? 'active:' + (el.querySelector('[data-active]')?.textContent ?? '').trim().slice(0, 24) : ''}]`);
      log(`state popup=${pm.popupMenu.on} focused=${appWindow.isFocused()} hasFocus=${document.hasFocus?.()} active=${a?.tagName}.${String(a?.className).replace(/svelte-\S+/g, '').trim()} ctx=${JSON.stringify(o.overlays.ctxAt)} menus=${JSON.stringify(menus)} bars=${document.querySelector('.osc')?.classList.contains('hidden') ? 'hidden' : 'shown'} lang=${document.documentElement.getAttribute('data-lang') ?? document.documentElement.lang} theme=${document.documentElement.getAttribute('data-theme')} adjust=${JSON.stringify(pa.adjust.values)} volume=${await p.getProperty('volume', 'double').catch(() => -1)} paused=${await p.getProperty('pause', 'flag').catch(() => null)} counters=${JSON.stringify(await counters())}`);
    };
    // How long an opening takes to the page's second frame after it, and what it does to the film.
    const bench = async (times: number, period: number) => {
      const before = await counters();
      const two: number[] = [];
      for (let i = 0; i < times; i++) {
        const t0 = performance.now();
        o.overlays.ctxAt = { x: Math.round(window.innerWidth * 0.5), y: Math.round(window.innerHeight * 0.25) };
        await frames(2);
        two.push(performance.now() - t0);
        await new Promise((r) => setTimeout(r, period / 2));
        o.overlays.ctxAt = null;
        await new Promise((r) => setTimeout(r, period / 2));
      }
      const sorted = [...two].sort((x, y) => x - y);
      log(`bench popup=${pm.popupMenu.on} n=${times} two-frames first ${two[0].toFixed(1)} median ${sorted[times >> 1].toFixed(1)} p90 ${sorted[Math.floor(times * 0.9)].toFixed(1)} max ${sorted[times - 1].toFixed(1)} | mpv before ${JSON.stringify(before)} after ${JSON.stringify(await counters())}`);
    };
    for (const item of seq.split(',')) {
      const at = item.lastIndexOf('@');
      const act = item.slice(0, at);
      setTimeout(() => {
        const [head, ...rest] = act.split(':');
        const arg = rest.join(':');
        const el = (sel: string) => document.querySelector(sel) as HTMLElement | null;
        log(`step ${act}`);
        if (head === 'ctx') o.overlays.ctxAt = arg === 'off' ? null : ({ x: Number(rest[0]), y: Number(rest[1]), sub: rest[2] || undefined } as never);
        else if (head === 'theme') void import('$lib/appearance.svelte').then((m) => m.setAppearance('theme', arg as never));
        else if (head === 'lang') void import('$lib/i18n.svelte').then((m) => m.setLocale(arg as never));
        else if (head === 'move') appWindow.setBounds({ ...appWindow.getBounds(), x: Number(rest[0]), y: Number(rest[1]) });
        else if (head === 'mini') void import('$lib/window-prefs.svelte').then((m) => m.toggleMini());
        else if (head === 'minimize') appWindow.minimize();
        else if (head === 'restore') appWindow.restore();
        else if (head === 'mmove') el(arg)?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 10 }));
        else if (head === 'wheel') el(arg)?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, deltaMode: 0 }));
        else if (head === 'click') el(arg)?.click();
        else if (head === 'clickn') (document.querySelectorAll(rest.slice(1).join(':'))[Number(rest[0])] as HTMLElement | undefined)?.click();
        else if (head === 'focus') el(arg)?.focus();
        else if (head === 'set') {
          const [sel, value] = arg.split('=');
          const input = el(sel) as HTMLInputElement | null;
          if (input) {
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        } else if (head === 'pdown' || head === 'pup') el(arg)?.dispatchEvent(new PointerEvent(head === 'pdown' ? 'pointerdown' : 'pointerup', { bubbles: true, button: 0, pointerType: 'mouse', pointerId: 1 }));
        else if (head === 'key') document.body.dispatchEvent(new KeyboardEvent('keydown', { code: rest[0], key: rest[0], shiftKey: rest[1] === 'shift', bubbles: true, cancelable: true }));
        else if (head === 'blur') window.dispatchEvent(new Event('blur'));
        else if (head === 'state') void state();
        else if (head === 'counters') void counters().then((c) => log(`counters ${JSON.stringify(c)}`));
        else if (head === 'bench') void bench(Number(rest[0]), Number(rest[1]));
      }, Number(item.slice(at + 1)));
    }
  });
}
