// The window, as the page uses it. Sizes and positions cross in physical pixels, the unit the
// page's geometry is written in (a size it wants in CSS px is a `LogicalSize`); Skathi's
// `appWindow` works in CSS px, and the conversion is here.
import { call, count } from './calls';
import { signal } from './events';
import { installFileDrop, type DragDropEvent } from './file-drop';
import { fsOwnsSize, fsTarget, isFullscreen, macPendingNow, setFullscreen } from './fullscreen';
import { glideEnd, type GlideSample } from './glide-end';
import { appFiles, appWindow, hostCall, mpv, optional } from './native';
import { IS_WINDOWS } from './platform';
import { neverReports, notYet, refuse } from './unavailable';

export class PhysicalSize {
  readonly unit = 'physical';
  constructor(
    public width: number,
    public height: number,
  ) {}
}
export class LogicalSize {
  readonly unit = 'logical';
  constructor(
    public width: number,
    public height: number,
  ) {}
}
export class PhysicalPosition {
  readonly unit = 'physical';
  constructor(
    public x: number,
    public y: number,
  ) {}
}

export interface Monitor {
  name: string;
  size: PhysicalSize;
  position: PhysicalPosition;
  workArea: { size: PhysicalSize; position: PhysicalPosition };
  scaleFactor: number;
}

export type ResizeDirection = 'North' | 'NorthEast' | 'East' | 'SouthEast' | 'South' | 'SouthWest' | 'West' | 'NorthWest';

export const ProgressBarStatus = { None: 'none', Normal: 'normal', Paused: 'paused' } as const;
export type ProgressBarStatus = (typeof ProgressBarStatus)[keyof typeof ProgressBarStatus];

/** The page's progress (0..100) as Skathi takes it (0..1); a state without one stays without. */
function progressForSkathi(state: { status?: ProgressBarStatus; progress?: number }): {
  status?: ProgressBarStatus;
  progress?: number;
} {
  if (state.progress === undefined) return state;
  return { ...state, progress: Math.min(1, Math.max(0, state.progress / 100)) };
}

const physical = (r: { width: number; height: number }) =>
  new PhysicalSize(Math.round(r.width * appWindow.scaleFactor), Math.round(r.height * appWindow.scaleFactor));
const physicalAt = (r: { x: number; y: number }) =>
  new PhysicalPosition(Math.round(r.x * appWindow.scaleFactor), Math.round(r.y * appWindow.scaleFactor));
/**
 * The player's window's frame in CSS px. On a Mac the host's (`windowFrame`): Skathi's `getBounds()` answers the
 * window whose frame is being committed, and in a click on a menu's row that is the menu's own window, so the
 * mini player kept the menu's frame (an upright 256x395 where the menu stood) as the one to go back to, and the
 * way out by any route went there and then grew past the screen's edge (the owner, beta.73).
 */
function ownBounds(): { x: number; y: number; width: number; height: number } {
  const own = typeof optional.windowFrame === 'function' ? hostCall(() => optional.windowFrame?.() ?? null, null) : null;
  return own ?? appWindow.getBounds();
}
/** A size in CSS px. */
function logical(size: PhysicalSize | LogicalSize): { width: number; height: number } {
  const k = size.unit === 'physical' ? 1 / appWindow.scaleFactor : 1;
  return { width: size.width * k, height: size.height * k };
}

/**
 * The screen the page is on, as `window.screen` describes it: Skathi has no list of displays.
 * TODO(skathi-api): the display's own name and origin (today `main` at 0,0 whichever it is) once
 * Skathi reports displays (0.10 does not: `screen` is all there is; argon-chat/skathi#189).
 */
export function currentMonitor(): Promise<Monitor | null> {
  return call('window.currentMonitor', () => {
    const k = appWindow.scaleFactor;
    const sc = window.screen as Screen & { availLeft?: number; availTop?: number };
    return {
      name: 'main',
      size: new PhysicalSize(Math.round(sc.width * k), Math.round(sc.height * k)),
      position: new PhysicalPosition(0, 0),
      workArea: {
        size: new PhysicalSize(Math.round(sc.availWidth * k), Math.round(sc.availHeight * k)),
        position: new PhysicalPosition(Math.round((sc.availLeft ?? 0) * k), Math.round((sc.availTop ?? 0) * k)),
      },
      scaleFactor: k,
    };
  });
}

