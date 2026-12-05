// Menus in windows of their own: Skathi's context-menu popups (`SkContextMenu`'s machinery, taken below
// its components so that a level's markup is the page's own). A level is an element of the page that
// Skathi paints in a borderless window which belongs to the player's: it may pass the player's edges,
// it never takes the keyboard from it, and Skathi places it (at a point, under an element, beside the
// row that opened it), flipping and clamping to the work area of the screen it is on.
import { contextMenuRenderer, type SkMenuAim, type SkMenuBackdrop } from '@skathi-native/runtime';

import { count } from './calls';
import { hostCall, optional } from './native';

/** What is behind a level's page: the system's blur material, nothing, or a fill of the system's. */
export type PopupBackdrop = Extract<SkMenuBackdrop, 'acrylic' | 'transparent' | 'none'>;

/** One level of a menu: the top one, or a submenu. */
export interface PopupLevel {
  /** The top level at that point of the player's window (CSS px), hung from `anchor`'s window. */
  openAt(anchor: Element, x: number, y: number): void;
  /** The top level under an element (above it when it does not fit under). */
  openUnder(anchor: Element): void;
  /** A submenu beside the row that opens it; `keyboard`: its first row is made the active one. */
  openBeside(trigger: Element, keyboard: boolean): void;
  close(): void;
  /** The element Skathi paints as this level, once it is rendered (null when it leaves). */
  attach(root: HTMLElement | null): void;
}

let closedAt = -Infinity;

/**
 * A run's view of the levels (dev/menu-drive.ts `trace`): told each step of a level's life as it
 * happens. Null in a viewer's run, where nothing is said.
 */
export const popupTrace: { sink: ((line: string) => void) | null } = { sink: null };

/**
 * How a crossed row decides about an open submenu (Skathi's `aim`, argon-chat/skathi#252): `motion` holds it only
 * while the pointer moves toward it, and gives a held pointer that rests on another row that row after 75 ms (what
 * the page did itself through the engine's aim hook before the pin `9d8757e3`: KNOWN-ISSUES 87); `wedge` is the
 * engine's default, a fixed zone with no time in it. A level asks when it opens; a submenu takes its parent's.
 */
export type PopupAim = Extract<SkMenuAim, 'motion' | 'wedge'>;

/**
 * The submenu's aim, for a run (dev/menu-drive.ts, FPUI_GLASS_MENU_AIM): `trace` has Skathi draw the pointer's path
 * and, under the wedge, the zone it holds a submenu open in, in the owner level; `policy` is the aim above.
 */
export const popupAim: { trace: boolean; policy: PopupAim } = { trace: false, policy: 'motion' };

/**
 * How long ago a level last closed, in ms. Its window is a child of the player's and is taken away
 * after it closes; until it is, a change of the player's window to Skathi's panel or back (always on
 * top over other apps' Spaces, the mini player) holds the main thread for about half a second
 * (macOS, measured: the screen stood still for 400-550 ms after "Mini player" in the menu).
 */
export function popupClosedAgo(): number {
  return performance.now() - closedAt;
}

/** Whether this host can open a window for a menu at all. */
export function canPopupMenu(): boolean {
  return typeof (globalThis as Record<string, unknown>).__sk_context_menu_open === 'function';
}

/**
 * A level. `shown` is told when the level opens and when it closes, by whoever closes it: the
 * page, a press outside every level, Escape, the player's window losing its place in front.
 */
export function popupLevel(backdrop: () => PopupBackdrop, shown: (open: boolean) => void, name = 'top'): PopupLevel {
  // Since Skathi fcc2a198 a level's look is an object (backdrop, corner, shadow); the corner and the
  // shadow stay Skathi's defaults (the system's round corner, a shadow), as before the change.
  const level = contextMenuRenderer.createContextMenu<undefined>(
    () => ({ backdrop: backdrop() }),
    (open) => {
      if (!open) closedAt = performance.now();
      popupTrace.sink?.(`${name} ${open ? 'shown' : 'gone'}`);
      shown(open);
    },
    () => popupAim.trace,
    undefined,
    () => popupAim.policy,
  );
  return {
    openAt(anchor, x, y) {
      count('menu.openAt');
      // The renderer takes a right click's event: its target is what the menu hangs from, its
      // client point where the menu's corner goes.
      level.open({ button: 2, currentTarget: anchor, target: anchor, clientX: x, clientY: y, preventDefault() {} } as unknown as MouseEvent);
    },
    openUnder(anchor) {
      count('menu.openUnder');
      level.open(anchor);
    },
    openBeside(trigger, keyboard) {
      count('menu.openBeside');
      popupTrace.sink?.(`${name} openBeside${keyboard ? ' keyboard' : ''}`);
      level.openSubmenu(trigger, keyboard);
    },
    close() {
      count('menu.close');
      level.close();
    },
    attach(root) {
      popupTrace.sink?.(`${name} attach ${root ? 'element' : 'none'}`);
      level.attach(root);
    },
  };
}

/**
 * Marks `trigger` as the row that opens a submenu: Skathi then opens it on a hover that rests on the
 * row, on the right arrow and on Enter, and keeps it open while the pointer travels to it. Returns
 * the undoing.
 */
export function popupSubmenuTrigger(trigger: HTMLElement, open: (keyboard: boolean) => void): () => void {
  return contextMenuRenderer.bindSubmenu(trigger, open);
}

/**
 * The system's material behind every open level, shown or hidden. The engine takes a window's backdrop
 * when it makes it and has no call to change it, so the levels that go see-through while a picture
 * slider is dragged ask the host (macOS: the blur view of each popup window; elsewhere nothing
 * happens, and the material stays).
 */
export function popupMaterialShown(shown: boolean): void {
  count('menu.material');
  hostCall(() => optional.popupMaterial?.(shown), undefined);
}
