/**
 * Which part of the home screen is up, and what the viewer chose of it: the layout and the tab.
 * State alone, so that the surface stack (overlays.svelte.ts) can unwind it on Escape.
 */

import { asLayout, asTab, type HomeLayout, type HomeTab } from './home-layout';

/// Keys of their own: `frameplayer.home`, beta.63's switch of a large card, means nothing any more.
const LAYOUT_KEY = 'frameplayer.homeLayout';
const TAB_KEY = 'frameplayer.homeTab';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not critical: the choice simply will not survive a restart
  }
}

class Home {
  /// Every card instead of one row of them.
  all = $state(false);
  searching = $state(false);
  query = $state('');
  /// The key of the series whose episodes are listed over the screen.
  series = $state<string | null>(null);
  /// Files are being dragged over the window.
  dragging = $state(false);
  layout = $state<HomeLayout>(asLayout(read(LAYOUT_KEY)));
  /// The tab of the centred layout, as it was last chosen: it may have nothing to show (`tabIn`).
  tab = $state<HomeTab>(asTab(read(TAB_KEY)));
}

export const home = new Home();

export function setHomeLayout(layout: HomeLayout) {
  home.layout = layout;
  write(LAYOUT_KEY, layout);
}

export function setHomeTab(tab: HomeTab) {
  home.tab = tab;
  write(TAB_KEY, tab);
}

/** Back to what the screen opens on. */
export function resetHome() {
  home.all = false;
  home.searching = false;
  home.query = '';
  home.series = null;
}

export function endSearch() {
  home.searching = false;
  home.query = '';
}

/** Escape: the innermost part of the screen goes. False when there is none. */
export function unwindHome(): boolean {
  if (home.series !== null) home.series = null;
  else if (home.searching) endSearch();
  else if (home.all) home.all = false;
  else return false;
  return true;
}