/**
 * What the page asks of the window's size waits while fullscreen owns that size on macOS: from the page's
 * request to the end of the way out, either kind.
 *
 * The limits (`setMinSize`, `shapeLock`): Skathi fits the window to its limits
 * whenever one of them changes, unless the window is fullscreen by its style mask, and fullscreen without a
 * Space never is (nor is a Space's window once its way out has begun). The page does change them there: its
 * check of whether the picture's shape can be held on this screen (window-prefs `holdShape`) runs 40 ms after
 * the request and reads the window's outer size beside `innerWidth`, which is a page frame older; in the
 * 12-32 ms in which one is fullscreen's and the other the window's (measured), a window under about 813x455
 * leaves no room for the shape's smallest size, the hold is lifted, and it is put back on the way out. Each of
 * the two calls then resized the window to the picture's shape at the width it had: 1728x723 at the top of the
 * screen for a 2.39:1 picture, with the black under it, and 1725x723 again after the window had come back to
 * its own frame (5 of 7 entries from the smallest window by hand in 2.0.0-beta.41; in process, with the
 * request 20 ms late, 10 of 12 round trips from the smallest window and none of 6 from a larger one).
 * So the latest value of each limit waits until the window is its own again, and is applied then only if it is
 * not what the window already has: the pair above cancels out, and a shape that did change in fullscreen
 * reaches the window after it.
 *
 * A size or a position (`setSize`, `setPosition`: the mini player entered from fullscreen) waits the same
 * way, in the order asked. A glide (`frameGlide`) is not carried out at all: `isFullscreen` answers
 * the state the window is heading to, so a picture that changed shape in fullscreen is fitted the moment the
 * way out begins, to the area of a window that is still the screen's, and the window grew to the screen 80 ms
 * after it was back (measured: 766x320 to 1368x997). The page is told the window is another's to finish, as
 * for a glide a pinch took over; the new shape then reaches the window through its hold, at the width it has.
 */
type LimitKind = 'min' | 'max' | 'aspect';
const limitsNow: Partial<Record<LimitKind, string>> = {};
const sizeHeld: { limit?: LimitKind; value: string; run: () => void }[] = [];
let sizeTimer: ReturnType<typeof setInterval> | undefined;
let sizeFree = 0;
function whenWindowOwn(run: () => void, limit?: LimitKind, value = '') {
  if (!fsOwnsSize() && sizeHeld.length === 0) {
    if (limit) limitsNow[limit] = value;
    return run();
  }
  // The latest value of a limit, at the place of the latest request for it.
  if (limit) for (let i = sizeHeld.length - 1; i >= 0; i--) if (sizeHeld[i].limit === limit) sizeHeld.splice(i, 1);
  sizeHeld.push({ limit, value, run });
  sizeFree = 0;
  // Two looks 50 ms apart with the window its own: Skathi's viewport is then the window's too.
  sizeTimer ??= setInterval(() => {
    if (fsOwnsSize()) sizeFree = 0;
    else if (++sizeFree >= 2) {
      clearInterval(sizeTimer);
      sizeTimer = undefined;
      for (const h of sizeHeld.splice(0)) {
        if (h.limit && limitsNow[h.limit] === h.value) continue;
        if (h.limit) limitsNow[h.limit] = h.value;
        h.run();
      }
    }
  }, 50);
}
function setLimit(kind: LimitKind, value: unknown) {
  whenWindowOwn(
    () => {
      if (kind === 'aspect') appWindow.setAspectRatio(value as number | null);
      else if (kind === 'min') appWindow.setMinSize(value as { width: number; height: number } | null);
      else appWindow.setMaxSize(value as { width: number; height: number } | null);
    },
    kind,
    JSON.stringify(value),
  );
}

