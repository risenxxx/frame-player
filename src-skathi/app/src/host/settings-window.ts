// A window of the page's own beside the player's: Skathi's `<SkWindow>`, which paints a part of the
// page's tree in a second system window (one realm, one document: the components inside keep their
// state, and a key pressed in it reaches the page's own handlers). The settings open in one when the
// player is too small for their sheet (`lib/settings-place.ts`).
//
// What Skathi's guide says of such a window and this layer relies on: CSS (`@media`, viewport units,
// `position: fixed`) answers for the window that paints the element; `window.innerWidth`,
// `matchMedia()`, `appWindow` and the `blur` and `focus` of `window` stay the player's.
import { SkWindow } from '@skathi-native/runtime/svelte';

import { count } from './calls';
import { appWindow, hostCall, mpv, optional } from './native';
import { IS_WINDOWS } from './platform';

/** The component: `title`, `bounds`, `minWidth`, …, `onopen`, `onclose`, `onfocus`, `onblur`, `onresize`. */
export const HostWindow = SkWindow;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const host = globalThis as unknown as {
  __sk_window_open?: unknown;
  __sk_window_popouts?: () => string;
  getScreenDetails?: () => Promise<{
    screens: readonly { availLeft: number; availTop: number; availWidth: number; availHeight: number; width: number; height: number; label: string }[];
  }>;
};

/** Whether this host can open a window at all (a stock workload and the unit tests cannot). */
export function canHostWindow(): boolean {
  return typeof host.__sk_window_open === 'function';
}

/**
 * Whether the window belongs to the player's (`taskbar={false}`).
 *
 * macOS: yes. It is then a child window: over the player at whatever level the player has (the mini
 * player floats), in its Space and its fullscreen, hidden and minimized with it, moved with it.
 * Windows: no. An owned window there takes the owner's always-on-top away and does not follow it
 * (measured in the popup windows' prototype), so the settings are an ordinary window with a taskbar
 * button, kept over a topmost player by being topmost themselves (`alwaysOnTop`).
 */
export const WINDOW_OWNED = !IS_WINDOWS;

/**
 * The bounds to open a window with, for the content to stand at `content`.
 *
 * `bounds` is the content's rectangle and a live change of it places the content there, but on macOS
 * the window is *opened* with its frame's corner at that point, the title bar's height lower than
 * asked (measured at the pin 1b22a3a3: asked y 340, frame at 340, content at 372; the same y sent
 * live, content at 339). Windows is taken at the guide's word, the client area both times: not run.
 * `SettingsHost` looks at where the window came up and corrects it once if this is off.
 */
export function openingBounds(content: Rect, titleBar: number): Rect {
  return IS_WINDOWS ? content : { ...content, y: content.y - titleBar };
}

