// The host's own modules, and the one file that imports them. `native:mpv` and `native:cast` are
// defined in Rust (`src-skathi/src/{macos,windows}/app.rs`, `cast_module.rs`) and typed in
// `native-modules.d.ts`; the window and dropped files come from Skathi's own `skathi:app` (the same
// objects under `@skathi-native/runtime` are its deprecated spelling). Everything else under
// `host/` goes through what this file exports, and the page goes through those typed modules:
// only the shell and the developer drivers (`src/shell`, `src/dev`) may read this file directly.
import * as nativeCast from 'native:cast';
import * as nativeMpv from 'native:mpv';

import { fake } from './mpv-fake';

export { app, appFiles, appShell, appWindow } from 'skathi:app';
export { runtime } from 'skathi:runtime';

// Only a host built with the skathi crate has the modules: on a stock workload (no embedder) the
// stand-ins for `native:*` throw, so mpv is the JS fake there and there is no cast module.
const embedded = typeof (globalThis as Record<string, unknown>).__sk_native_module === 'function';

export const mpv = (embedded ? nativeMpv : fake) as typeof nativeMpv;
export const cast: typeof nativeCast | null = embedded ? nativeCast : null;

/**
 * Calls a host may not have: an older build, or the other system's. Each is asked for through
 * `optional`, which is undefined where the host lacks it.
 */
export interface OptionalCalls {
  /** Windows: how many frames of the picture the host has presented since the file began to load. */
  picturePresents(): number;
  /** Whether the process was started with a file to open. */
  startedWithFile(): boolean;
  /** Windows: the pointer's last move, sent to the window again. */
  pointerRefresh(): void;
  /** macOS: the demo's backdrop is laid out in the window, in units of `unit` CSS px (0: not). */
  fsLaidOut(unit: number): void;
  /** macOS: the system material behind every menu window of the engine's, shown or hidden. */
  popupMaterial(shown: boolean): void;
  /** macOS: "Settings…" with Cmd+comma in the app's menu, titled in this language; false while there is no menu bar. */
  appMenu(lang: string): boolean;
  /** macOS: whether the host itself takes a plain pinch for the window's size. */
  pinchMode(resize: boolean): boolean;
  /** macOS: the page's own window (the settings') brought to the front (`front`) or hung on the window the player has now (`rehang`). */
  ownWindow(what: 'front' | 'rehang'): boolean;
  fsQueued(): boolean;
  fsTarget(): boolean | null;
  fsRequest(on: boolean, actual: boolean): 'enter' | 'exit' | 'queued' | 'none';
  fsNext(actual: boolean): 'enter' | 'exit' | 'none';
  fsWanted(on: boolean): boolean;
  fsAnimBusy(): boolean;
  /** macOS: a transition runs or a request waits. `fsTarget` is not null at rest in fullscreen without a Space. */
  fsBusy(): boolean;
  fsSpaceSetting(): boolean;
  fsSpace(on: boolean): void;
  fsOwnsSize(): boolean;
}
export const optional = mpv as unknown as Partial<OptionalCalls>;

/** A call the host may refuse or lack, with what to take in its place. */
export function hostCall<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

// The developer drivers read the platform beside the modules, as they always have (`host/platform`
// is where it is decided).
export { IS_WINDOWS } from './platform';