// FPUI_GLASS_WINLOG=1: every call of the page's that sizes the window or sets its limits, with what the page
// knew of the window as it made it, on the native clock. The names in the lines are the ones the
// measurement scripts were written against.
const winLog = hostCall(() => mpv.glassEnv('FPUI_GLASS_WINLOG') !== '', false);
function logWin(cmd: string, a: unknown) {
  if (!winLog) return;
  const b = appWindow.getBounds();
  console.log(`[win] ${cmd} ${JSON.stringify(a)} t=${mpv.glassMs().toFixed(1)} inner ${window.innerWidth}x${window.innerHeight} bounds ${b.x},${b.y} ${b.width}x${b.height} avail ${screen.availWidth}x${screen.availHeight} target ${fsTarget()} pending ${macPendingNow()} max ${appWindow.isMaximized()}`);
}
/** A size or position in the log as it has always been printed. */
const logged = (v: PhysicalSize | LogicalSize | PhysicalPosition) => {
  const { unit, ...rest } = v;
  return { [unit === 'physical' ? 'Physical' : 'Logical']: rest };
};

const resized = signal<PhysicalSize>();
const moved = signal<PhysicalPosition>();
const focusChanged = signal<boolean>();
const closeRequested = signal<void>();

/** Files dragged over the window; `connectWindowEvents` feeds it (file-drop.ts). */
export const dragDrop = signal<DragDropEvent>();
export type { DragDropEvent };

/**
 * Skathi's window events into the page's subscriptions. Once, at start (`shell/start.ts`): from then
 * on a request to close is the page's to carry out (`onCloseRequested`).
 */
export function connectWindowEvents(): void {
  appWindow.addEventListener('resize', () => resized.emit(physical({ width: window.innerWidth, height: window.innerHeight })));
  appWindow.addEventListener('move', () => moved.emit(physicalAt(appWindow.getBounds())));
  appWindow.addEventListener('focus', () => focusChanged.emit(true));
  appWindow.addEventListener('blur', () => focusChanged.emit(false));
  appWindow.addEventListener('close-requested', (e: Event) => {
    e.preventDefault();
    closeRequested.emit();
  });
  installFileDrop(document, dragDrop.emit, (f) => appFiles.getPathForFile(f), () => appWindow.scaleFactor);
}

