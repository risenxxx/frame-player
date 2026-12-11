// The application itself: its version, what the system opens for it, the links it is opened with,
// the menu's actions.
import { call, count } from './calls';
import { signal } from './events';
import { app, appLaunch, appShell, hostCall, optional, runtime } from './native';
import { notYet } from './unavailable';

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
 * Links to the player itself: `frameplayer2://join/<code>`, a room's invitation. Version 1's
 * `frameplayer://` is not declared by this player. macOS: the bundle's Info.plist declares the scheme,
 * the system hands a link to the host as it hands a file (`on_open_urls`), and the host keeps it in a
 * list of its own and sends `link`. Windows: `"protocols"` of sk.config.json, which an installed copy
 * registers for the user at each start (Skathi's `appLaunch`); a link that starts the player is
 * `appLaunch.url`, and one that arrives while it runs is the `launch` event's `url`. A portable copy
 * and a development build register nothing and get none. `connect.ts` feeds both in.
 */
export const linksArrived = signal<string[]>();

/** Links that arrive while the player runs. */
export function onOpenUrl(handler: (urls: string[]) => void): () => void {
  return linksArrived.on(handler);
}
/** The links the process was started with, once on macOS (the host's list is emptied); `null` for none. */
export function launchUrls(): Promise<string[] | null> {
  return call('app.launchUrls', () => {
    const urls = [...(optional.takePendingLinks?.() ?? [])];
    if (appLaunch?.url) urls.push(appLaunch.url);
    return urls.length ? urls : null;
  });
}
/**
 * Feature `magnetLinks`: a `magnet:` link the process was started with (Windows, where version 1 is
 * a candidate for the scheme).
 */
export function takeLaunchMagnet<R = string | null>(): Promise<R> {
  return notYet('magnetLinks', 'app.takeLaunchMagnet');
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
