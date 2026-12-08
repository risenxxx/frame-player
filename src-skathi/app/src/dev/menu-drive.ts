// The context menu's driver: steps of the page's own state at given times, in process, for captures and
// measurements of the menu inside the window and in windows of its own (lib/components/PopupContextMenu.svelte).
//   FPUI_GLASS_MENU=popup | window     the switch, for a run (a viewer's is the setting; lib/popup-menu.svelte.ts)
//   FPUI_GLASS_MENU_SEQ=<step>@<ms>,…
// Steps: ctx:<x>:<y>[:<submenu>] | ctx:off (the menu at that point of the player's window, as a right click leaves it),
// theme:<glass|matte|minimal>, lang:<ru|en|zh>, move:<x>:<y> (the player's window), mini, minimize, restore,
// mmove:<selector> (a pointer move as an event on the element), wheel:<selector> (a wheel notch up on it), click:<selector>, clickn:<n>:<selector>, focus:<selector>, set:<selector>=<value> (a slider's value and its input
// event), pdown:<selector> / pup:<selector> (a pointer press and release as events on the element), key:<code>[:shift]
// (a keydown on the body; a code the page has no action for is a mark for the capturing script), blur (the window's
// blur event), verbose:<on|off> (the verbose log's switch), npress:<window>:row:<n> | npress:<window>:at:<x>:<y> (a press
// posted to the app's own event queue: see `npress` below), state, boxes:<label>, counters, bench:<times>:<period ms>,
// hover:<n>:<fx>:<fy> (a pointer move onto the n-th row of the top level, at that fraction of its box, as the engine's
// mouseover and mousemove carry it), glide:<n1>:<fx1>:<fy1>:<n2>:<fx2>:<fy2>:<steps>:<ms> (moves from one such point to
// another, each to the row under it), shover:<n>:<fx>:<fy> (the same onto the n-th row of the open submenu), leave (the pointer gone from the top level), levels (each level's box, its rows'
// boxes, the marked row and the submenu out).
// sweep:<n1>:<n2>:<ms per row>:<ms>:<fx> (the pointer up and down between the middles of rows n1 and n2 of the top level at
// that fraction of their width, a move every 8 ms as a 120 Hz mouse sends them; then how late the moves ran, the rows
// entered, the marks and the levels opened).
//   FPUI_GLASS_MENU_TRACE=1     each step of a level's life (host/popup-menu.ts popupTrace) and each row the pointer comes
//                               onto and each mark the engine moves, with the wall clock (w=, ms)
//   FPUI_GLASS_MENU_AIM=trace[,engine][,nodwell]   Skathi draws the pointer's path (and the wedge's safe zone) in the owner
//                               level; engine: the engine's default wedge judges the aim instead of its motion policy
//                               (host/popup-menu.ts popupAim); nodwell: the same, since the pin 9d8757e3 (it was the rest
//                               on another row that our own aim added to the wedge, and the wedge alone has none). Named
//                               FPUI_MENU_AIM until it was found that the host hands the page only FPUI_GLASS_* and
//                               FPUI_ONBOARDING* switches.
import { popupAim, popupTrace } from '$host/popup-menu';
import { appWindow, mpv, optional } from '$host/native';
import { setPopupMenuForced } from '$lib/popup-menu.svelte';

const wall = () => (Number.isFinite(performance.timeOrigin) && performance.timeOrigin > 0 ? performance.timeOrigin + performance.now() : Date.now());
const log = (line: string) => console.log(`[menu] t=${mpv.glassMs().toFixed(0)} w=${wall().toFixed(1)} ${line}`);
const frames = (n: number) =>
  new Promise<void>((done) => {
    const step = () => (n-- > 0 ? requestAnimationFrame(step) : done());
    step();
  });

/**
 * `npress:<window>:row:<n>` or `npress:<window>:at:<x>:<y>`: a left press, and its release 80 ms later, posted to the
 * app's own event queue (macOS, `menu_watch.m`), as a real one travels from there. `window` -1 is the player, 0 the
 * top level, 1 the submenu out; `row:<n>` the middle of the n-th row of that level, `at:` a point in its window.
 */