export const mainWindow = {
  scaleFactor: () => call('window.scaleFactor', () => appWindow.scaleFactor),
  // On macOS `getContentBounds()` is the whole frame, title bar included; the viewport is the client.
  innerSize: () => call('window.innerSize', () => physical({ width: window.innerWidth, height: window.innerHeight })),
  outerSize: () => call('window.outerSize', () => physical(ownBounds())),
  outerPosition: () => call('window.outerPosition', () => physicalAt(ownBounds())),
  isFullscreen: () => call('window.isFullscreen', () => isFullscreen()),
  isMaximized: () => call('window.isMaximized', () => appWindow.isMaximized()),
  isMinimized: () => call('window.isMinimized', () => appWindow.isMinimized()),
  isFocused: () => call('window.isFocused', () => appWindow.isFocused()),
  isVisible: () => call('window.isVisible', () => appWindow.isVisible()),
  setTitle: (title: string) =>
    call('window.setTitle', () => {
      appWindow.title = String(title ?? '');
    }),
  toggleMaximize: () => call('window.toggleMaximize', () => appWindow.toggleMaximize()),
  minimize: () => call('window.minimize', () => appWindow.minimize()),
  /** Nothing under `FPUI_HIDDEN=1`: a test window that is never shown. */
  show: () =>
    call('window.show', () => {
      if (!mpv.hidden()) appWindow.show();
    }),
  setFocus: () =>
    call('window.setFocus', () => {
      if (!mpv.hidden()) appWindow.show();
    }),
  /** Closes the window without asking the page first. */
  destroy: () => call('window.destroy', () => appWindow.close()),
  setAlwaysOnTop: (on: boolean) =>
    call('window.setAlwaysOnTop', () => {
      appWindow.alwaysOnTop = !!on;
    }),
  setFullscreen: (on: boolean) => call('window.setFullscreen', () => setFullscreen(!!on) ?? undefined),
  /**
   * A drag asked for by an in-process pointer event (the `ptr:` step of the test hooks) has no system
   * event behind it for the system to follow: it is counted and not started.
   */
  startDragging: () =>
    call('window.startDragging', () => {
      if (!(globalThis as Record<string, unknown>).__fpDragDry) appWindow.startDragging();
    }),
  /**
   * The system's sizing loop from the page's 5 px strips inside the edge. macOS draws no strips (AppKit
   * resizes from the frame); Skathi says once it has no such call.
   */
  startResizeDragging: (direction: ResizeDirection) =>
    call('window.startResizeDragging', () =>
      appWindow.startResizeDragging((String(direction ?? '') || undefined) as Parameters<typeof appWindow.startResizeDragging>[0]),
    ),
  setSize: (size: PhysicalSize | LogicalSize) =>
    call('window.setSize', () => {
      logWin('set_size', logged(size));
      const v = logical(size);
      whenWindowOwn(() => appWindow.setContentBounds({ width: v.width, height: v.height }));
    }),
  setPosition: (position: PhysicalPosition) =>
    call('window.setPosition', () => {
      logWin('set_position', logged(position));
      const k = 1 / appWindow.scaleFactor;
      const v = { x: position.x * k, y: position.y * k };
      whenWindowOwn(() => appWindow.setBounds({ x: v.x, y: v.y }));
    }),
  /** A run-time limit on the content area; `null` lifts it. */
  setMinSize: (size: PhysicalSize | LogicalSize | null) =>
    call('window.setMinSize', () => {
      logWin('set_min_size', size ? logged(size) : size);
      const v = size ? logical(size) : null;
      setLimit('min', v && v.width && v.height ? { width: v.width, height: v.height } : null);
    }),
  /**
   * Progress on the taskbar button (and, were it called on a Mac, a bar across the Dock icon): Skathi's
   * `appWindow.setProgressBar`, behind the Cargo feature `badge` of the `skathi` crate. `progress` is the page's
   * 0..100; Skathi's is 0..1 and anything above 1 is a full bar.
   */
  setProgressBar: (state: { status?: ProgressBarStatus; progress?: number }) =>
    call('window.setProgressBar', () => {
      appWindow.setProgressBar(progressForSkathi(state));
    }),
  onResized: (handler: (size: PhysicalSize) => void) => resized.on(handler),
  onMoved: (handler: (position: PhysicalPosition) => void) => moved.on(handler),
  onFocusChanged: (handler: (focused: boolean) => void) => focusChanged.on(handler),
  /**
   * The window was asked to close (its button, the system). The handler runs first, and the window
   * closes when it returns or its promise ends.
   */
  onCloseRequested: (handler: () => void | Promise<void>) =>
    closeRequested.on(() => {
      void (async () => {
        await handler();
        await mainWindow.destroy();
      })();
    }),
  /** Files dragged from Finder or Explorer over the window, and dropped on it. */
  onDragDrop: (handler: (event: DragDropEvent) => void) => dragDrop.on(handler),
};
export type MainWindow = typeof mainWindow;

/** The last pointer position the page saw, for `windowButtons` (CSS px, viewport). */
const pointer = { x: -1, y: -1 };

/**
 * The pinch, as version 1's native monitor split it (macos_chrome.rs): a plain pinch resizes the
 * window when `pinchMode` says so; ⌥+pinch, and a pinch the player keeps for the zoom, go on
 * to its `wheel` handler. Skathi delivers a trackpad pinch as a cancelable `wheel` with `ctrlKey`, the
 * modifiers kept, `GestureEvent`s first; a physical Ctrl+wheel sets `ctrlKey` too but has no gesture,
 * so the last gesture event tells the two apart. Scale per event = exp(-deltaY / 100).
 *
 * On macOS this listener is not the path any more: the host takes the gesture (`pinchMode`
 * below), because every step here scales bounds that are a frame or more old (pinch.rs).
 */
