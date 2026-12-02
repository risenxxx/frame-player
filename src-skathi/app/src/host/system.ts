// What the page asks of the system around the player: its accent colour, and what is not ported (the
// shell registration, a portable copy, the display's HDR state, the default audio device, yt-dlp, the
// macOS menu).
import { count } from './calls';
import { signal } from './events';
import { mpv } from './native';
import { FEATURES, neverReports, notYet } from './unavailable';

/**
 * The system's accent colour, `#rrggbb` (macOS: NSColor.controlAccentColor; Windows: UISettings), or
 * null where the host has no answer. Answered at once: the first paint needs it.
 */
export function systemAccent(): string | null {
  count('system.systemAccent');
  try {
    return mpv.systemAccent();
  } catch {
    // A host without the call, or a system that did not answer: no such choice.
    return null;
  }
}
/** The system's accent was changed, to this. */
export const systemAccentChanged = signal<string>();

/** Feature `shellHandler`: not registered. */
export function shellHandlerState<R = boolean>(): Promise<R> {
  return notYet('shellHandler', 'system.shellHandlerState', false);
}
export function shellHandlerSet<R = void>(_arg: { on: boolean }): Promise<R> {
  return notYet('shellHandler', 'system.shellHandlerSet');
}

/** Feature `portable`: an installed copy. */
export function portableState<R>(): Promise<R> {
  return notYet('portable', 'system.portableState', { portable: false });
}

/** Feature `hdrStatus`: a display that cannot do HDR. */
export function hdrStatus<R = { supported: boolean; enabled: boolean }>(): Promise<R> {
  return notYet('hdrStatus', 'system.hdrStatus', { supported: false, enabled: false });
}

/** Feature `audioOutput`. */
export function audioOutputDefault<R>(): Promise<R> {
  return notYet('audioOutput', 'system.audioOutputDefault');
}
/** Feature `audioOutput`: the default device changed. */
export function onAudioOutput<D>(_handler: (device: D | null) => void): () => void {
  return neverReports('audioOutput');
}

/** Whether yt-dlp can be installed or updated from here. */
export const managesYtdlp = !('ytdlp' in FEATURES);

/** Feature `ytdlp`. */
export function ytdlpStatus<R>(): Promise<R> {
  return notYet('ytdlp', 'system.ytdlpStatus');
}
/** Feature `ytdlp`: the version installed. */
export function ytdlpInstall<R = string>(): Promise<R> {
  return notYet('ytdlp', 'system.ytdlpInstall');
}
export function ytdlpUpdate<R = string>(): Promise<R> {
  return notYet('ytdlp', 'system.ytdlpUpdate');
}
/** Feature `ytdlp`: the download's progress, percent. */
export function onYtdlpProgress(_handler: (percent: number) => void): () => void {
  return neverReports('ytdlp');
}

/** Feature `webTitles`. */
export function oembedTitle<R = string | null>(_arg: { url: string }): Promise<R> {
  return notYet('webTitles', 'system.oembedTitle');
}

/** Feature `appMenu`: the macOS menu in the interface's language. */
export function setMenuLocale<R = void>(_arg: { locale: string }): Promise<R> {
  return notYet('appMenu', 'system.setMenuLocale');
}
