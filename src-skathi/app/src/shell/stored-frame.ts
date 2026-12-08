// The remembered frame, before the page's first frame (Windows).
import { appWindow } from '$host/native';
import { IS_WINDOWS } from '$host/platform';
import { storedFrame, WINDOW_PREFS_KEY } from '$lib/window-stored';

/**
 * Windows: the window at its remembered frame ("remember size and position") before the page lays out its
 * first frame.
 *
 * The window is on screen from the page's first frame (the host builds it visible: a hidden window draws
 * nothing, and Skathi would show it by itself 10 s later), and the page put it at its remembered frame only once
 * mounted (window-prefs `restoreGeometry`, after the recents, the torrents and the preferences are read). The
 * first 140-175 ms of every start were the page laid out at the default size of sk.config.json, at the default
 * place, then the window jumping to its own frame and everything in it shrinking or growing to fit. This asks
 * for the frame from here, before the page has run: the request reaches the window before the first frame
 * (measured), and `restoreGeometry` later finds the window where it would have put it.
 *
 * The frame is the outer one, in physical px, as `captureGeometry` stores it; Skathi keeps it inside the work
 * area of the monitor nearest to it, so a frame stored on a monitor that is gone comes back on the nearest.
 * macOS keeps the window hidden until `show()`, after `restoreGeometry`: nothing to do there.
 */
export function placeAtStoredFrame(): void {
  if (!IS_WINDOWS) return;
  try {
    const g = storedFrame(localStorage.getItem(WINDOW_PREFS_KEY));
    if (!g) return;
    const k = appWindow.scaleFactor || 1;
    appWindow.setBounds({ x: g.x / k, y: g.y / k, width: g.w / k, height: g.h / k });
  } catch {
    /* no storage, or a host without the call: `restoreGeometry` does it after mount */
  }
}
