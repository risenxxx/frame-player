// libmpv, as the page drives it: options and observed properties at `init`, commands, properties
// read and written in one of four formats, and mpv's events.
//
// There is no `node` format here on purpose. The page reads a list through its sub-properties
// (`track-list/N/...`) and observes its count; the rules that grew around that
// (`docs/rules/mpv-playback.md`: mirrors go stale and are resynced, toggles are `cycle`) hold
// whatever carries the calls.
import { call } from './calls';
import { signal } from './events';
import { MpvGate } from './mpv-gate';
import { mpv } from './native';
import { notYet } from './unavailable';

export type MpvFormat = 'string' | 'flag' | 'int64' | 'double';
export type MpvFormatToType = { string: string; flag: boolean; int64: number; double: number };
export type MpvValue = string | boolean | number;

/** `[name, format]`, or `[name, format, 'none']` for a property that has no value at times. */
export type MpvObservableProperty = readonly [string, MpvFormat] | readonly [string, MpvFormat, 'none'];
export type MpvPropertyData<T extends MpvObservableProperty> = T extends readonly [string, infer F extends MpvFormat, 'none']
  ? MpvFormatToType[F] | null
  : T extends readonly [string, infer F extends MpvFormat]
    ? MpvFormatToType[F]
    : never;

export interface MpvConfig {
  initialOptions?: Record<string, MpvValue>;
  observedProperties?: readonly MpvObservableProperty[];
}

export interface MpvPropertyChangeEvent<TName extends string = string, TValue = MpvValue | null> {
  event: 'property-change';
  name: TName;
  data: TValue;
  id: number;
}
export type MpvEventFromProperties<T extends MpvObservableProperty> = T extends readonly [infer TName extends string, ...unknown[]]
  ? MpvPropertyChangeEvent<TName, MpvPropertyData<T>>
  : never;

export interface MpvEndFileEvent {
  event: 'end-file';
  reason: 'eof' | 'stop' | 'quit' | 'error' | 'redirect' | 'unknown';
  error: number;
}
export interface MpvClientMessageEvent {
  event: 'client-message';
  args: string[];
}
export interface MpvLogMessageEvent {
  event: 'log-message';
  prefix: string;
  level: string;
  text: string;
}
type Plain =
  | 'shutdown'
  | 'start-file'
  | 'file-loaded'
  | 'idle'
  | 'tick'
  | 'video-reconfig'
  | 'audio-reconfig'
  | 'seek'
  | 'playback-restart'
  | 'queue-overflow';
export type MpvEvent =
  | { event: Plain }
  | MpvEndFileEvent
  | MpvClientMessageEvent
  | MpvLogMessageEvent
  | MpvPropertyChangeEvent;

/** mpv's events as the host hands them over; `connectHostEvents` feeds it. */
export const mpvEvents = signal<MpvEvent>();

/**
 * One of mpv's render calls has run long (`render_watch.rs`): a number is when it began, in
 * `Date.now()` terms, sent once it has run past 300 ms; 0 is "it has returned". A shader compiling
 * (the upscaler's first run, a pass list rebuilt for a new size) is the case it is there for: the
 * picture stands still while the core answers and the position moves.
 */
export const renderBusy = signal<number>();

export function onRenderBusy(handler: (since: number) => void): () => void {
  return renderBusy.on(handler);
}

// Properties somebody other than the page's mirrors wants observed (the glass bar reads the
// picture's margins): mpv takes its whole list once, at `init`.
const alsoObserved: [string, MpvFormat][] = [];
export function alsoObserve(properties: readonly (readonly [string, MpvFormat])[]): void {
  for (const [name, format] of properties) alsoObserved.push([name, format]);
}

// mpv is created on the first open, not at start; until then the calls below go through the gate
// (`mpv-gate.ts` says what becomes of each kind).
const gate = new MpvGate();

/** The commands that open something to play, and so create mpv when it is not there yet. */
const OPENS = new Set(['loadfile', 'loadlist']);

/** What creates mpv when something is opened before it exists: the page's `startPlayer`. */
export function createOnOpen(create: () => Promise<unknown>): void {
  gate.creator(create);
}

