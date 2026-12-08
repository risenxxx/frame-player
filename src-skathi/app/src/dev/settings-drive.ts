// The settings' driver: where they open (the sheet in the player's window, or a window of their own:
// lib/settings-place.ts, lib/components/SettingsHost.svelte), driven in process, for captures and
// measurements.
//   FPUI_GLASS_SETTINGS=sheet | window     the place, forced for a run (read in host/settings-window.ts)
//   FPUI_GLASS_SETTINGS_SEQ=<step>@<ms>,…
// Steps: open[:<section>] (the page's one way in, `openSettings`), close, state, layers:<licenses|report|off>,
// key:<code>[:meta][:shift][:ctrl] (a keydown on the focused element, as a key pressed in either window arrives),
// focus:<selector>, click:<selector>, clickn:<n>:<selector>, type:<selector>=<text> (a field's value and its input
// event), pdown:<selector> / pup:<selector> (a pointer press and release as events on the element),
// move:<x>:<y>[:menu|:player] (a mouse move posted to the settings' window, or the context menu's top level in a
// window of its own, at that point of its content, as AppKit's own event, macOS only; with `player`, a mousemove of the page on the player's root: logs the page's mousemove events
// it produced and the bars after it), blur (the
// player window's blur event), counters, bench:<times>:<period ms> (openings and closings, timed),
// tokens (the accent as the root, the settings and a menu level resolve it), audit[:<w>x<h>[;<w>x<h>…]] (every section in every language at the player's size, or at each size listed: what
// is cut; the measurement behind SETTINGS_NEED, lib/settings/need.ts), forget (the stored place of the window).
// The window's size, the mini player, the language and the look are FPUI_GLASS_SEQ's (size:, mini, lang:, look:).
import { appWindow, mpv } from '$host/native';
import { playerFrame, windowFrame } from '$host/settings-window';

const log = (line: string) => console.log(`[setwin] t=${mpv.glassMs().toFixed(0)} ${line}`);
const frames = (n: number) =>
  new Promise<void>((done) => {
    const step = () => (n-- > 0 ? requestAnimationFrame(step) : done());
    step();
  });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const name = (el: Element | null) =>
  el ? `${el.tagName.toLowerCase()}.${String(el.className).replace(/svelte-\S+/g, '').trim().replace(/\s+/g, '.')}` : '-';
const box = (r: { x: number; y: number; width: number; height: number } | undefined | null) =>
  r ? `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}` : '-';

