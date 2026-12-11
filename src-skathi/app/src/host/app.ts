// The application itself: its version, what the system opens for it, the links it is opened with,
// the menu's actions.
import { call, count } from './calls';
import { signal } from './events';
import { app, appLaunch, appShell, hostCall, mpv, optional, runtime } from './native';
import { IS_WINDOWS } from './platform';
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

/** The scheme of a link to the player itself; version 1's `frameplayer://` is never declared by this one. */
const LINK_SCHEME = 'frameplayer2';

/**
 * Links to the player itself: `frameplayer2://join/<code>`, a room's invitation. macOS: the bundle's
 * Info.plist declares the scheme, the system hands a link to the host as it hands a file
 * (`on_open_urls`), and the host keeps it in a list of its own and sends `link`. Windows: an installed
 * copy registers the scheme for the user at its start (`registerLinkScheme`, Skathi's `appLaunch`); a
 * link that starts the player is `appLaunch.url`, and one that arrives while it runs is the `launch`
 * event's `url`. `connect.ts` feeds both in through `linksArrived`.
 *
 * The host's events are connected before the page is mounted, and the page listens later still
 * (`initDeepLinks`): a link that arrives in between waits in `early` and is among `launchUrls`.
 */
const arrived = signal<string[]>();
const early: string[] = [];
let listening = 0;

/** Links from the host, as they come: to the page when it listens, kept for `launchUrls` until then. */
export function linksArrived(urls: readonly string[]): void {
  const links = urls.filter((u) => typeof u === 'string' && u.length > 0);
  if (!links.length) return;
  if (listening > 0) arrived.emit(links);
  else early.push(...links);
}

/** Links that arrive while the player runs. */
export function onOpenUrl(handler: (urls: string[]) => void): () => void {
  listening++;
  const off = arrived.on(handler);
  return () => {
    listening--;
    off();
  };
}
/**
 * The links the process was started with and those that came before the page listened, once (the
 * lists are emptied); `null` for none.
 */
export function launchUrls(): Promise<string[] | null> {
  return call('app.launchUrls', () => {
    const urls = [...early.splice(0), ...(optional.takePendingLinks?.() ?? [])];
    if (appLaunch?.url) urls.push(appLaunch.url);
    return urls.length ? urls : null;
  });
}
/**
 * Windows: the scheme registered for the user, to open this copy. An installed copy only: a
 * portable one would leave the user's registry naming a folder that can be carried away, and a
 * development build would take the links of the installed player. Not in `"protocols"` of
 * sk.config.json for that reason: Skathi registers what is declared there for every packaged copy,
 * a portable one among them. A scheme another application holds is refused, and the refusal is the
 * caller's to ignore. macOS needs none of this: the bundle declares the scheme.
 */
export function registerLinkScheme(): Promise<void> {
  return call('app.registerLinkScheme', () => {
    if (!IS_WINDOWS || !appLaunch) return;
    // The host's own answer for "laid out as a release" (the payload beside the executable), which
    // is what gives a copy its single instance too; `portableState().installed` only means "not
    // portable" and is true of a development build.
    const copy = mpv.diagBuild();
    if (!copy.installed || copy.portable) return;
    appLaunch.registerProtocol(LINK_SCHEME);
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
