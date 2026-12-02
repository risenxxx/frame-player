// A developer driver: the page's resize strips read and pressed in process.
import { calls } from '$host/calls';
import { appWindow, mpv } from '$host/native';

export function installRzProbe(): void {
  // FPUI_GLASS_RZ_PROBE=<lead s> (resize-edges): the page's resize strips (ResizeEdges.svelte) read and pressed in process,
  // no system input. Each `[rz]` line is JSON: the strips' boxes, cursors and whether each is the topmost element at
  // its centre; `startResizeDragging` with every name, with none and with wrong ones (no button is held, so a right
  // name must do nothing); a `pointerdown` dispatched on each strip, counted at the host boundary; then the same
  // readings maximized and through three fullscreen round trips, with the window's bounds after each.
  const rzLead = Number(mpv.glassEnv('FPUI_GLASS_RZ_PROBE'));
  if (rzLead > 0) {
    void import('$lib/chrome.svelte').then((c) => {
      const say = (tag: string, v: unknown) => console.log(`[rz] ${tag} ${JSON.stringify(v)}`);
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const strips = () => [...document.querySelectorAll<HTMLElement>('.rz')];
      const name = (el: HTMLElement) => el.className.replace(/\s*svelte-\w+/g, '');
      const count = () => calls['window.startResizeDragging'] ?? 0;
      const state = (tag: string) => say(tag, {
        inner: [innerWidth, innerHeight], bounds: appWindow.getBounds(), maximized: appWindow.isMaximized(),
        fullscreen: appWindow.isFullscreen(), chromeMax: c.chrome.isMaximized, chromeFs: c.chrome.fullscreen,
        strips: strips().map((el) => {
          const r = el.getBoundingClientRect(), s = getComputedStyle(el);
          let top: unknown = null;
          try { top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el; } catch { /* no hit test */ }
          return { c: name(el), box: [r.left, r.top, r.width, r.height], cursor: s.cursor, display: s.display, pe: s.pointerEvents, z: s.zIndex, top };
        }),
      });
      const tryCall = (dir: unknown) => {
        try { (appWindow.startResizeDragging as (d?: unknown) => void)(dir); return 'returned'; }
        catch (e) { return `${(e as Error)?.constructor?.name}: ${(e as Error)?.message}`; }
      };
      setTimeout(async () => {
        state('windowed');
        const names = ['North', 'NorthEast', 'East', 'SouthEast', 'South', 'SouthWest', 'West', 'NorthWest', undefined];
        say('names', names.map((n) => [n ?? '(none)', tryCall(n)]));
        say('wrong', ['east', 'NORTH', 'Top', 'north-east', 5].map((n) => [n, tryCall(n)]));
        const before = count();
        const pressed = strips().filter((el) => getComputedStyle(el).display !== 'none').map((el) => {
          const n = count();
          el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1 }));
          return [name(el), count() - n];
        });
        say('press', { before, after: count(), pressed });
        await wait(600);
        state('after-calls');
        appWindow.maximize();
        await wait(1500);
        state('maximized');
        say('maximized-call', tryCall('East'));
        appWindow.unmaximize();
        await wait(1500);
        state('unmaximized');
        for (let i = 1; i <= 3; i++) {
          void c.toggleFullscreen();
          await wait(2500);
          state(`fullscreen-${i}`);
          say(`fullscreen-call-${i}`, tryCall('SouthEast'));
          void c.toggleFullscreen();
          await wait(2500);
          state(`restored-${i}`);
        }
        say('done', {});
      }, rzLead * 1000);
    });
  }
}
