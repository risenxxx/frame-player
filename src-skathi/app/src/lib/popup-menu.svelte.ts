/// Whether the context menu opens in windows of its own (`PopupContextMenu`) or inside the player's
/// window (`ContextMenu`).
///
/// **On by default on macOS, off on Windows** (`DEFAULT_ON`, the one line to change when it has been
/// tested there: the engine's popups on Windows were not run with this menu). The viewer's switch is
/// the stored key `fp.popupMenu`, with no control in the settings yet: "0" keeps the menu inside the
/// window (the kill switch), "1" asks for the windows where they are not the default. For a run the
/// developer switch FPUI_GLASS_MENU (dev/menu-drive.ts) stands over both. Whatever is said, the menu
/// stays inside the window where the host cannot open a window for it (`canPopupMenu`), and on Windows
/// over a player that floats (`popupMenuOver`).
import { canPopupMenu } from '$host/popup-menu';
import { IS_WINDOWS } from '$host/platform';

import { IS_MAC } from './platform';

const KEY = 'fp.popupMenu';
const DEFAULT_ON = IS_MAC;

function stored(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    return v === '1' ? true : v === '0' ? false : DEFAULT_ON;
  } catch {
    return DEFAULT_ON;
  }
}

class PopupMenu {
  /// What the viewer (or a run) asked for.
  wanted = $state(stored());
  /// What is in force.
  get on(): boolean {
    return this.wanted && canPopupMenu();
  }
}

export const popupMenu = new PopupMenu();

/**
 * Whether this opening is in windows of its own, the player floating (always on top, or the mini
 * player, which is topmost on Windows) or not.
 *
 * Windows: an engine popup is an owned window without the topmost style, and a topmost owner stays
 * above it, so the part of the menu over the player is not seen (measured at the pin 1b22a3a3 with
 * `win:top` and the mini player, KNOWN-ISSUES 61). There the menu stays inside the window.
 * TODO(skathi-api): to go when a popup takes its owner's topmost level.
 */
export function popupMenuOver(floating: boolean): boolean {
  return popupMenu.on && !(IS_WINDOWS && floating);
}

/** The viewer's choice, kept. */
export function setPopupMenu(on: boolean): void {
  popupMenu.wanted = on;
  try {
    // Only a choice against the default is kept, so the default can change under those who made none.
    if (on === DEFAULT_ON) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* storage refused: the choice lasts for this run */
  }
}

/** A run's choice (the developer switch): nothing is stored. */
export function setPopupMenuForced(on: boolean): void {
  popupMenu.wanted = on;
}
