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
 * frame itself was right in the first frame on screen, but the page in it was laid out for the default size of
 * sk.config.json, and settled to the window's own 155-215 ms later (measured at 240 Hz: a title, buttons and
 * text a size too large in an 880x580 window, shrinking; a stored size that lays out like the default showed
 * nothing). This asks for the frame from here, before the page has run: Skathi applies a window request made
 * while the boot script runs before it reveals the window, so the page's first layout is at the remembered size
 * (measured: no frame differs from the settled one; about 5 ms more to the first frame), and `restoreGeometry`
 * later finds the window where it would have put it.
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