export async function init(config: MpvConfig = {}): Promise<void> {
  await call('mpv.init', () => {
    // One entry per name, at the place of its first mention and with the format of its last.
    const observed = Object.entries(Object.fromEntries((config.observedProperties ?? []).map(([name, format]) => [name, format])));
    mpv.init(Object.entries(config.initialOptions ?? {}), [...observed, ...alsoObserved]);
  });
  gate.opened();
}

export function destroy(): Promise<void> {
  gate.closed();
  return call('mpv.destroy', () => mpv.destroy());
}

export async function command(name: string, args: MpvValue[] = []): Promise<void> {
  if (!gate.up) {
    // `set` is a property write by another name (the settings sheet writes through it).
    if (name === 'set' && args.length === 2) {
      gate.hold(String(args[0]), () => void command(name, args).catch(() => {}));
      return;
    }
    if (!OPENS.has(name)) return;
    // Still not up after this (creation failed): the call below is refused by the host, and the
    // open fails the way an open into a broken mpv always has.
    await gate.create();
  }
  return call('mpv.command', () => mpv.command(name, args));
}

export async function setProperty(name: string, value: MpvValue): Promise<void> {
  if (!gate.up) {
    gate.hold(name, () => void setProperty(name, value).catch(() => {}));
    return;
  }
  return call('mpv.setProperty', () => mpv.setProperty(name, value));
}

export function getProperty<T extends MpvFormat>(name: string, format: T): Promise<MpvFormatToType[T] | null>;
export function getProperty<R>(name: string, format: MpvFormat): Promise<R>;
export function getProperty(name: string, format: MpvFormat): Promise<unknown> {
  // Refused without crossing into the host, with the host's own words for it: before mpv exists
  // there is nothing to read, and every reader has its fallback for a refusal.
  if (!gate.up) return Promise.reject('mpv is not initialized');
  return call('mpv.getProperty', () => mpv.getProperty(name, format));
}

/** Every event of mpv's. Nothing is kept for a late subscriber: what came before it is gone. */
export function listenEvents(handler: (event: MpvEvent) => void): () => void {
  return mpvEvents.on(handler);
}

/** The changes of these properties, out of the same stream. */
export function observeProperties<T extends readonly MpvObservableProperty[]>(
  properties: T,
  handler: (event: MpvEventFromProperties<T[number]>) => void,
): () => void {
  const names = properties.map((p) => p[0]);
  return mpvEvents.on((event) => {
    if (event.event === 'property-change' && names.includes(event.name)) handler(event as MpvEventFromProperties<T[number]>);
  });
}

/** Zoom and pan in one frame (`zoompan.lua`'s script message, sent by the host). */
export async function zoomPan(to: { z: number; x: number; y: number }): Promise<void> {
  // A command into a script mpv has not loaded yet: nothing to move before there is a picture.
  if (!gate.up) return;
  return call('mpv.zoomPan', () => mpv.zoomPan(Number(to.z) || 0, Number(to.x) || 0, Number(to.y) || 0));
}

/** The viewer's `mpv.conf` in the data folder: where it is and what it sets. */
export function userMpvConf(): Promise<{ path: string; options: [string, string][] }> {
  return call('mpv.userConf', () => mpv.userMpvConf());
}

/** One key of that file set, or taken out with `null`. */
export function mpvConfSet(entry: { key: string; value: MpvValue | null }): Promise<void> {
  return call('mpv.confSet', () => mpv.mpvConfSet(entry.key, entry.value == null ? null : String(entry.value)));
}

export function mpvShaderCacheDir(): Promise<string> {
  return call('mpv.shaderCacheDir', () => mpv.mpvShaderCacheDir());
}

/**
 * mpv's `log-file` for this session: `logs/mpv.log` in the cache folder, created, with last
 * session's file kept beside it as `mpv.prev.log`. The issue report reads its tail.
 */
export function mpvLogPath(): Promise<string> {
  return call('mpv.logPath', () => mpv.mpvLogPath());
}

/** Feature `nativeVideoWindow`: there is no window handle to give mpv. */
export function mpvWid<R = number | null>(): Promise<R> {
  return notYet('nativeVideoWindow', 'mpv.wid');
}

/** Feature `libmpvLoadError`: no failure to report. */
export function libmpvLoadError<R = null>(): Promise<R> {
  return notYet('libmpvLoadError', 'mpv.loadError');
}
