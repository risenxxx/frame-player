// Menus in windows of their own: Skathi's context-menu popups (`SkContextMenu`'s machinery, taken below
// its components so that a level's markup is the page's own). A level is an element of the page that
// Skathi paints in a borderless window which belongs to the player's: it may pass the player's edges,
// it never takes the keyboard from it, and Skathi places it (at a point, under an element, beside the
// row that opened it), flipping and clamping to the work area of the screen it is on.
import { contextMenuRenderer, type SkMenuBackdrop } from '@skathi-native/runtime';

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

/** Whether this host can open a window for a menu at all. */
export function canPopupMenu(): boolean {
  return typeof (globalThis as Record<string, unknown>).__sk_context_menu_open === 'function';
}

/**
 * A level. `shown` is told when the level opens and when it closes, by whoever closes it: the
 * page, a press outside every level, Escape, the player's window losing its place in front.
 */
export function popupLevel(backdrop: () => PopupBackdrop, shown: (open: boolean) => void): PopupLevel {
  const level = contextMenuRenderer.createContextMenu<undefined>(backdrop, (open) => shown(open));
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
      level.openSubmenu(trigger, keyboard);
    },
    close() {
      count('menu.close');
      level.close();
    },
    attach(root) {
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
