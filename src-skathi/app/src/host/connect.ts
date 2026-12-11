// The host's own events into the subscriptions the page and the shell hold. Called once, at start
// (`shell/start.ts`), in two parts that keep the order the registrations have always had.
import { linksArrived, menuActions } from './app';
import { signal } from './events';
import { fileArrived, fileLaunched } from './files';
import { mpvEvents, renderBusy, type MpvEvent } from './mpv';
import { appLaunch, mpv, optional } from './native';
import { remoteCommands, type RemoteCommand } from './now-playing';
import { systemAccentChanged } from './system';
import { windowResizing } from './window';

/**
 * macOS, fullscreen without a Space: the host shows the title bar while the pointer is at the top edge
 * (fullscreen.m, "The title bar"), also above the window, in the strip beside a camera housing, where
 * the page sees no pointer. `true` while the bar is there.
 */
export const titleBarAtTop = signal<boolean>();
/** Windows: subtitles or the OSD reach above the overlay band, so the overlay takes the whole video. */
export const overlayFull = signal<boolean>();
/** macOS, FPUI_OVL_BAND=auto: the fraction of the window's height the overlay band should take. */
export const overlayBand = signal<number>();

export function connectHostEvents(): void {
  mpv.on('event', (payload) => mpvEvents.emit(payload as unknown as MpvEvent));
  // A render call that runs long, and its end (render_watch.rs).
  mpv.on('render-busy', (p) => renderBusy.emit(p?.done ? 0 : Number(p?.since ?? 0)));
  // Now Playing's commands (media keys, Control Center, AirPods).
  mpv.on('remote', (command) => remoteCommands.emit(command as RemoteCommand));
  // macOS: the green button and AppKit's menu item (fullscreen.rs), handed to the page's own command so
  // every way into fullscreen takes one path.
  mpv.on('fullscreen', () => menuActions.emit('fullscreen'));
  // macOS: the app menu's "Settings…" and its Cmd+comma (app_menu.rs), to the page's one way in.
  mpv.on('menu', (p) => menuActions.emit(String(p?.id ?? '')));
  mpv.on('topbar', (payload) => titleBarAtTop.emit(!!payload?.on));
  // macOS: a live resize by the pointer (live_resize.rs), which hides the bars for its length.
  mpv.on('resizing', (p) => windowResizing.emit(!!p?.on));
  // The system's accent colour (accent.rs on either system).
  mpv.on('accent', (p) => systemAccentChanged.emit(String(p?.color ?? '')));
  // macOS: files from Finder, Open With or the Dock while running, in the host's list (app.rs).
  mpv.on('open', () => fileArrived.emit());
  // Windows: a second launch handed to this instance (`"singleInstance"`), a file from Explorer
  // among them. macOS sends none: the host takes the system's files itself (above).
  // A link to the player (`frameplayer2://`) rides the same event, as its `url`.
  appLaunch?.addEventListener('launch', (e) => {
    const launch = e as Event & { paths?: readonly string[]; url?: string | null };
    fileLaunched(launch.paths ?? []);
    if (launch.url) linksArrived.emit([launch.url]);
  });
  // macOS: a link to the player the system handed the host while running (app.rs), in its list.
  mpv.on('link', () => {
    const urls = optional.takePendingLinks?.() ?? [];
    if (urls.length) linksArrived.emit(urls);
  });
}

export function connectOverlayEvents(): void {
  mpv.on('overlay', (payload) => overlayFull.emit(!!payload?.full));
  mpv.on('band', (p) => overlayBand.emit(Number(p?.f ?? 1)));
}