const pinch = { resize: false, gestureAt: -1e9 };

/** The page-side listeners the functions below read: the pointer's place, and the pinch. Once, at start. */
export function connectWindowInput(): void {
  addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; }, { capture: true, passive: true });
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
    addEventListener(t, () => { pinch.gestureAt = performance.now(); }, { capture: true, passive: true });
  }
  addEventListener('wheel', (e: WheelEvent) => {
    if (!e.ctrlKey || e.altKey || !pinch.resize || performance.now() - pinch.gestureAt > 150) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const step = Math.exp(-e.deltaY / 100);
    const b = appWindow.getBounds();
    const cw = window.innerWidth, ch = window.innerHeight;
    // Whole points, and nothing when nothing changes: fractional frames trapped AppKit.
    const w = Math.round(cw * step), h = Math.round(ch * step);
    if (w === cw && h === ch) return;
    const x = Math.round(b.x - (w - cw) / 2), y = Math.round(b.y - (h - ch) / 2);
    appWindow.setBounds({ x, y, width: b.width + (w - cw), height: b.height + (h - ch) });
  }, { capture: true, passive: false });
}

/**
 * The picture's shape held through a drag of any edge or corner (0 by 0 lifts it). Skathi holds it on
 * both systems; the host adds nothing.
 */
export function windowShapeLock(shape: { width: number; height: number }): Promise<void> {
  return call('window.shapeLock', () => {
    logWin('window_shape_lock', shape);
    const w = Number(shape.width) || 0, h = Number(shape.height) || 0;
    setLimit('aspect', w > 0 && h > 0 ? w / h : null);
  });
}

/**
 * The keyboard across the mini player's way in and out (macOS): `begin` as the way starts notes whether this
 * application has it, `end`, once the window is swapped (Skathi's panel in or out), gives it to the window the
 * player is in now. The panel does not activate the application, and the window it gives the picture back to
 * got no keys while another application was the active one (the owner, beta.74). `begin` answers whether
 * there is anything to give at the end; false where the host has no such call (Windows, where the window is
 * the same one throughout).
 */
export function windowPlayerKeys(what: 'begin' | 'end'): boolean {
  count('window.playerKeys');
  return hostCall(() => optional.playerKeys?.(what) ?? false, false);
}

/**
 * The page's idle rule has hidden the cursor (`chrome.cursorHidden`). On macOS `cursor: none` does not: Skathi
 * draws `none` as the arrow there, and only a key press hid the cursor, through the engine's own "hidden until
 * the mouse moves". So the host does the same here, and only where the pointer rests over the player's key
 * window with nothing of ours or another application's above it (fullscreen.m `fpui_cursor_rest`). The next
 * mouse move brings the cursor back, as the setting wants. False where it did not hide it, or the host lacks
 * the call (Windows, where `cursor: none` is enough).
 */
export function windowCursorRest(): boolean {
  count('window.cursorRest');
  return hostCall(() => optional.cursorRest?.() ?? false, false);
}

/** With `alwaysOnTop`, which the mini player sets beside it, the window floats over other apps' fullscreen Spaces. */
export function windowFloatOverFullscreen(arg: { on: boolean }): Promise<void> {
  return call('window.floatOverFullscreen', () => {
    appWindow.visibleOnAllWorkspaces = !!arg.on;
  });
}

// FPUI_GLASS_GLIDE_END=timer: a glide answers when its duration is over, as it did until KNOWN-ISSUES 59, for
// measuring against: the shape's hold then reaches a window that is still moving.
const glideByTimer = hostCall(() => mpv.glassEnv('FPUI_GLASS_GLIDE_END') === 'timer', false);

/**
 * The end of an animated `setBounds`: the window read every few ms from the end of the duration until it
 * has the size asked for or rests (`glideEnd`). Fullscreen taking the window ends the wait at once.
 */
