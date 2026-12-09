// What the page asks of the system around the player: its accent colour, whether its display is in HDR,
// a portable copy and its registration for the file types, and what is not ported (the default audio
// device, yt-dlp, the macOS menu).
import { count } from './calls';
import { signal } from './events';
import { mpv, optional } from './native';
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

/**
 * How many of the file types open this copy now: `all`, `some` (a registration that went part of the
 * way, or another copy that took part of it since) or `none`. `none` where the host has no answer (macOS).
 */
export type HandlerState = 'all' | 'some' | 'none';
const handlerState = (v: unknown): HandlerState => (v === 'all' || v === 'some' ? v : 'none');

/** Windows: the file types' state for this copy, read from the registry. */
export async function shellHandlerState(): Promise<HandlerState> {
  count('system.shellHandlerState');
  return handlerState(await optional.shellHandlerState?.());
}
/** Windows, a portable copy only: register it for the file types, or take that back; the state afterwards. Throws the host's refusal. */
export async function shellHandlerSet(arg: { on: boolean }): Promise<HandlerState> {
  count('system.shellHandlerSet');
  if (!optional.shellHandlerSet) throw new Error('no shell registration on this host');
  return handlerState(await optional.shellHandlerSet(arg.on));
}

/** Whether this is a portable copy (Windows) and where its state is. An installed copy where the host has no answer (macOS). */
export async function portableState(): Promise<{ portable: boolean; installed: boolean; location: string }> {
  count('system.portableState');
  const st = optional.portableState?.();
  return { portable: st?.portable === true, installed: st?.installed !== false, location: typeof st?.location === 'string' ? st.location : '' };
}

/**
 * Whether the display under the window can show HDR and whether it does now (Windows: DisplayConfig's colour mode;
 * macOS: the screen's EDR headroom). Null when the call failed or the host lacks it: not knowing is not a display
 * that switched to SDR, which the settings would announce.
 */
export async function hdrStatus(): Promise<{ supported: boolean; enabled: boolean } | null> {
  count('system.hdrStatus');
  try {
    const st = await mpv.hdrStatus();
    return st ? { supported: !!st.supported, enabled: !!st.enabled } : null;
  } catch {
    return null;
  }
}

/**
 * What the graphics driver of the adapter the picture is drawn on can do to video by itself (Windows: the vendor
 * extensions of the D3D11 video processor, which mpv's `d3d11vpp` filter switches on): RTX Video Super Resolution,
 * RTX Video HDR, Intel Video Super Resolution; macOS: VideoToolbox's super resolution, `apple`). A capability of the card and its driver, not of the display. All
 * false where the host has none or the call failed: nothing is offered that may not be there.
 */
export async function systemUpscalers(): Promise<{
  rtx: boolean;
  rtxHdr: boolean;
  intel: boolean;
  apple: boolean;
  appleMax: { w: number; h: number } | null;
}> {
  count('system.systemUpscalers');
  try {
    const caps = await mpv.systemUpscalers();
    const max = caps?.appleMax;
    const appleMax = max && max.w > 0 && max.h > 0 ? { w: max.w, h: max.h } : null;
    return { rtx: !!caps?.rtx, rtxHdr: !!caps?.rtxHdr, intel: !!caps?.intel, apple: !!caps?.apple && !!appleMax, appleMax };
  } catch {
    return { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };
  }
}

/**
 * Whether the NVIDIA driver is applying its video upscaler and its SDR-to-HDR conversion right now, found by
 * processing a test frame with and without each (the driver accepts the request either way, and does nothing while
 * "RTX Video Enhancements" is off in the NVIDIA app). Null for what could not be told, which is everything on a host
 * without the probe: not knowing is not "switched off", and the page says nothing then. `rtxHdrPeak`: the peak in nits
 * the conversion is set to in the NVIDIA app (its "Peak brightness"), null where the host could not read one.
 */
export async function systemUpscalersActive(): Promise<{ rtx: boolean | null; rtxHdr: boolean | null; rtxHdrPeak: number | null }> {
  count('system.systemUpscalersActive');
  const known = (v: unknown) => (typeof v === 'boolean' ? v : null);
  const nits = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  try {
    const st = await mpv.systemUpscalersActive?.();
    return { rtx: known(st?.rtx), rtxHdr: known(st?.rtxHdr), rtxHdrPeak: nits(st?.rtxHdrPeak) };
  } catch {
    return { rtx: null, rtxHdr: null, rtxHdrPeak: null };
  }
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