/** The player's window on the screen, CSS px in the coordinates `bounds` takes. */
export function playerFrame(): Rect {
  count('settingsWindow.playerFrame');
  const b = appWindow.getBounds();
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

export interface HostDisplay {
  label: string;
  width: number;
  height: number;
  /** The work area: the display without the menu bar, the Dock, the taskbar. */
  area: Rect;
}

/** Every display, in the coordinates of `playerFrame`. The screen the page knows of, where the host lists none. */
export async function displays(): Promise<HostDisplay[]> {
  count('settingsWindow.displays');
  try {
    const details = await host.getScreenDetails?.();
    if (details?.screens.length) {
      return details.screens.map((s) => ({
        label: s.label,
        width: s.width,
        height: s.height,
        area: { x: s.availLeft, y: s.availTop, width: s.availWidth, height: s.availHeight },
      }));
    }
  } catch {
    /* the one screen below */
  }
  const sc = window.screen as Screen & { availLeft?: number; availTop?: number };
  return [
    {
      label: '',
      width: sc.width,
      height: sc.height,
      area: { x: sc.availLeft ?? 0, y: sc.availTop ?? 0, width: sc.availWidth, height: sc.availHeight },
    },
  ];
}

/**
 * Where a window of ours is on the screen: its frame, title bar included, and whether it is the key
 * window. Null when it is not open.
 *
 * TODO(skathi-api): `<SkWindow>` reports its size (`onresize`) and never its position ("No position
 * getter", its guide), and has no event for a move. This reads the host's own list of pop-outs
 * (`__sk_window_popouts`, which its tests are written against): on macOS the frame in points from the
 * top left of the primary display, on Windows the window's rectangle in physical px, divided here by the player's scale as
 * `getScreenDetails()` does it. A getter and a `move` event on the component would replace it.
 */
export function windowFrame(root: Element | null): { frame: Rect; key: boolean; shown: boolean; child: boolean } | null {
  const node = (root as unknown as { __skId?: number } | null)?.__skId;
  if (node === undefined || typeof host.__sk_window_popouts !== 'function') return null;
  count('settingsWindow.frame');
  try {
    const list = JSON.parse(host.__sk_window_popouts()) as {
      node: number;
      rect: [number, number, number, number] | null;
      foreground: boolean;
      shown: boolean;
      ownedByMain: boolean;
    }[];
    const w = list.find((p) => p.node === node);
    if (!w?.rect) return null;
    const k = IS_WINDOWS ? 1 / appWindow.scaleFactor : 1;
    return {
      // Left, top, right, bottom on both systems.
      frame: { x: w.rect[0] * k, y: w.rect[1] * k, width: (w.rect[2] - w.rect[0]) * k, height: (w.rect[3] - w.rect[1]) * k },
      key: w.foreground,
      shown: w.shown,
      child: w.ownedByMain,
    };
  } catch {
    return null;
  }
}

/**
 * Where the window's content is, from its frame (`windowFrame`) and the content's size.
 *
 * The frame is the window's rectangle: the title bar above the content on both systems, and on
 * Windows also the invisible sizing border, as wide at the left, the right and the bottom (7.3 CSS
 * px at 150 %). Read as "the frame's left and bottom", a window moved by the viewer was kept that
 * much to the left and lower than it stood, and came back there the next time (measured on Windows
 * at the pin 1b22a3a3, KNOWN-ISSUES 62).
 */
export function contentOf(frame: Rect, size: { width: number; height: number }): Rect {
  const border = IS_WINDOWS ? Math.max(0, (frame.width - size.width) / 2) : 0;
  return { x: frame.x + border, y: frame.y + frame.height - size.height - border, width: size.width, height: size.height };
}

/**
 * The window brought to the front, with the keyboard. False where the host has no call for it: the
 * caller then hides the window and shows it, which is when `activate` is read.
 *
 * TODO(skathi-api): `<SkWindow>` has no `focus()`. Hiding and showing it does bring it forward, and on
 * macOS left its picture up to 2 s behind what it holds (measured), so the macOS host does it itself.
 */
export function windowToFront(): boolean {
  count('settingsWindow.front');
  return hostCall(() => optional.ownWindow?.('front') ?? false, false);
}

/**
 * macOS: the window made a child of the window the player has *now*. Skathi makes a floating player
 * that shows on every Space (the mini player) out of another system window and orders the old one
 * out; a child of the old one goes off the screen with it and is not handed over (measured, the pin
 * 1b22a3a3). False where the host has no such call, or no need of one.
 *
 * TODO(skathi-api): to go when Skathi re-attaches `taskbar={false}` windows across that swap.
 */
export function windowRehang(): boolean {
  count('settingsWindow.rehang');
  return hostCall(() => optional.ownWindow?.('rehang') ?? false, false);
}

/** A run's choice of where the settings open (`FPUI_GLASS_SETTINGS=sheet|window`), or null. */
export function forcedSettingsPlace(): 'sheet' | 'window' | null {
  try {
    const v = mpv.glassEnv('FPUI_GLASS_SETTINGS');
    return v === 'sheet' || v === 'window' ? v : null;
  } catch {
    return null;
  }
}