function glideLanded(asked: { width: number; height: number }, ms: number): Promise<boolean> {
  const from = performance.now(), due = from + ms;
  const samples: GlideSample[] = [];
  return new Promise<boolean>((done) => {
    const look = () => {
      if (fsOwnsSize()) return done(true);
      const b = appWindow.getBounds();
      // A rest is read from its first and its last sample: the ones between are not kept.
      const same = (g?: GlideSample) => !!g && g.width === b.width && g.height === b.height;
      if (same(samples[samples.length - 1]) && same(samples[samples.length - 2])) samples[samples.length - 1].at = performance.now();
      else samples.push({ at: performance.now(), width: b.width, height: b.height });
      const end = glideEnd(asked, due, samples);
      if (end === 'wait') return void setTimeout(look, 8);
      logWin('window_frame_glide_end', { end, after: Math.round(performance.now() - from), width: b.width, height: b.height });
      done(true);
    };
    setTimeout(look, ms);
  });
}

/**
 * The window's frame taken to a rectangle (physical px), over `ms` when that is not 0. Answers `true`
 * once the window is there, as version 1's command did: at the animation's real end, which is later than
 * `ms` (`glideLanded`), and not before, because what the page does next (the shape's hold) is fitted by
 * Skathi to the window as it is at that moment.
 */
export function windowFrameGlide(to: { x: number; y: number; width: number; height: number; ms: number }): Promise<boolean> {
  return call('window.frameGlide', () => {
    logWin('window_frame_glide', to);
    // Fullscreen has the window (`whenWindowOwn`): the frame asked for was worked out from its size.
    if (fsOwnsSize()) return true;
    // The page's frame is the window's, in physical px. Version 1's window has no title bar, and its
    // fallback is `setSize` (the content) plus `setPosition` (the frame's corner), so the target is
    // the content size with this window's chrome added back, as that fallback would land.
    const k = appWindow.scaleFactor, b = ownBounds();
    // Windows: the window has no title bar, and `getBounds()` is larger than
    // the viewport by the invisible resize border, which `setBounds` does not take back: adding
    // it grew the window by 14.67 px on every file (measured). No chrome is added there.
    const mac = !IS_WINDOWS;
    const chromeW = mac ? b.width - window.innerWidth : 0, chromeH = mac ? b.height - window.innerHeight : 0;
    const ms = Number(to.ms) || 0;
    const asked = { width: Number(to.width) / k + chromeW, height: Number(to.height) / k + chromeH };
    appWindow.setBounds(
      { x: Number(to.x) / k, y: Number(to.y) / k, ...asked },
      { animate: ms > 0 ? { duration: ms, easing: 'ease-in-out' } : false },
    );
    if (ms <= 0) return true;
    return glideByTimer ? new Promise<boolean>((done) => setTimeout(() => done(true), ms)) : glideLanded(asked, ms);
  });
}

/**
 * The mini player's way in or out as one animated change of the window's frame (the host's morph.rs): the window
 * is stepped from its frame to `to` once per display frame over `ms`, with mpv's last picture held and scaled
 * with it and the page's views hidden, so only the picture shows, at its shape, every frame. Physical px as the
 * rest of this module. `corner`: `x` and `y` are not used, the frame goes to the bottom right corner of the
 * visible frame of the screen the window is on, `pad` CSS px in; either way the host keeps it inside its
 * screen's visible frame. `grow`: the picture is drawn at the size the window ends at from the start (the way
 * out). `started` runs once the picture is held and the page hidden, before the first step: what the page lays
 * out from then on is first seen at the end. Answers the frame the window went to once it is there, or null
 * where the host does not take it (on Windows: a route other than the video layer, a box that is not the whole
 * window, `FPUI_MORPH=0`) or fullscreen has the window: the caller takes the frame in one call.
 */