export function installSettingsDrive(): void {
  const seq = mpv.glassEnv('FPUI_GLASS_SETTINGS_SEQ');
  if (!seq) return;
  void Promise.all([
    import('$lib/overlays.svelte'),
    import('$host/mpv'),
    import('$lib/settings-place.svelte'),
    import('$lib/settings-place'),
    import('$lib/chrome.svelte'),
    import('$lib/window-prefs.svelte'),
    import('$lib/i18n.svelte'),
    import('$lib/settings/sections'),
  ]).then(([o, p, at, place, c, wp, i18n, sec]) => {
    const counters = async () => {
      const v = await Promise.all(
        ['frame-drop-count', 'vo-delayed-frame-count', 'decoder-frame-drop-count', 'mistimed-frame-count'].map((k) =>
          p.getProperty(k, 'int64').catch(() => -1),
        ),
      );
      return { drop: v[0], delayed: v[1], decoder: v[2], mistimed: v[3] };
    };
    const state = async () => {
      const a = document.activeElement;
      const root = at.settingsAt.root;
      const w = windowFrame(root);
      const sheet = document.querySelector('.settings.split')?.getBoundingClientRect();
      const win = root ? `root ${root.clientWidth}x${root.clientHeight} frame ${box(w?.frame)} asked ${box(at.settingsAt.askedBounds)} key ${w?.key ?? '-'} shown ${w?.shown ?? '-'} child ${w?.child ?? '-'}` : 'none';
      log(
        `state open=${o.overlays.settings} place=${at.settingsAt.place} apart=${o.overlays.settingsApart} tab=${document.querySelector('.set-tab.on')?.getAttribute('aria-label') ?? '-'} ` +
          `title=${document.querySelector('.set-title')?.textContent?.trim() ?? '-'} narrow=${document.querySelector('.set-nav.icons') ? 1 : 0} window[${win}] width=${at.settingsAt.width} haveKey=${at.settingsHaveKey()} ` +
          `player[${box(playerFrame())} inner ${window.innerWidth}x${window.innerHeight} focused ${appWindow.isFocused()} hasFocus ${document.hasFocus?.()} onTop ${appWindow.alwaysOnTop} fs ${c.chrome.fullscreen} mini ${wp.mini.on}] ` +
          `sheet[${box(sheet)}] active=${name(a)} layers=${o.overlays.licenses ? 'licenses' : o.overlays.report ? 'report' : '-'} ` +
          `chrome[overlay ${c.chrome.overlayOpen} sheet ${c.chrome.sheetOpen} oscAway ${c.chrome.oscAway} tuning ${c.chrome.tuning} idle ${c.chrome.idle}] menu=${o.overlays.menu} ctx=${o.overlays.ctxAt ? 1 : 0} ` +
          `peek[backdrop ${document.querySelector('.settings-backdrop.peeking') ? 1 : 0} page ${document.querySelector('.set-page.peeking') ? 1 : 0} card ${document.querySelector('.set-panel.peeking') ? 1 : 0}] ` +
          `lang=${document.documentElement.getAttribute('data-lang')} theme=${document.documentElement.getAttribute('data-theme')} counters=${JSON.stringify(await counters())}`,
      );
    };

    // What is cut in the settings as they stand: the checks `SETTINGS_NEED.min` is the answer to.
    // Nothing here names a row or a section: it reads boxes.
    const CONTROLS = 'button, input, select, textarea, a[href], [role="slider"], [role="switch"], .segmented';
    const cut = (): string[] => {
      const out: string[] = [];
      const sheet = document.querySelector('.settings.split');
      const body = document.querySelector<HTMLElement>('.set-body');
      const menu = document.querySelector<HTMLElement>('.set-menu');
      const head = document.querySelector<HTMLElement>('.set-head');
      if (!sheet || !body || !menu || !head) return ['no sheet'];
      const s = sheet.getBoundingClientRect();
      const br = body.getBoundingClientRect();
      // 1. Nothing of the page runs past its sides.
      if (body.scrollWidth > body.clientWidth + 1) out.push(`wide ${body.scrollWidth - body.clientWidth} page wider than its box`);
      let worst = 0;
      let who: Element | null = null;
      for (const el of body.querySelectorAll(CONTROLS)) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const over = Math.max(br.left - r.left, r.right - br.right);
        if (over > worst + 0.5) {
          worst = over;
          who = el;
        }
      }
      if (who) out.push(`control ${worst.toFixed(0)} ${name(who)} past the page's side`);
      // 2. The menu of sections is whole, without scrolling it.
      if (menu.scrollHeight > menu.clientHeight + 1) out.push(`menu ${menu.scrollHeight - menu.clientHeight} scrolls`);
      // 3. The head: its title whole, the search field no narrower than its least, the parts inside the sheet.
      const title = head.querySelector<HTMLElement>('.set-title');
      if (title && title.scrollWidth > title.clientWidth + 1) out.push(`title ${title.scrollWidth - title.clientWidth} cut`);
      for (const el of head.children) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > s.right + 0.5 || r.left < s.left - 0.5)) out.push(`head ${Math.max(r.right - s.right, s.left - r.left).toFixed(0)} ${name(el)} outside the sheet`);
      }
      const search = document.querySelector<HTMLElement>('.set-search input');
      if (search && search.getBoundingClientRect().width < 60) out.push(`search ${(60 - search.getBoundingClientRect().width).toFixed(0)} field under 60 wide`);
      // 4. The page shows its tallest row whole, clear of the fade at its foot.
      let tallest = 0;
      for (const el of body.querySelectorAll('[data-set]')) tallest = Math.max(tallest, el.getBoundingClientRect().height);
      const FADE = 28;
      if (tallest && body.clientHeight < tallest + FADE) out.push(`row ${(tallest + FADE - body.clientHeight).toFixed(0)} page lower than its tallest row and the fade`);
      return out;
    };
    const audit = async (sizes: string) => {
      const list = sizes ? sizes.split(';').map((s) => s.split('x').map(Number)) : [[0, 0]];
      const lang0 = i18n.locale();
      // The window's own shape, not the picture's: a width and a height are tried apart.
      if (sizes) wp.setWindowFit('free');
      for (const [w, h] of list) {
        if (w && h) {
          appWindow.setBounds({ ...appWindow.getBounds(), width: w, height: h });
          await sleep(350);
        }
        // By check: how many of the 33 pages it fails on, the most it is short by, and where.
        const bad = new Map<string, { n: number; most: number; where: string }>();
        let seen = 0;
        for (const lang of ['ru', 'en', 'zh'] as const) {
          i18n.setLocale(lang);
          for (const id of sec.SECTIONS) {
            o.closeSettings();
            await sleep(20);
            o.openSettings(id);
            // Timers, not frames: a window that is never shown (FPUI_HIDDEN=1) draws none.
            await sleep(80);
            seen++;
            for (const line of cut()) {
              const [kind, by] = line.split(' ');
              const e = bad.get(kind) ?? { n: 0, most: 0, where: '' };
              e.n++;
              if (Number(by) > e.most) {
                e.most = Number(by);
                e.where = `${lang}/${id} ${line.split(' ').slice(2).join(' ')}`;
              }
              bad.set(kind, e);
            }
          }
        }
        const narrowNow = document.querySelector('.set-nav.icons') ? 1 : 0;
        o.closeSettings();
        log(
          `audit player ${window.innerWidth}x${window.innerHeight} place=${at.settingsAt.place} sheet-room ${window.innerWidth - 2 * place.SHEET_INSET.side}x${window.innerHeight - place.SHEET_INSET.top - place.SHEET_INSET.bottom} ` +
            `fits=${place.fits(window.innerWidth, window.innerHeight)} narrow=${narrowNow} checked ${seen} cut ${bad.size}${[...bad].map(([k, e]) => ` | ${k} x${e.n} by ${e.most} (${e.where})`).join('')}`,
        );
      }
      i18n.setLocale(lang0);
    };

    // How long an opening takes to the page's second frame after it (and, for the window, to the system
    // window's first frame), and what a run of them does to the film.
    const bench = async (times: number, period: number) => {
      const before = await counters();
      const two: number[] = [];
      for (let i = 0; i < times; i++) {
        const t0 = performance.now();
        o.openSettings();
        if (at.settingsAt.place === 'window') {
          for (let k = 0; k < 200 && !windowFrame(at.settingsAt.root)?.shown; k++) await sleep(5);
        }
        await frames(2);
        two.push(performance.now() - t0);
        await sleep(period / 2);
        o.closeSettings();
        await sleep(period / 2);
      }
      const sorted = [...two].sort((x, y) => x - y);
      log(
        `bench place=${at.settingsAt.place} n=${times} shown+two-frames first ${two[0].toFixed(1)} median ${sorted[times >> 1].toFixed(1)} p90 ${sorted[Math.floor(times * 0.9)].toFixed(1)} max ${sorted[times - 1].toFixed(1)} | mpv before ${JSON.stringify(before)} after ${JSON.stringify(await counters())}`,
      );
    };

    for (const item of seq.split(',')) {
      const k = item.lastIndexOf('@');
      const act = item.slice(0, k);
      setTimeout(() => {
        const [head, ...rest] = act.split(':');
        const arg = rest.join(':');
        const el = (sel: string) => document.querySelector(sel) as HTMLElement | null;
        log(`step ${act}`);
        if (head === 'open') o.openSettings(arg || null);
        else if (head === 'close') o.closeSettings();
        else if (head === 'state') void state();
        else if (head === 'screens') void import('$host/settings-window').then(async (h) => log(`screens ${JSON.stringify(await h.displays())} screen avail ${(screen as Screen & { availLeft?: number; availTop?: number }).availLeft},${(screen as Screen & { availTop?: number }).availTop} ${screen.availWidth}x${screen.availHeight} of ${screen.width}x${screen.height}`));
        // tokens: the accent as each window of the page's resolves it: the root's, an element of the settings (in
        // their window or the sheet) and a level of the context menu in a window of its own.
        else if (head === 'tokens') {
          const of = (el: Element | null) => {
            if (!el) return '-';
            const c = getComputedStyle(el);
            return `${c.getPropertyValue('--accent').trim()}/${c.getPropertyValue('--accent-hi').trim()}/${c.getPropertyValue('--control-on').trim()}`;
          };
          log(`tokens accent/hi/control-on root ${of(document.documentElement)} settings ${of(document.querySelector('.settings.split .set-tab'))} menu ${of(document.querySelector('.popmenu .menu-item, .ctxmenu .menu-item'))} stored ${localStorage.getItem('frameplayer.accent') ?? '-'}`);
        }
        else if (head === 'counters') void counters().then((v) => log(`counters ${JSON.stringify(v)}`));
        else if (head === 'layers') {
          o.overlays.licenses = arg === 'licenses';
          o.overlays.report = arg === 'report';
        } else if (head === 'key') {
          const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
          const e = new KeyboardEvent('keydown', {
            code: rest[0],
            key: rest[0],
            metaKey: rest.includes('meta'),
            shiftKey: rest.includes('shift'),
            ctrlKey: rest.includes('ctrl'),
            bubbles: true,
            cancelable: true,
          });
          target.dispatchEvent(e);
          log(`key ${rest[0]} on ${name(target)} prevented ${e.defaultPrevented}`);
        } else if (head === 'focus') el(arg)?.focus();
        else if (head === 'click') el(arg)?.click();
        else if (head === 'clickn') (document.querySelectorAll(rest.slice(1).join(':'))[Number(rest[0])] as HTMLElement | undefined)?.click();
        else if (head === 'type') {
          const q = arg.lastIndexOf('=');
          const input = el(arg.slice(0, q)) as HTMLInputElement | null;
          if (input) {
            input.focus();
            input.value = arg.slice(q + 1);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          log(`type into ${name(input)} value "${input?.value ?? ''}" active ${name(document.activeElement)}`);
        } else if (head === 'pdown' || head === 'pup') {
          const target = el(arg);
          const r = target?.getBoundingClientRect();
          target?.dispatchEvent(
            new PointerEvent(head === 'pdown' ? 'pointerdown' : 'pointerup', {
              button: 0,
              clientX: r ? r.left + r.width / 2 : 0,
              clientY: r ? r.top + r.height / 2 : 0,
              bubbles: true,
              pointerType: 'mouse',
            }),
          );
          log(`${head} on ${name(target)}`);
        } else if (head === 'move') {
          const post = (globalThis as unknown as { __sk_window_post_mouse?: (n: number, x: number, y: number, k: string) => boolean })
            .__sk_window_post_mouse;
          const into = rest[2] === 'menu' ? document.querySelector('.popmenu') : at.settingsAt.root;
          const node = (into as unknown as { __skId?: number } | null)?.__skId;
          const seen: string[] = [];
          const watch = (e: MouseEvent) => {
            const inside = !!into?.contains(e.target as Node);
            seen.push(`${name(e.target as Element)}@${Math.round(e.clientX)},${Math.round(e.clientY)}${inside ? ' (own window)' : ''}`);
          };
          document.addEventListener('mousemove', watch, true);
          // The player's own window takes no posted move (measured: nothing reaches the page), so a move over it
          // is the page's event on its root, which is what the window's own reports reach.
          const main = document.querySelector('main.player');
          const posted =
            rest[2] === 'player'
              ? !!main?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: Number(rest[0]), clientY: Number(rest[1]) }))
              : node !== undefined && typeof post === 'function'
                ? post(node, Number(rest[0]), Number(rest[1]), 'move')
                : false;
          void sleep(150).then(() => {
            document.removeEventListener('mousemove', watch, true);
            log(`moved ${rest[2] ?? 'settings'} posted ${posted} mousemove[${seen.join('; ') || '-'}] chrome[uiVisible ${c.chrome.uiVisible} idle ${c.chrome.idle} pointerIdle ${c.chrome.pointerIdle}]`);
          });
        } else if (head === 'blur') window.dispatchEvent(new Event('blur'));
        else if (head === 'bench') void bench(Number(rest[0]) || 10, Number(rest[1]) || 800);
        else if (head === 'audit') void audit(arg);
        else if (head === 'forget') localStorage.removeItem('fp.settingsWindow');
      }, Number(item.slice(k + 1)));
    }
  });
}
