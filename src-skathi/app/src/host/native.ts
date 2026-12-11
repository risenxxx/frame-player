// The host's own modules, and the one file that imports them. `native:mpv`, `native:cast`,
// `native:torrents`, `native:catalog`, `native:subtitles`, `native:ytdlp` and `native:importv1` are defined in Rust
// (`src-skathi/src/{macos,windows}/app.rs`, `cast_module.rs`, `torrent_module.rs`, `catalog_module.rs`,
// `subtitles_module.rs`, `ytdlp.rs`, `import_v1.rs`) and typed in
// `native-modules.d.ts`; the window and dropped files come from Skathi's own `skathi:app` (the same
// objects under `@skathi-native/runtime` are its deprecated spelling). Everything else under
// `host/` goes through what this file exports, and the page goes through those typed modules:
// only the shell and the developer drivers (`src/shell`, `src/dev`) may read this file directly.
import * as nativeCast from 'native:cast';
import * as nativeCatalog from 'native:catalog';
import * as nativeImportV1 from 'native:importv1';
import * as nativeMpv from 'native:mpv';
import * as nativeSubtitles from 'native:subtitles';
import * as nativeTorrents from 'native:torrents';
import * as nativeYtdlp from 'native:ytdlp';

import { fake } from './mpv-fake';

export { app, appFiles, appLaunch, appShell, appWindow } from 'skathi:app';
export { runtime } from 'skathi:runtime';

// Only a host built with the skathi crate has the modules: on a stock workload (no embedder) the
// stand-ins for `native:*` throw, so mpv is the JS fake there and there is no cast, torrent, catalog, subtitle or yt-dlp module.
const embedded = typeof (globalThis as Record<string, unknown>).__sk_native_module === 'function';

export const mpv = (embedded ? nativeMpv : fake) as typeof nativeMpv;
export const cast: typeof nativeCast | null = embedded ? nativeCast : null;
export const torrents: typeof nativeTorrents | null = embedded ? nativeTorrents : null;
export const catalog: typeof nativeCatalog | null = embedded ? nativeCatalog : null;
export const subtitles: typeof nativeSubtitles | null = embedded ? nativeSubtitles : null;
export const ytdlp: typeof nativeYtdlp | null = embedded ? nativeYtdlp : null;
export const importV1: typeof nativeImportV1 | null = embedded ? nativeImportV1 : null;

/**
 * Calls a host may not have: an older build, or the other system's. Each is asked for through
 * `optional`, which is undefined where the host lacks it.
 */
