/**
 * What the native menu bar asks for (`frameplayer://menu`, macOS — the items
 * are built in `macos_menu.rs`), answered with the same verbs the buttons and
 * the hotkeys use. Out of the page's script: it is a table from an item's id to
 * a call, and nothing in it is the page's.
 */

import { revealItemInDir, setAppMenuLanguage } from '$host/app';
import { toggleFullscreen } from './chrome.svelte';
import { openFileDialog, openLinkDialog } from './open.svelte';
import { openSettings, toggleInfo } from './overlays.svelte';
import { onboarding } from './onboarding.svelte';
import { isNetworkSource, jumpChapter, player } from './player.svelte';
import {
  fitWindowToVideo,
  setWindowFit,
  toggleMini,
  toggleWindowPref,
  windowFit,
} from './window-prefs.svelte';

export function runMenuAction(id: string) {
  switch (id) {
    // Not over onboarding, as the chord never was there (input.svelte.ts).
    case 'settings': if (!onboarding.active) openSettings(); break;
    case 'open': void openFileDialog(); break;
    case 'open_link': void openLinkDialog(); break;
    case 'info': toggleInfo(player.hasFile); break;
    case 'mini': void toggleMini(); break;
    case 'chapter_prev': jumpChapter(-1); break;
    case 'chapter_next': jumpChapter(1); break;
    case 'reveal':
      if (player.filePath && !isNetworkSource(player.filePath)) {
        void revealItemInDir(player.filePath);
      }
      break;
    case 'fullscreen': void toggleFullscreen(); break;
    case 'win_remember': toggleWindowPref('remember'); break;
    // Two check marks over one choice of three (`WindowFit`): each one
    // unticked goes back to the middle of the three, or to nothing.
    case 'win_fit': setWindowFit(windowFit() === 'free' ? 'shape' : 'free'); break;
    case 'win_video_size': setWindowFit(windowFit() === 'size' ? 'shape' : 'size'); break;
    case 'win_ontop': toggleWindowPref('alwaysOnTop'); break;
    case 'win_snap': toggleWindowPref('snapMini'); break;
    case 'win_size_50': void fitWindowToVideo(0.5); break;
    case 'win_size_100': void fitWindowToVideo(1); break;
    case 'win_size_200': void fitWindowToVideo(2); break;
  }
}

/// Whether the host's app menu carries "Settings…" with Cmd+comma (macOS). While it does the chord
/// is the menu's: the page lets it go, and the item's one call is the one opening (input.svelte.ts).
let menuHasSettings = false;
export function menuTakesSettings(): boolean {
  return menuHasSettings;
}

/// The item put in, or retitled, in `lang`. The menu bar is built by the engine as the app starts and
/// may not be there at the page's first call: asked again a few times, 300 ms apart.
export function syncAppMenu(lang: string, tries = 10) {
  if (setAppMenuLanguage(lang)) menuHasSettings = true;
  else if (tries > 1 && !menuHasSettings) setTimeout(() => syncAppMenu(lang, tries - 1), 300);
}