export function windowMorph(to: {
  x: number;
  y: number;
  width: number;
  height: number;
  ms: number;
  corner?: boolean;
  pad?: number;
  grow?: boolean;
  started?: () => void;
}): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return call('window.morph', () => {
    const morph = optional.miniMorph;
    if (typeof morph !== 'function' || fsOwnsSize()) return null;
    const { started, ...asked } = to;
    logWin('window_morph', asked);
    const k = appWindow.scaleFactor;
    const ms = Math.max(0, Number(to.ms) || 0);
    const r = hostCall(
      () => morph(to.x / k, to.y / k, to.width / k, to.height / k, !!to.corner, Number(to.pad) || 0, ms, !!to.grow),
      null,
    );
    if (!r) return null;
    const at = { x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.width * k), height: Math.round(r.height * k) };
    started?.();
    // Polled on a timer, not on page frames: the page is hidden while the way runs.
    const from = performance.now();
    return new Promise<typeof at>((done) => {
      const look = () => {
        const busy = ms > 0 && hostCall(() => optional.miniMorphBusy?.() ?? false, false);
        if (busy && performance.now() - from < ms + 1000) return void setTimeout(look, 8);
        logWin('window_morph_end', { after: Math.round(performance.now() - from), ...at });
        done(at);
      };
      look();
    });
  });
}

/**
 * The cursor chosen again for where the pointer rests, after the page changed what a box under it asks for
 * (Onboarding.svelte's shield). Windows only: the host repeats the pointer's last move to the window.
 */
export function windowPointerRefresh(): Promise<void> {
  return call('window.pointerRefresh', () => optional.pointerRefresh?.());
}

/**
 * Whether this host says when a picture that is loading is on screen (`windowPictureShown`). Windows;
 * the macOS host has no count, the answer is no and nothing waits.
 */
export function windowPictureGate(): Promise<boolean> {
  return call('window.pictureGate', () => typeof optional.picturePresents === 'function' && IS_WINDOWS);
}

/** The start's cover, when a start has one (`shell/start-cover.ts`): `gone` ends when it is off. */
export const startCover: { gone: Promise<void> } = { gone: Promise.resolve() };

/**
 * The moment a loading picture is on screen: the start's cover gone and the first frame of the file
 * presented, or 3 s. The demo's sound waits for it (demo.svelte.ts).
 */
export function windowPictureShown(): Promise<void> {
  return call('window.pictureShown', () => {
    const presents = () => hostCall(() => optional.picturePresents?.() ?? 1, 1);
    return startCover.gone.then(
      () =>
        new Promise<void>((done) => {
          const t0 = performance.now();
          const poll = () => (presents() >= 1 || performance.now() - t0 > 3000 ? done() : void requestAnimationFrame(poll));
          poll();
        }),
    );
  });
}

/**
 * The demo's backdrop is laid out in the window, so a fullscreen transition scales its held frame about the
 * middle (macOS, live_resize.rs `similar_hold`). No such call on Windows, whose transition is another.
 */
export function windowPictureLaidOut(arg: { unit: number }): Promise<void> {
  return call('window.pictureLaidOut', () => optional.fsLaidOut?.(Number(arg.unit) || 0));
}

/**
 * Whether the picture may follow the window by itself through a live resize: a film filling the window does
 * (macOS: the video's view is sized by the system in the window's own step, child.rs `live_follow`); the mini
 * player keeps the page's placement. No such call on Windows.
 */
export function windowPictureFollows(arg: { on: boolean }): Promise<void> {
  return call('window.pictureFollows', () => optional.pictureFollows?.(!!arg.on));
}

/**
 * While a television plays, no frame of mpv's is shown in the window. The page draws the casting screen's
 * ground over the picture (shell/Root.svelte); macOS also covers the picture natively, because a fullscreen
 * transition there hides the page's view and shows the video layer alone (child.rs `set_covered`), and draws
 * the same ground there: `glow` is the accent (`#rrggbb`) and `strength` its alpha at the glow's middle.
 * Windows keeps the page drawn through its transition, so the page's ground is enough there and the call is
 * absent.
 */