function npress(window: number, how: string, args: number[]): void {
  let x = args[0];
  let y = args[1];
  if (how === 'row') {
    const level = document.querySelector(window === 0 ? '.popmenu:not(.sub)' : '.popmenu.sub');
    const row = level?.querySelectorAll<HTMLElement>('[role="menuitem"]')[args[0]];
    if (!level || !row) return log(`npress no row ${args[0]} in level ${window}`);
    const l = level.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    x = r.left - l.left + r.width / 2;
    y = r.top - l.top + r.height / 2;
  }
  const post = (up: boolean) => optional.menuPost?.(up, window, x, y) ?? false;
  log(`npress ${window} ${how} at ${x.toFixed(0)},${y.toFixed(0)} posted ${post(false)}`);
  setTimeout(() => log(`npress release posted ${post(true)}`), 80);
}

export function installMenuDrive(): void {
  const forced = mpv.glassEnv('FPUI_GLASS_MENU');
  if (forced === 'popup' || forced === 'window') setPopupMenuForced(forced === 'popup');
  const aim = mpv.glassEnv('FPUI_GLASS_MENU_AIM').split(',');
  if (aim.includes('trace')) popupAim.trace = true;
  if (aim.includes('engine') || aim.includes('nodwell')) popupAim.policy = 'wedge';
  const tracing = mpv.glassEnv('FPUI_GLASS_MENU_TRACE') === '1';
  if (tracing) popupTrace.sink = (line) => log(`trace ${line}`);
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
    // The pointer as the engine reports it to a level: a mouseover when it comes onto another element, then a move.
    const topRows = () => [...document.querySelectorAll<HTMLElement>('.popmenu:not(.sub) [role="menuitem"], .ctxmenu:not(.submenu) .menu-item')];
    let under: Element | null = null;
    let last = { x: 0, y: 0 };
    const pointAt = (n: number, fx: number, fy: number) => {
      const r = topRows()[n]?.getBoundingClientRect();
      return r ? { x: r.left + r.width * fx, y: r.top + r.height * fy } : null;
    };
    const moveTo = (p: { x: number; y: number }) => {
      const rows = topRows();
      const target = rows.find((row) => {
        const r = row.getBoundingClientRect();
        return p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;
      }) ?? document.querySelector('.popmenu:not(.sub), .ctxmenu:not(.submenu)');
      if (!target) return;
      const init = { bubbles: true, clientX: p.x, clientY: p.y, movementX: p.x - last.x, movementY: p.y - last.y };
      // The entry is said before the engine hears of it, so that what it does follows in the log.
      const list = tracing ? topRows() : [];
      if (tracing) {
        const now = list.indexOf(target as HTMLElement);
        if (now !== lastRow) {
          lastRow = now;
          entered++;
          log(`trace enter row=${now} at ${p.x.toFixed(1)},${p.y.toFixed(1)}`);
        }
      }
      if (target !== under) {
        under = target;
        target.dispatchEvent(new MouseEvent('mouseover', init));
        // The menu inside the window listens on the wrapper of a submenu's row.
        (target.closest('.submenu-wrap') ?? target).dispatchEvent(new MouseEvent('mouseenter', { ...init, bubbles: false }));
      }
      target.dispatchEvent(new MouseEvent('mousemove', init));
      last = p;
      if (!tracing) return;
      const marked = list.findIndex((row) => row.hasAttribute('data-active'));
      if (marked !== lastMark) {
        lastMark = marked;
        marks++;
        log(`trace mark row=${marked}`);
      }
    };
    let lastRow = -2;
    let lastMark = -2;
    let entered = 0;
    let marks = 0;
    let opened = 0;
    if (tracing) {
      const sink = popupTrace.sink;
      popupTrace.sink = (line) => {
        if (line.endsWith(' shown')) opened++;
        sink?.(line);
      };
    }
    // The pointer swept up and down over the rows at a hand's speed, a move each 8 ms on a schedule of its own: how late
    // each move ran is how far the page's thread fell behind the pointer.
    const sweep = (n1: number, n2: number, perRow: number, ms: number, fx: number) => {
      const a = pointAt(n1, fx, 0.5);
      const b = pointAt(n2, fx, 0.5);
      if (!a || !b) return;
      const span = Math.abs(n2 - n1) * perRow;
      const late: number[] = [];
      const counts = { entered, marks, opened };
      const t0 = performance.now();
      let i = 0;
      const tick = () => {
        const due = t0 + i * 8;
        const now = performance.now();
        late.push(now - due);
        const el = now - t0;
        const phase = (el % (2 * span)) / span;
        const f = phase <= 1 ? phase : 2 - phase;
        moveTo({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
        i++;
        if (el < ms) setTimeout(tick, Math.max(0, t0 + i * 8 - performance.now()));
        else {
          const s = [...late].sort((x, y) => x - y);
          log(`sweep done moves=${late.length} late median ${s[s.length >> 1].toFixed(1)} p90 ${s[Math.floor(s.length * 0.9)].toFixed(1)} max ${s[s.length - 1].toFixed(1)} ms | rows entered ${entered - counts.entered} marks ${marks - counts.marks} levels shown ${opened - counts.opened}`);
        }
      };
      tick();
    };
    const levels = () => {
      const text = (el: Element | null | undefined) => (el?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 18);
      const box = (r: DOMRect) => `${r.left.toFixed(1)},${r.top.toFixed(1)} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`;
      for (const lv of document.querySelectorAll('.popmenu, .ctxmenu')) {
        const rows = [...lv.querySelectorAll('[role="menuitem"], .menu-item')].filter((r) => r.closest('.popmenu, .ctxmenu') === lv);
        log(`level ${lv.classList.contains('sub') || lv.classList.contains('submenu') ? 'sub' : 'top'} box ${box(lv.getBoundingClientRect())} active=${text(lv.querySelector('[data-active]'))} out=${text(lv.querySelector('[aria-expanded="true"], .submenu-head.open'))} rows ${rows.map((r) => `${text(r)}@${box(r.getBoundingClientRect())}`).join(' | ')}`);
      }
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
        else if (head === 'verbose') void import('$lib/report.svelte').then((m) => m.setDebugLog(arg === 'on'));
        else if (head === 'npress') npress(Number(rest[0]), rest[1], rest.slice(2).map(Number));
        else if (head === 'state') void state();
        else if (head === 'counters') void counters().then((c) => log(`counters ${JSON.stringify(c)}`));
        else if (head === 'bench') void bench(Number(rest[0]), Number(rest[1]));
        else if (head === 'hover') {
          const p = pointAt(Number(rest[0]), Number(rest[1]), Number(rest[2]));
          if (p) moveTo(p);
        } else if (head === 'shover') {
          // The pointer onto the n-th row of the open submenu, at that fraction of its box: what the engine sends that
          // level's root (a mouseover when the row changes, then a move).
          const [n, fx, fy] = rest.map(Number);
          const row = [...document.querySelectorAll<HTMLElement>('.popmenu.sub [role="menuitem"], .ctxmenu.submenu .menu-item')][n];
          const r = row?.getBoundingClientRect();
          if (row && r) {
            const init = { bubbles: true, clientX: r.left + r.width * fx, clientY: r.top + r.height * fy };
            if (row !== under) {
              under = row;
              row.dispatchEvent(new MouseEvent('mouseover', init));
            }
            row.dispatchEvent(new MouseEvent('mousemove', init));
          }
        } else if (head === 'glide') {
          const [n1, fx1, fy1, n2, fx2, fy2, steps, ms] = rest.map(Number);
          const a = pointAt(n1, fx1, fy1);
          const b = pointAt(n2, fx2, fy2);
          if (a && b) for (let i = 1; i <= steps; i++) setTimeout(() => moveTo({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }), (ms * i) / steps);
        } else if (head === 'sweep') {
          const [n1, n2, perRow, ms, fx] = rest.map(Number);
          sweep(n1, n2, perRow, ms, fx);
        } else if (head === 'levels') levels();
        else if (head === 'leave') {
          // The pointer gone from the top level (to the submenu's window): what the engine sends the level's root.
          under = null;
          document.querySelector('.popmenu:not(.sub), .ctxmenu:not(.submenu)')?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
        }
      }, Number(item.slice(at + 1)));
    }
  });
}
