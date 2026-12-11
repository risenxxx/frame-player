// The application itself: its version, what the system opens for it, the links it is opened with,
// the menu's actions.
import { call, count } from './calls';
import { signal } from './events';
import { app, appShell, hostCall, optional, runtime } from './native';
import { neverReports, notYet } from './unavailable';

/**
 * The version the page shows and reports: the payload's own (Skathi's `app.getVersion()`). A build
 * writes its one number there, `FP_VERSION` (`scripts/payload-version.mjs`), the same one the package
 * is then given (`vpk pack -v`); without the variable it is `"version"` of `sk.config.json`.
 */
export function getVersion(): Promise<string> {
  return call('app.version', () => app.getVersion());
}

/**
 * The version of what draws the page, for the settings' "about" line: Skathi's own
 * (`runtime.version`). The name is version 1's, whose page is drawn by a web view.
 */
export function webviewVersion(): Promise<string | null> {
  return call('app.webviewVersion', () => runtime.version);
}

/**
 * A link in the system's browser, or whatever the system has for its scheme (`ms-settings:` on
 * Windows): Skathi's `appShell.openExternal`. It ends once the system has taken the link, and
 * refuses a `file:` URL, which is a path's business (`revealItemInDir`).
 */
export function openUrl(url: string): Promise<void> {
  return call('app.openUrl', () => appShell.openExternal(String(url ?? '')));
}

/**
 * A file shown in its folder, selected: Finder or Explorer, through Skathi's
 * `appShell.showItemInFolder`. The path is absolute; one that is not there any more is refused.
 */
export function revealItemInDir(path: string): Promise<void> {
  return call('app.revealItemInDir', () => appShell.showItemInFolder(String(path ?? '')));
}

/**
 * The player quits and starts again: the host's own (`relaunch.rs`), since Skathi's `app.restart`
 * refuses in an embedded host. What the page must have on disk before the next start is written
 * before this is called; a host without the call refuses.
 */
export function restartApp(): Promise<void> {
  return call('app.restart', () => {
    if (!optional.restart) throw 'this host cannot restart';
    optional.restart();
  });
}

// Feature `deepLinks`. TODO(skathi-api): `appLaunch` (`registerProtocol`, `url`, its `launch` event),
// which is Windows' alone so far (on macOS a link that opens the app is not delivered), and which an
// embedder gets only with `Builder::desktop_launch(true)` and `"singleInstance"`: a second launch
// then ends in the first. Planned (README, "Skathi's own APIs"): a single instance, after the beta
// work in progress; the macOS half waits for argon-chat/skathi#191.

/** The scheme registered for this copy (Windows does it at run time). */
export function registerScheme(_scheme: string): Promise<void> {
  return notYet('deepLinks', 'app.registerScheme');
}
/** Links that arrive while the player runs. */
export function onOpenUrl(_handler: (urls: string[]) => void): () => void {
  return neverReports('deepLinks');
}
/** The links the process was started with. */
export function launchUrls(): Promise<string[] | null> {
  return notYet('deepLinks', 'app.launchUrls');
}
/** A magnet link the process was started with (Windows). */
export function takeLaunchMagnet<R = string | null>(): Promise<R> {
  return notYet('deepLinks', 'app.takeLaunchMagnet');
}

/**
 * An action of the system's menu or window buttons, by its name. Feature `appMenu` is partial: the
 * host feeds this with `fullscreen` (the green button and AppKit's menu item on macOS) and `settings`
 * (the app menu's "Settings…" and its Cmd+comma, macOS).
 */
export const menuActions = signal<string>();
export function onMenuAction(handler: (action: string) => void): () => void {
  return menuActions.on(handler);
}

/**
 * macOS: "Settings…" with Cmd+comma in the app's menu, titled in this language (`app_menu.rs` holds
 * the three titles). True once the item is there; while it is, the chord is the menu's and the page
 * lets it go (`input.svelte.ts`). False on a host without the call (Windows, which has no menu bar)
 * and while the menu bar is not built yet.
 */
export function setAppMenuLanguage(lang: string): boolean {
  count('app.menuLanguage');
  return hostCall(() => optional.appMenu?.(lang) ?? false, false);
}