export function windowPictureCovered(arg: { on: boolean; glow: string; strength: number }): Promise<void> {
  return call('window.pictureCovered', () => optional.pictureCovered?.(!!arg.on, arg.glow, arg.strength));
}

/**
 * Feature `nativeVideoWindow`: refused, so `Curtain.svelte` draws the dark. That is the right path here
 * rather than a fallback: mpv draws into a box in the page's own tree, so a fill over it lands in the
 * same frame as the window's size, which version 1's web view could not do.
 */
export function windowVideoFade<R = void>(_fade: { to: number; ms: number }): Promise<R> {
  return notYet('nativeVideoWindow', 'window.videoFade', refuse('no native video view: the curtain draws the dark'));
}

/**
 * The traffic lights shown or hidden with the idle interface, with the 150 ms fade version 1 has. The answer
 * is whether the pointer is on them now, which the page cannot see itself: the last pointer position
 * the page saw, against the buttons' rectangle read before the change.
 */
export function windowButtons(arg: { visible: boolean }): Promise<boolean> {
  return call('window.buttons', () => {
    const r = appWindow.getWindowButtonsRect();
    const on = !!r && pointer.x >= r.x && pointer.x < r.x + r.width && pointer.y >= r.y && pointer.y < r.y + r.height;
    appWindow.setWindowButtonsVisible(!!arg.visible, { fade: 150 });
    return on;
  });
}

/** macOS enters fullscreen through here (chrome.svelte.ts); `true` says it is handled. */
export function windowEnterFullscreen(): Promise<boolean> {
  return call('window.enterFullscreen', () => {
    void setFullscreen(true);
    return true;
  });
}

/** Feature `fullscreenMask`. */
export function windowFullscreenMask<R = void>(): Promise<R> {
  return notYet('fullscreenMask', 'window.fullscreenMask');
}

/**
 * Whether a plain pinch is the window's size, and the most of the screen's visible area it may grow to
 * each way (`maxShare`, the mini player's; none when left out), and whether the edges of the screen a
 * gesture begins at are kept on the way down too (`holdEdges`, the mini player's corner). macOS: the host takes the gesture itself
 * before Skathi sees it (pinch.rs). Where the host has no such call, or says no (`FPUI_PINCH=page`), the `wheel`
 * listener above resizes the window, and leaves ⌥+pinch and Ctrl+wheel to the page's zoom.
 */
export function windowPinchMode(arg: { resize: boolean; maxShare?: number; holdEdges?: boolean }): Promise<void> {
  return call('window.pinchMode', () => {
    const native = hostCall(() => optional.pinchMode?.(!!arg.resize, arg.maxShare ?? 0, !!arg.holdEdges) ?? false, false);
    pinch.resize = !native && !!arg.resize;
  });
}

/** What the page does with version 1's veil window. */
export interface Veil {
  setPosition(position: PhysicalPosition): Promise<void>;
  setSize(size: PhysicalSize): Promise<void>;
  setAlwaysOnTop(on: boolean): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
}

/** Feature `veilWindow`: none to find. */
export function veilWindow<R = Veil | null>(): Promise<R> {
  return notYet('veilWindow', 'window.veil');
}

/** Feature `veilWindow`: the colour it would take. */
export function setVeilColor(_color: string): Promise<void> {
  return notYet('veilWindow', 'window.veilColor');
}

/** Feature `appMenu`: the macOS menu's check marks. */
export function syncWindowMenu<R = void>(_checks: { remember: boolean; fitToVideo: boolean; videoSize: unknown; alwaysOnTop: boolean; snapMini: boolean }): Promise<R> {
  return notYet('appMenu', 'window.syncMenu');
}

/** macOS: a live resize by the pointer began (`true`) or ended; the host feeds it (`connectHostEvents`). */
export const windowResizing = signal<boolean>();
export function onWindowResizing(handler: (on: boolean) => void): () => void {
  return windowResizing.on(handler);
}

/** Feature `scrollPhase`. */
export function onScrollPhase(_handler: (fingersDown: boolean) => void): () => void {
  return neverReports('scrollPhase');
}