export interface OptionalCalls {
  /** macOS: the links to the player (`frameplayer2://`) the system opened it with since the last ask, once. */
  takePendingLinks(): string[];
  /** Windows: how many frames of the picture the host has presented since the file began to load. */
  picturePresents(): number;
  /** Whether the process was started with a file to open. */
  startedWithFile(): boolean;
  /**
   * Windows: whether the main window draws in half float now (Skathi's report of its display). DWM composes
   * such a window over the picture in linear light, so the page's translucent shades let more through
   * (shell/hdr-text.svelte.ts).
   */
  windowHdr(): boolean;
  /** Windows: the pointer's last move, sent to the window again. */
  pointerRefresh(): void;
  /** macOS: the demo's backdrop is laid out in the window, in units of `unit` CSS px (0: not). */
  fsLaidOut(unit: number): void;
  /** macOS: the picture may follow the window by itself through a live resize (a film), or keeps the page's place (the mini player). */
  pictureFollows(on: boolean): void;
  /** macOS: the casting screen's ground over the picture, under the page, while a television plays: the accent `#rrggbb` and its strength (child.rs `set_covered`). */
  pictureCovered(on: boolean, glow: string, strength: number): void;
  /** macOS: the system material behind every menu window of the engine's, shown or hidden. */
  popupMaterial(shown: boolean): void;
  /**
   * macOS: the verbose log's view of AppKit while a context menu is open (activation changes, the presses the app
   * and other applications receive): `true` as its first level opens, `false` as its last closes. Diagnostics only.
   */
  menuWatch(open: boolean): void;
  /**
   * macOS, a run's step (`npress`, dev/menu-drive.ts): a left press (`up` false) or release posted to the app's own
   * event queue, for the player (`window` -1) or the N-th visible menu level, at a point in points from its top left.
   */
  menuPost(up: boolean, window: number, x: number, y: number): boolean;
  /**
   * The exact frame at `pos` of a local file, drawn by the host's second mpv core onto
   * `<sk-layer name="preview">`, `width` device px wide: the frame's time once it is there. Rejects
   * when the host cannot (a link, no hardware left, another render route), or, unless `always`, when
   * the host's measurements turned the exact frame off for the file's kind (Auto): its median time to
   * the frame is over `limitMs`, or playback dropped frames for it. `source`: what playback opened
   * (a torrent's loopback address where `path` is its file on disk), whose kind Auto reads. Started
   * and answered later with the `preview` event under `id` (`host/thumbs.ts` `previewFrame`).
   */
  previewFrame(id: number, path: string, source: string, pos: number, width: number, always: boolean, limitMs: number): void;
  /**
   * Whether a hover over `path` shows its storyboard frame as an HDR picture on
   * `<sk-layer name="preview">` (`thumbShow`) rather than as the page's JPEG: the file is HDR and plays
   * as HDR. Answered from two flags, at every hover.
   */
  thumbLayered(path: string): boolean;
  /**
   * The page is about to ask for a picture on `<sk-layer name="preview">`, its request `seq`: a cell
   * (`thumbShow`) or, `exact`, the frame under a resting cursor. Told first, on the page's thread, so the
   * layer keeps the page's order of requests whatever order their answers come in.
   */
  previewAsked(seq: number, exact: boolean): void;
  /**
   * `thumbGet`'s frame as its HDR picture, drawn onto `<sk-layer name="preview">`: the key `thumbGet`
   * would answer. `seq` orders the requests (an older answer is not drawn over a newer one); `crop` is
   * the part of the frame the popup's box shows, `[x, y, w, h]` as fractions of it.
   */
  thumbShow(path: string, pos: number, exact: boolean, seq: number, crop: number[]): Promise<number>;
  /** macOS: "Settings…" with Cmd+comma in the app's menu, titled in this language; false while there is no menu bar. */
  appMenu(lang: string): boolean;
  /**
   * The mini player's way in or out, the frame animated with the picture held (the host's morph.rs). CSS px, `y`
   * down from the primary screen's top (Windows: of the virtual screen, the outer frame); `corner`: the bottom right
   * corner of the window's screen, `pad` in. The frame it goes to, or null.
   */
  miniMorph(x: number, y: number, w: number, h: number, corner: boolean, pad: number, ms: number, grow: boolean): { x: number; y: number; width: number; height: number } | null;
  /** A way of `miniMorph` runs. */
  miniMorphBusy(): boolean;
  /**
   * macOS: the frame of the window the picture is in (CSS px, `y` down from the primary screen's top) and its
   * screen's scale, or null. `appWindow.getBounds()` answers the window whose frame is being committed, which in
   * a click on a menu's row is the menu's own window.
   */
  windowFrame(): { x: number; y: number; width: number; height: number; scale: number } | null;
  /**
   * macOS: whether the host itself takes a plain pinch for the window's size; `maxShare` is the most of the
   * screen's visible area the window may take each way (0: no limit), `hold` whether the edges a gesture
   * begins at are kept on the way down too.
   */
  pinchMode(resize: boolean, maxShare: number, hold: boolean): boolean;
  /** macOS: the page's own window (the settings') brought to the front with the keyboard (`front`), or in front of its level without it (`raise`). */
  ownWindow(what: 'front' | 'raise'): boolean;
  /**
   * macOS: the cursor hidden until the mouse moves, where the pointer rests over the player's key window;
   * whether it was. `cursor: none` hides nothing there (the engine draws it as the arrow).
   */
  cursorRest(): boolean;
  /** macOS: the keyboard across the mini player's way: `begin` notes whether the app has it, `end` gives it to the window the player is in now. */
  playerKeys(what: 'begin' | 'end'): boolean;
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
  /** macOS: how many of the player's video and audio types open in it now (default_app.rs). */
  defaultAppState(): Promise<unknown>;
  /** macOS: the player becomes the default for its video types, and its audio types with `audio`. */
  defaultAppSet(audio: boolean): Promise<unknown>;
  /** macOS: each type the player took goes back to the application it had before. */
  defaultAppRestore(): Promise<unknown>;
  /** Windows: whether this is a portable copy, whether an installer put it here, and where its state is (commands.rs `portable_state`). */
  portableState(): { portable: boolean; installed: boolean; location: string };
  /** Windows: how many of the file types open this copy now (shell.rs `ownership`): all, some (a registration that went part of the way), none. */
  shellHandlerState(): Promise<string>;
  /** Windows, a portable copy only: register it for the file types, or take that back; the state afterwards. */
  shellHandlerSet(on: boolean): Promise<string>;
  /** An installed copy: one check of the signed update feed (update.rs); the state after it. */
  updateCheck(): Promise<unknown>;
  /** Starts downloading the release the check found; the state at once (`downloading`). */
  updateDownload(): unknown;
  /** This copy's version and its package's notes: `{ version, notes, restarted }` (update.rs). */
  updateInstalledNotes(): Promise<unknown>;
  /** The update's state now (polled during a download). */
  updateState(): unknown;
  /** The downloaded release applied: the window closes and the new version starts. */
  updateApply(): void;
  /** The player quits and starts again (relaunch.rs). */
  restart(): void;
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
