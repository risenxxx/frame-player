/**
 * The window shell: fullscreen and its veil, the custom title bar, the window
 * buttons, the resize edges, and the idle rules that decide when all of it
 * fades away.
 *
 * These are one concern rather than two, and trying to split them shows why:
 * the chrome's visibility *is* the idle state, `pokeUi` drives the macOS
 * traffic lights, and hiding the cursor has to trail the native button hide
 * rather than race it (see `CURSOR_HIDE_MS`).
 *
 * What this module deliberately does not know is which dialog is open. It takes
 * one input for that — `chrome.overlayOpen` — set by whoever owns the dialogs,
 * so the shell never has to import the settings sheet or the OSC menus.
 */

import {
  currentMonitor,
  mainWindow,
  PhysicalPosition,
  PhysicalSize,
  setVeilColor,
  veilWindow,
  windowButtons,
  windowCursorRest,
  windowEnterFullscreen,
  windowFullscreenMask,
  windowPictureFollows,
} from '$host/window';
import { tick, untrack } from 'svelte';

import { playback } from './playback.svelte';
import { IS_MAC } from './platform';
import { curtain } from './curtain.svelte';
import { inOwnWindow, observedSize } from './dom';
import { flushPosition } from './history.svelte';
import { player } from './player.svelte';
import { seek } from './seek.svelte';
import { mini, miniUi, shapeState, toggleMini, windowPrefs } from './window-prefs.svelte';
import { holdWindowSize } from './window-size';
import { barsReturn, windowTransition } from './window-transition';
import { FullscreenRequests } from './fullscreen-request';
import { fadeFor } from './chrome-fade';
import { HideCountdown, OpenQuiet } from './hide-countdown';
import { holdUntilRelease } from './slider-hold';

// Title bar height, and the width of the macOS traffic lights within it.
//
// The cursor is kept visible over that corner and nowhere else. Hovering the
// system window buttons stops the webview from receiving mousemove — the cursor
// "sticks" there, idle sets in on the timer, and hiding it would be wrong,
// because the user is working with the native popup on the green button and we
// cannot see that they are.
//
// It used to be the whole 48px band across the full width, on both platforms,
// which is far more than the reason justifies: in a window the pointer lands in
// that band constantly, and there it looked as though the cursor simply never
// hid in windowed mode. Nothing on Windows needs the exception at all — the
// window buttons there are our own HTML.
//
// What is left is still only a *guess*, and a latching one: it is written from
// the last mousemove, and the pointer stops sending those the moment it crosses
// onto a button — which is the whole reason the exception exists. So the box is
// the opening bid and `window_buttons` settles it: the native side measures the
// pointer against the buttons' real frames and `syncWindowButtons` writes the
// answer back over this flag. Without that, a pointer that merely passed
// through the corner on its way out of the window left the arrow on screen for
// good.
const TITLEBAR_STRIP = 48;

/// The shortest rest that counts as the pointer having stopped, which is what
/// the "at once" hide delay (`0`) really means. A literal zero timer would hide
/// the bars between two mousemoves, and a hidden bar takes no pointer events —
/// so the pointer could never land on it, `oscHover` would never latch, and the
/// controls would be unreachable. Longer than the gap between moves of a
/// slowly travelling pointer, short of anything that reads as a wait.
const STOP_MS = 200;
const MAC_BUTTONS_WIDTH = 110;

class Chrome {
  fullscreen = $state(false);
  isMaximized = $state(false);
  /// The black shutter that masks a fullscreen transition.
  fsTransition = $state(false);

  /// The pointer has moved recently, so the bars are up.
  uiVisible = $state(true);
  oscHover = $state(false);
  barHover = $state(false);
  /// The pointer is on the room chip. A third flag for the same idea as the two
  /// above, and it earns its place the moment the chip stopped being a readout:
  /// a control that fades out from under a resting cursor cannot be clicked, and
  /// the chip is where you press to see who is in the room.
  chipHover = $state(false);
  /// How many sliders on the bars are held (the volume's, in the row or in its
  /// popup): `holdBars`. Like `seek.dragging`, a held slider keeps the bars
  /// wherever the pointer goes, the outside of the window included, where no
  /// hover flag can follow it (V2-17).
  slidersHeld = $state(0);
  /// Parked on the title bar: like `oscHover`, keeps the UI from going idle.
  pointerInTitlebar = $state(false);
  cursorHidden = $state(false);

  /// Something is on top of the video — a dialog, a menu, the file picker — so
  /// the chrome must not fade out from under it. Set by the page.
  overlayOpen = $state(false);
  /// A *dimming* overlay specifically: one of the seven dialogs. Narrower than
  /// `overlayOpen` on purpose — an OSC menu keeps the chrome up without dimming
  /// the window, and only the dimming case has to hide the macOS traffic lights
  /// (see the window-buttons effect below).
  sheetOpen = $state(false);
  /// The OS file dialog, which dims the window the same way but is not ours to
  /// draw.
  fileDialogOpen = $state(false);

  /// The start screen is showing. Set by the page, which debounces it — a
  /// playlist transition blanks the filename for a moment and the picker screen
  /// must not flash — so it is deliberately not `!player.hasFile`. The veil's
  /// and the shutter's color are what depend on it, and they have to agree: a
  /// shutter painted the start screen's #101016 over a black video was a grey
  /// flash on every fullscreen change while nothing wrote this field.
  startScreen = $state(true);

  /// Room for the centered title, measured from whichever side cluster is wider.
  barSide = $state(0);
  /// The title bar's height in CSS pixels, as laid out (the mini player's is
  /// shorter). The second subtitle is drawn under it while it is up.
  topBarPx = $state(0);
  brandEl = $state<HTMLElement | null>(null);
  chromeEl = $state<HTMLElement | null>(null);

  /// The viewer's "hide the controls" setting allows it here at all. Part of
  /// `idle` itself rather than a gate in front of the bars, because everything
  /// that fades — the bars, the traffic lights, the cursor, the mini player's
  /// exit button — already reads `idle`, and one of them left reading the raw
  /// timer is exactly the controls-up-cursor-gone bug the setting must not
  /// introduce. Mini counts as fullscreen; `AutoHide` says why.
  mayHide = $derived(
    windowPrefs.autoHide === 'always' ||
      (windowPrefs.autoHide === 'fullscreen' && (this.fullscreen || mini.on)),
  );

  /// The pointer has rested long enough, and on nothing that must keep it —
  /// what `idle` is before the "hide the controls" setting has its say. The
  /// cursor reads this directly when it is set to hide on its own
  /// (`CursorHide` `always`), which is how the bar can stay while the pointer
  /// goes.
  pointerIdle = $derived(
    player.hasFile &&
      !seek.dragging &&
      this.slidersHeld === 0 &&
      !this.oscHover &&
      !this.barHover &&
      !this.chipHover &&
      !this.uiVisible &&
      !this.overlayOpen &&
      // While casting the window is a remote control and a status display —
      // there is no picture being watched under the chrome, so hiding it buys
      // nothing and hiding the controls of a remote is actively wrong.
      !playback.session,
  );

  /// A picture slider is in use (brightness and the rest, in the context menu
  /// or the settings sheet). Every mouse move raises the bars, and a slider is
  /// nothing but mouse moves, so the control bar kept covering the bottom of
  /// the very frame being judged. Set from the first touch of a slider until
  /// the surface holding it closes, and it hides the bars **and nothing
  /// else**: the cursor is what drags the slider.
  tuning = $state(false);

  /// The window is being resized by hand. Written by the page from the native
  /// side's report (`frameplayer://window-resizing`), which is the only place
  /// that knows: a live resize runs in the system's own loop.
  resizing = $state(false);

  /// The window's frame is changing under the bars — a resize by hand, or a
  /// fit taking the window to a new shape — and they cannot follow it. The web
  /// content is pinned to the window's top-left corner and drawn a frame or
  /// two behind the window (measured on a bare web view: 14 to 44 px off, for
  /// up to two frames). By the bottom-right corner that is a bar trailing the
  /// edge it belongs to; by any grip that moves the top-left corner, whatever
  /// should be standing still on the screen is drawn in two places in turn,
  /// which reads as the interface doubled. There is no telling WebKit to pin
  /// it elsewhere. So the bars are away for as long as it lasts, whichever
  /// grip it is — one behaviour rather than one per edge — fast, on
  /// `--chrome-fade`, and whatever the "hide the controls" setting says: that
  /// setting is about a pointer at rest, and this is the opposite of one. Like
  /// `tuning` it hides the bars **and nothing else**: the cursor is what is
  /// doing the dragging.
  ///
  /// It also covers the moment *before* such a move, when one is certain and
  /// only its size is not: a file opened over no picture (`curtain.bare`).
  /// There is nothing up yet to take away, so what this does there is keep
  /// the bars from arriving early — they come in once, after the move, rather
  /// than up, gone and back.
  unsteady = $derived(this.resizing || shapeState.gliding || curtain.bare);

  /// The window has just come to rest. What left for `unsteady` comes back
  /// over these `SETTLE_MS` rather than at once: the bars fade in because
  /// idling always did, and the surfaces that have no transition of their own
  /// — the end screen was the one measured, at full opacity in the frame the
  /// edge was let go — would otherwise be there a quarter of a second ahead of
  /// them.
  settling = $state(false);

  /// The bars were sent away for a fullscreen change and stay away until the
  /// viewer does something that raises them (`pokeUi`), in or out of
  /// fullscreen and whatever the "hide the controls" setting says. Only ever
  /// set when the host asks for it (`windowTransition.hushChrome`); this app's
  /// own transitions leave the bars alone.
  hushed = $state(false);

  /// The window is changing into the mini player or back (`miniUi`): what the
  /// interface shows changes in the frame the window does, with no fade. A fade
  /// begun at one size went on at the other, the full bars over the mini player
  /// or the mini player's controls over the full window.
  instant = $state(false);

  /// How long the bars take to fade in or out now, in ms: the viewer's speed for the window or for
  /// the mini player (`chrome-fade.ts`). `--chrome-fade` is written from it, with `instant` and
  /// `unsteady` over it, and `faded` waits for it.
  fadeMs = $derived(fadeFor(mini.on, windowPrefs.fade, windowPrefs.miniFade));

  /// The control bar alone is away: the settings' sheet is up and covers it
  /// (`SettingsDialog`). Not part of `idle`: the title bar stays.
  oscAway = $state(false);

  /// The bars are what is being looked at, not what is in the way: a
  /// fullscreen change brings them back by itself in both directions
  /// (`barsReturn`). Onboarding's preview sets it while it is up.
  showcase = $state(false);

  /// The glass bar's effect has not been drawn yet in this process (`warmupEffect`). Its first draw waits
  /// for the effect's pipeline, built on a thread from the start and on Windows ready about 2 s after it
  /// (KNOWN-ISSUES 100); drawn as the bar's first frame, that frame came up to a second late with the
  /// fade already over, the bar there in one step after a freeze (the owner, beta.81, a film at launch).
  glassCold = $state(true);

  /// The bars wait for the glass's first draw, done in a 4 px element of their own beside them
  /// (`warmupEffect`), so that the bars' own first frame finds it built and their fade runs from its
  /// start. A film opened in a glass look, until that draw is over: a frame or two after the window
  /// settles, nothing more.
  warming = $derived(this.glassCold && player.hasFile);

  /// The bars are away: the pointer rested and the setting allows it, a
  /// picture slider is being worked, the window is moving under them, the
  /// glass is being warmed up, or a fullscreen change sent them away.
  /// Everything that fades reads this.
  idle = $derived(this.tuning || this.unsteady || this.warming || this.hushed || (this.mayHide && this.pointerIdle));
}

export const chrome = new Chrome();

/// Measurements put off until a live resize ends, each once (KNOWN-ISSUES 75).
///
/// A window step on macOS waits for the page's frame, and a script that reads a
/// box (`getBoundingClientRect`, `offsetTop`, `clientWidth`, `scrollHeight`)
/// from a resize handler or an observer makes the engine lay the page out and
/// draw it once more inside that frame: about a quarter of the main thread
/// through a pinch, and the window took 46 steps a second on a 120 Hz display.
/// Everything measured that way stands under the bars, which are away for the
/// whole of a resize (`unsteady`), so it is measured once, at the release,
/// before they come back. What the page lays out by itself (CSS) follows the
/// window at every step as before.
const afterResize = new Set<() => void>();

/// True when `measure` has been put off because the window is being resized
/// by hand; it then runs once when the resize ends. The caller returns.
export function deferWhileResizing(measure: () => void): boolean {
  if (!chrome.resizing) return false;
  afterResize.add(measure);
  return true;
}

/// A measurement whose element went away (an effect's cleanup).
export function forgetDeferred(measure: () => void) {
  afterResize.delete(measure);
}

/// A slider on the bars is pressed: the bars stay up until it is let go, on a
/// release anywhere, a `pointercancel` or the window's blur (`slider-hold.ts`).
/// The release counts as a mouse move, so the hide delay starts from there.
/// Returns the way to let go by hand; calling it again does nothing.
export function holdBars(): () => void {
  chrome.slidersHeld++;
  return holdUntilRelease(window, () => {
    chrome.slidersHeld = Math.max(0, chrome.slidersHeld - 1);
    pokeUi();
  });
}

/// The host's report of a live resize by the pointer or a pinch (boot.ts).
export function setResizing(on: boolean) {
  chrome.resizing = on;
  holdWindowSize(on);
  if (on) return;
  const due = [...afterResize];
  afterResize.clear();
  for (const measure of due) measure();
}

/// The rest that hides the bars, counted from when they are on screen (`hide-countdown.ts`).
const hideCountdown = new HideCountdown(
  {
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    afterFrame: (fn) => requestAnimationFrame(() => fn()),
  },
  () => (chrome.uiVisible = false),
);
/// A file being opened owns the bars until it is on screen (`hide-countdown.ts` `OpenQuiet`).
const openQuiet = new OpenQuiet({
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
});
let fsTransitionTimer: ReturnType<typeof setTimeout> | undefined;


// macOS: the system window buttons live outside the DOM, so they have to be
// dimmed by a separate command in step with the title bar's CSS fade (0.25 s)
// — otherwise they hang around after the rest of the UI is gone. Shown
// immediately, hidden once the animation is over.
let winButtonsShown = true;
/// Settles when the last instruction sent to the traffic lights has actually
/// been carried out on the main thread — which is what the cursor waits for
/// (see `CURSOR_SETTLE_MS`), so it must always settle, including when the
/// instruction is superseded before it is sent.
let winButtonsSettled: Promise<void> = Promise.resolve();
/// Supersedes a delayed hide that has not been sent yet.
let winButtonsSeq = 0;
// The system file dialog: while it is open, the window is dimmed.

// Well inside the CSS fade (0.25 s): the native buttons cannot be faded, they
// vanish in one step, so matching the *end* of the animation makes them a
// lagging tail. Even mid-fade read as late — a hard cut is noticed at once
// while a fade is still visibly on its way out, so it has to land early to
// feel simultaneous. This is a taste knob; lower it further if they still
// linger, but not to 0, or they lead instead.
const WIN_BUTTONS_HIDE_MS = 40;

/**
 * Run something behind the system file dialog.
 *
 * The dialog dims the window while it is up, and on macOS the traffic lights
 * have to be hidden outright — they are native views *above* the webview, so no
 * HTML can cover them and they stay bright on top of the dimming. Every picker
 * in the player needs that, so the flag is set here rather than handed to each
 * of them: it was a hook on `open.svelte.ts` first, and the moment the track
 * pickers needed it too that would have been two hooks for one flag.
 */
export async function withFileDialog<T>(fn: () => Promise<T>): Promise<T> {
  chrome.fileDialogOpen = true;
  try {
    return await fn();
  } finally {
    chrome.fileDialogOpen = false;
  }
}

export function syncWindowButtons(hidden: boolean, immediate = false) {
  if (!IS_MAC) return;
  const seq = ++winButtonsSeq;
  const apply = async (visible: boolean) => {
    if (winButtonsShown === visible) return;
    winButtonsShown = visible;
    // The command answers with the one thing only the native side can know:
    // whether the pointer is on the traffic lights *now*, measured against
    // their real frames. `pointerInTitlebar` is a latch on the last mousemove
    // and cannot answer it — the webview stops receiving them the moment the
    // pointer crosses onto a button, so the latch is right while it is there
    // and stale forever after, which is what left the cursor on screen with
    // the rest of the chrome gone. The reply is therefore the authority, and
    // correcting the latch from it is the whole point of awaiting the call.
    const onButtons = await windowButtons({ visible }).catch(() => null);
    if (typeof onButtons === 'boolean' && onButtons !== chrome.pointerInTitlebar) {
      chrome.pointerInTitlebar = onButtons;
    }
  };
  if (!hidden) {
    winButtonsSettled = apply(true);
  } else if (immediate) {
    winButtonsSettled = apply(false);
  } else {
    winButtonsSettled = (async () => {
      await new Promise<void>((r) => setTimeout(r, WIN_BUTTONS_HIDE_MS));
      if (seq !== winButtonsSeq) return;
      await apply(false);
    })();
  }
}

/// Hiding the cursor trails the native button hide instead of racing it.
///
/// `set_buttons_visible` hides the traffic lights with `setHidden`, which asks
/// AppKit for a title-bar relayout — and a relayout resets the window's cursor
/// rectangles, which puts the arrow back. Applied together with `idle`, our
/// `cursor: none` was therefore undone ~40 ms after it landed, and with the
/// pointer standing still nothing re-applied it: the cursor blinked once and
/// then simply stayed. It reads as a windowed-only bug because in fullscreen
/// `set_buttons_visible` declines to act at all, so there is no relayout to
/// undo it — but nothing here ever looked at fullscreen.
///
/// This used to be one flat 200 ms covering the 40 ms button timer, the command
/// round-trip, the hop to the main thread and the relayout — four unbounded
/// costs behind one guessed number, and a machine busy decoding is exactly
/// where it runs out: the arrow then stays until the pointer is moved, which is
/// how the bug was reported. So the wait is *causal* now — `winButtonsSettled`
/// resolves only once the main thread has run `set_buttons_visible` — and this
/// constant covers the one thing left afterwards, AppKit resetting the cursor
/// rectangles in its own layout pass.
///
/// That account is version 1's, where `cursor: none` was WebKit's and hid the arrow. In version 2 on a Mac
/// it hides nothing (Skathi draws `none` as the arrow), so the hide itself is the host's "hidden until the
/// mouse moves" (`windowCursorRest`), which no cursor-rectangle reset undoes; the wait is kept so the two
/// systems' class and the host's call land at the same moment.
const CURSOR_SETTLE_MS = 120;
/// …and a ceiling on the causal wait. The reply comes back over IPC and through
/// the main thread's event loop, and a cursor that never hides again because
/// one of those was lost would be a worse failure than the race this replaced.
const CURSOR_WAIT_CEILING_MS = 600;
let cursorTimer: ReturnType<typeof setTimeout> | undefined;
/// Only the newest attempt may hide the cursor (latest.ts's rule, hand-written
/// here because the wait is a promise the effect did not create).
let cursorRun = 0;

function cursorEffect() {
  $effect(() => {
    clearTimeout(cursorTimer);
    const run = ++cursorRun;
    // `always` hides on the pointer's own idle, so the cursor can go while a bar
    // the viewer asked to keep stays up; the default follows the chrome.
    const mode = windowPrefs.cursorHide;
    // `tuning` and `unsteady` hide the bars under a pointer that is busy
    // dragging, so they are taken back out here: that cursor must stay.
    // `hushed` where the setting would never hide the bars (a window, with
    // "only in fullscreen") is not a rest of the pointer either: it keeps it.
    const rested =
      mode === 'always'
        ? chrome.pointerIdle
        : mode === 'controls' &&
          chrome.idle &&
          !chrome.tuning &&
          !chrome.unsteady &&
          !chrome.warming &&
          !(chrome.hushed && !chrome.mayHide);
    if (!rested || chrome.pointerInTitlebar) {
      // Showing it again is never delayed: that half is a response to the
      // pointer moving, and any lag there is felt immediately.
      chrome.cursorHidden = false;
      return;
    }
    // Windows has no native chrome to relay out, so there is nothing to wait for.
    if (!IS_MAC) {
      chrome.cursorHidden = true;
      return;
    }
    // `winButtonsSettled` is read a microtask late, not here: the effect that
    // writes it runs in this same flush, and which of the two was created
    // first is not something the cursor should depend on.
    void Promise.resolve()
      .then(() =>
        Promise.race([
          winButtonsSettled,
          new Promise<void>((r) => setTimeout(r, CURSOR_WAIT_CEILING_MS)),
        ]),
      )
      .then(() => {
        if (run !== cursorRun) return;
        cursorTimer = setTimeout(() => {
          if (run !== cursorRun) return;
          chrome.cursorHidden = true;
          // `cursor: none` alone leaves the arrow on a Mac (`windowCursorRest`).
          windowCursorRest();
        }, CURSOR_SETTLE_MS);
      });
  });
}

function windowButtonsEffect() {
  $effect(() => {
    // Overlays dim the window, but the traffic lights are native views ABOVE
    // the webview and no HTML can cover them: they stay bright on top of the
    // dimming and read as a z-index bug. So hide them explicitly, immediately.
    const overlay = chrome.sheetOpen || chrome.fileDialogOpen;
    // Fullscreen is deliberately *not* excluded here, though macOS owns the
    // chrome there. This call is the only record of whether the buttons are
    // meant to be on screen, and the native side replays that record after
    // rebuilding the title bar on the way out of fullscreen (`BUTTONS_VISIBLE`
    // in macos_chrome.rs). Excluding fullscreen left the record saying "visible"
    // the whole time, so leaving fullscreen while idle flashed the traffic
    // lights on and this effect hid them again a frame later.
    //
    // Sending it is safe because the native side keeps the two apart: it stores
    // the intent, then declines to *act* on a hide while fullscreen — otherwise
    // the idle timer emptied the strip the user had just pulled down.
    // Mini hides them outright: in a 420px window the traffic lights sit on top
    // of the picture, and the way out is the button drawn in the corner.
    syncWindowButtons(overlay || chrome.idle || mini.on, overlay || mini.on);
  });
}

// While the window is resizing, mpv's child window relayouts a frame or two
// behind its parent — the transparent area falls through to the desktop. The
// veil (above the whole UI, so control jumps are hidden too) masks the
// artifact; it is released adaptively, shortly after the last resize event,
// with the timeout only as a safety ceiling.
// Release order: the shutter hides first (the main window beneath it already
// wears the black veil), then the veil dissolves — the seam is invisible.
export function releaseVeil() {
  clearTimeout(fsTransitionTimer);
  void hideShutter();
  chrome.fsTransition = false;
}

/// Re-arm the release. The resize listener calls this on every event so the
/// veil comes down ~2 frames after the last one; the 500 ms armed by `fsVeil`
/// is only a ceiling for a transition that produces no resize at all.
///
/// It has to be the *same* timer, which is why this is exported rather than
/// left to the caller: while the page kept a timer of its own, canceling the
/// adaptive release did not cancel the ceiling, so a resize that ran long had
/// its veil taken away from underneath it.
export function scheduleVeilRelease(ms: number) {
  clearTimeout(fsTransitionTimer);
  fsTransitionTimer = setTimeout(releaseVeil, ms);
}

function fsVeil() {
  chrome.fsTransition = true;
  scheduleVeilRelease(500);
}

// Wait until the veil frame is ACTUALLY on screen before resizing the window.
// Otherwise the resize starts before the veil's first paint and Windows
// briefly shows a stretched buffer with the old layout (controls "jump" up
// and to the left). A black frame stretches into black — no visible artifact.
async function presentVeil() {
  fsVeil();
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  await new Promise<void>((r) => setTimeout(r, 30));
}

// Monitor-sized shutter window: the last 1-2 DWM composition frames (the old
// window buffer blended with new content) cannot be hidden from inside the
// window at all — so a separate black always-on-top window covers them for
// the duration of the resize.
async function showShutter() {
  try {
    const shutter = await veilWindow();
    if (!shutter) return;
    const mon = await currentMonitor();
    // While we were fetching the monitor (several IPC calls), a resize event
    // may already have released the veil. Showing the shutter now is not an
    // option: releaseVeil will not come again, and a monitor-sized black
    // window (alwaysOnTop, focusable: false) would hang there forever with
    // nothing left to close it.
    if (!chrome.fsTransition) return;
    if (mon) {
      await shutter.setPosition(new PhysicalPosition(mon.position.x, mon.position.y));
      await shutter.setSize(new PhysicalSize(mon.size.width, mon.size.height));
    }
    await shutter.show();
    // ...and once more after show(), for the same reason.
    if (!chrome.fsTransition) {
      await shutter.hide();
      return;
    }
    await shutter.setAlwaysOnTop(true);
  } catch (e) {
    console.warn('shutter show failed:', e);
  }
}

async function hideShutter() {
  try {
    const shutter = await veilWindow();
    await shutter?.hide();
  } catch {
    // not critical
  }
}

// The veil and shutter exist for DWM composition artifacts. macOS has its own
// reason and its own mask: AppKit animates snapshots of the window, which catch
// mpv's view and the web view mid-change (a stretched picture, the title bar
// twice), so the native side takes the whole content off the screen before the
// transition and brings it back after — see "Masking the fullscreen transition"
// in macos_chrome.rs. Masking here, rather than leaving it to the native
// `toggleFullScreen:` override, saves that one deferral.
async function maskFullscreenTransition() {
  if (IS_MAC) {
    await windowFullscreenMask().catch(() => {});
    return;
  }
  // The viewer turned the dark off (`windowPrefs.fsMask`, Windows only): the
  // transition is instant and shows what the veil was there to hide.
  if (!windowPrefs.fsMask) return;
  // The shutter color must match the veil (the release relies on an
  // invisible seam between them) — announce it before show().
  await setVeilColor(chrome.startScreen ? '#101016' : '#000').catch(() => {});
  await presentVeil();
  await showShutter();
}

export async function toggleFullscreen() {
  // Leaving mini on the way in: `toggleMini` does the same in reverse, and
  // without it fullscreen would restore to a thumbnail in the corner.
  if (mini.on) await toggleMini();
  if (fullscreenRequests.current()) {
    await exitFullscreen();
    return;
  }
  hushForTransition(false);
  await fullscreenRequests.request(true);
}

/// Into fullscreen and never out of it (the command line's `-f`).
export async function enterFullscreen() {
  if (!fullscreenRequests.current()) await toggleFullscreen();
}

export async function exitFullscreen() {
  if (!fullscreenRequests.current()) return;
  hushForTransition(true);
  await fullscreenRequests.request(false);
}

/// The fullscreen state asked for last, decided before anything waits
/// (fullscreen-request.ts): a second press during the veil, or during the
/// transition itself, is decided against it rather than the mirror.
const fullscreenRequests = new FullscreenRequests({
  mirror: () => chrome.fullscreen,
  setMirror: (on) => (chrome.fullscreen = on),
  // A host that queues the requests itself (`windowTransition.queued`) gets
  // them in the same tick, without the page's veil.
  prepare: () => (windowTransition.queued ? null : maskFullscreenTransition()),
  send: async (on) => {
    // macOS: the native side takes the title-bar toolbar off before the
    // transition starts, not inside it — see `window_enter_fullscreen`.
    if (on && IS_MAC && (await windowEnterFullscreen().catch(() => false))) return;
    await mainWindow.setFullscreen(on);
  },
});

/// While a fullscreen request has not been answered, the window's own state is
/// not news: `boot.ts` leaves the mirror alone on a resize then.
export function fullscreenPending(): boolean {
  return fullscreenRequests.pending();
}

/// The state a toggle is decided against (the title bar's double click).
export function fullscreenWanted(): boolean {
  return fullscreenRequests.current();
}

/// Seek popup: "24:01 / 53:34" plus a thin progress bar. The position is
/// optimistic rather than read from timePos (which mpv only updates a frame
/// or two after the seek), otherwise the popup lags one step behind.

/// The surfaces the pointer may rest on without the chrome fading out from
/// under it, and the flag each one raises.
///
/// Every one of them sets its flag on `mouseenter` and clears it on
/// `mouseleave`, which is edge-triggered state: a single lost `mouseleave`
/// pins the chrome on screen **permanently**, because nothing else ever writes
/// the flag back. And they do get lost — the pointer crossing onto the macOS
/// traffic lights or out through the title bar, a native window drag taking
/// the mouse away mid-hover, the window changing space or application while a
/// control is hovered, an element leaving the DOM under the pointer (the room
/// chip is behind `{#if wire.on}`). The reported symptom is the interface
/// hanging there with the pointer nowhere near it, and the workaround people
/// find by themselves is telling: hover the bar and leave it again, which is
/// nothing but delivering the `mouseleave` by hand.
///
/// So the flags are reconciled against the mouse position on every move — the
/// one signal that is never stale. One `closest` for all three, since they do
/// not nest: the chip and the OSC are siblings of the bar, not children.
const HOVER_SURFACES = '.osc, .topbar, .roomchip';

function reconcileHover(e: MouseEvent) {
  const el = e.target instanceof Element ? e.target.closest(HOVER_SURFACES) : null;
  const osc = el?.classList.contains('osc') ?? false;
  const bar = el?.classList.contains('topbar') ?? false;
  const chip = el?.classList.contains('roomchip') ?? false;
  if (osc !== chrome.oscHover) chrome.oscHover = osc;
  if (bar !== chrome.barHover) chrome.barHover = bar;
  if (chip !== chrome.chipHover) chrome.chipHover = chip;
}

/// The pointer is known to be off every surface of the player (it is in another window of ours).
function clearHover() {
  if (chrome.oscHover) chrome.oscHover = false;
  if (chrome.barHover) chrome.barHover = false;
  if (chrome.chipHover) chrome.chipHover = false;
  if (chrome.pointerInTitlebar) chrome.pointerInTitlebar = false;
}

/// Until when a poke is not activity (`hushForTransition`).
let hushUntil = 0;
/// Which fullscreen change the bars were last sent away for: only the newest
/// one may bring them back.
let hushRun = 0;

/**
 * The bars go before a fullscreen change and stay away after it, when the host
 * asks for that (`windowTransition`). Synchronous, so that it is in before the
 * key or click that started the change raises the bars itself — and that poke,
 * like the pointer report the window's move under a resting pointer produces,
 * falls inside `graceMs` and is not taken for activity.
 *
 * **With a film they stay away in both directions until the viewer does
 * something** (`pokeUi`): a bare picture is what a fullscreen change leaves,
 * out as well as in. They come back by themselves (`barsReturn`) on the way out
 * for a viewer who set them never to hide, and where there is no picture to
 * leave bare: onboarding's preview, whose bars are the
 * thing on show, in both directions, and the start screen on the way out, a
 * window that would otherwise stand without its title bar, because Escape, F
 * and a double click move nothing and the pointer may be outside the window
 * fullscreen shrank back to. Then the change ends as any activity does, and not
 * before the host says the transition is over (`windowTransition.settled`), or
 * the bars would ride the shrinking window.
 */
function hushForTransition(leaving: boolean) {
  if (!windowTransition.hushChrome) return;
  windowTransition.begin?.();
  chrome.hushed = true;
  chrome.uiVisible = false;
  hideCountdown.stop();
  hushUntil = performance.now() + windowTransition.graceMs;
  const run = ++hushRun;
  const never = windowPrefs.autoHide === 'never';
  if (!barsReturn(leaving, { showcase: chrome.showcase, startScreen: chrome.startScreen, never })) return;
  const rest = windowTransition.settled
    ? windowTransition.settled()
    : new Promise<void>((r) => setTimeout(r, windowTransition.graceMs));
  void rest.then(() => {
    // A newer change owns the bars now, or the viewer already raised them.
    if (run !== hushRun || !chrome.hushed) return;
    chrome.hushed = false;
    pokeUi();
  });
}

/// The bars stand only by a wake (the window's focus, the page made visible), nothing the viewer did since.
let wokeOnly = false;

export function pokeUi(e?: MouseEvent) {
  // The pointer in the settings' window or a menu's is not over the player, though the event comes to
  // `<main>`: it held the mini player's controls up while it moved there and let them go while it rested,
  // in and out under the settings (the owner, beta.85). Its coordinates are that window's, too: read here,
  // they latched `pointerInTitlebar` and the hover flags for a place in the player that was never pointed at.
  if (e && inOwnWindow(e.target)) {
    // Not over the player is also the way back for a hover flag whose `mouseleave` was lost (a native
    // drag of the title bar): this move used to clear it through `reconcileHover`.
    clearHover();
    return;
  }
  // The viewer's own: a file being opened no longer keeps a wake from raising the bars.
  openQuiet.input();
  wokeOnly = false;
  raiseUi(e);
}

/// The bars up for the hide delay, for whatever raised them (`pokeUi`, a wake, a file opened).
function raiseUi(e?: MouseEvent) {
  // What the window's change into the mini player or back does under a resting pointer (a focus, the
  // key or the click that started it, a pointer report as the window moves) is not the viewer's.
  if (performance.now() < miniQuietUntil) return;
  if (chrome.hushed) {
    if (performance.now() < hushUntil) return;
    chrome.hushed = false;
  }
  if (e) {
    // A boolean, not a coordinate: it only changes when the border is
    // crossed, otherwise reactivity would churn on every mouse move.
    const inTop =
      IS_MAC && e.clientY <= TITLEBAR_STRIP && e.clientX <= MAC_BUTTONS_WIDTH;
    if (inTop !== chrome.pointerInTitlebar) chrome.pointerInTitlebar = inTop;
    reconcileHover(e);
  }
  // On screen already, the time counts from here; coming up, from their first
  // frame; held away, from the end of the hold (`hide-countdown.ts`).
  const up = !chrome.idle;
  chrome.uiVisible = true;
  // The viewer's choice (`HideDelay`), read per poke so a change in the
  // settings applies from the next mouse move without a restart.
  hideCountdown.poke(Math.max(windowPrefs.hideDelay, STOP_MS), { held: chrome.unsteady || chrome.warming, up });
}

// ---- The mini player's way in and out ------------------------------------

/// How long after the mini player has its frame a poke is still taken for the change's own: the focus
/// and pointer reports of the window's swap reach the page tens of milliseconds after the frame.
const MINI_QUIET_MS = 400;
/// Until when a poke is not activity because the window is changing mode (`Infinity` while it runs).
let miniQuietUntil = 0;
/// The mini player's controls were sent away on the way in, and nothing has raised them since.
let miniHush = false;

function instantFor(frames: number) {
  chrome.instant = true;
  const run = ++instantRun;
  const step = (n: number) => {
    if (run !== instantRun) return;
    if (n <= 0) chrome.instant = false;
    else requestAnimationFrame(() => step(n - 1));
  };
  step(frames);
}
let instantRun = 0;

/**
 * The mini player opens with its controls away, whatever was up in the window
 * (the owner, 2026-12-03): the picture alone, and the controls with the next
 * thing the viewer does over it, a move of the pointer or a key (`pokeUi`), as
 * after a fullscreen change. It used to open with them up for the hide delay on
 * a Mac (the click or key that opened it had raised them), and on Windows with
 * the picture first and the controls a moment later. A viewer who set the
 * controls never to hide keeps them. The way out shows the full window's
 * controls from its first frame, as any action does; the mini player's go with
 * its layout, in the same frame.
 */
miniUi.entering = () => {
  miniQuietUntil = Infinity;
  chrome.instant = true;
  instantRun++;
  if (windowPrefs.autoHide === 'never') return;
  miniHush = true;
  hushRun++;
  hushUntil = 0;
  chrome.hushed = true;
  chrome.uiVisible = false;
  hideCountdown.stop();
};
miniUi.leaving = () => {
  miniQuietUntil = Infinity;
  chrome.instant = true;
  instantRun++;
};
// Back in the window the controls stay away until the viewer moves the pointer or presses a key (the
// owner, 2026-12-03), as on the way in: the click or the key that left is not a poke, and the swap's own
// pointer reports are swallowed by `miniQuietUntil`. Controls set never to hide come back at once.
miniUi.left = () => {
  hideCountdown.stop();
  miniHush = false;
  if (windowPrefs.autoHide === 'never') {
    chrome.hushed = false;
    chrome.uiVisible = true;
    return;
  }
  hushRun++;
  hushUntil = 0;
  chrome.hushed = true;
  chrome.uiVisible = false;
};
miniUi.settled = () => {
  miniQuietUntil = performance.now() + MINI_QUIET_MS;
  // Two frames: the first one at the new size may still be laid out at the old.
  instantFor(2);
};

/**
 * A file opened from nothing (the start screen, or a launch with a file): the
 * bars start away, as after a fullscreen change, and come with the first thing
 * the viewer does — a mouse move, a key, a touch (`pokeUi`). They used to be up
 * from the poke the start screen had left, so their first fade-in landed on the
 * file's load and its first frames.
 */
export function quietUi() {
  hideCountdown.stop();
  chrome.uiVisible = false;
}

/// One of the open verbs is opening a file (`loadFiles`' `beforeLoad`): until it is on screen, a wake is
/// the open's and not the viewer's, and whether the bars come up for it is the setting's
/// (`windowPrefs.barOnOpen`). The queue moving on is no open and does not come here.
export function fileOpening() {
  openQuiet.opening(windowPrefs.barOnOpen);
}

/// The file is there (`filename`, after `quietUi` when it came over nothing). With the setting on and an
/// open behind it, the bars come up now: once their hold is over, from their first frame, for the whole
/// delay (`hide-countdown.ts`).
export function fileArrived() {
  const what = openQuiet.arrived(chrome.unsteady || chrome.warming);
  if (what === 'show') raiseUi();
  else if (what === 'quiet' && wokeOnly) quietUi();
}

/// The open failed: no file is coming.
export function fileOpenFailed() {
  openQuiet.failed();
}

/**
 * Coming back to the window counts as a poke.
 *
 * Switching spaces or activating the window makes AppKit rebuild what it draws
 * — and, as with the traffic-light relayout above, that puts the arrow back
 * without sending a single mousemove, so `cursor: none` is dropped and nothing
 * re-applies it: the cursor sits over the video until the pointer is moved.
 * Raising the chrome here restarts the idle cycle from the top, and the class
 * goes back on as a style change, which is a thing WebKit *does* answer with a
 * cursor update while the pointer stands still (it is how the cursor comes to
 * be hidden at all).
 *
 * The visible cost is the bars appearing for `windowPrefs.hideDelay` when you
 * switch to the player, which is the same thing that happens when you touch the mouse.
 */
function wakeEffect() {
  $effect(() => {
    const wake = () => {
      if (document.visibilityState === 'hidden') return;
      // At a launch with a file or a hand-off the window's activation is the open's, not the viewer's
      // (KNOWN-ISSUES 100): whether the bars come up is `fileArrived`'s, from the setting.
      if (openQuiet.quiet) return;
      raiseUi();
      wokeOnly = true;
    };
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  });
}

// ---- Custom title bar (window without system decorations) ----

// Windows: titlebar drag/maximize is ours, instead of data-drag-region
// (macOS keeps the stock attribute). Tauri's built-in script calls
// internal_toggle_maximize on double click, and tao's set_maximized does not
// clear the fullscreen state: the window visibly leaves fullscreen, but
// isFullscreen() keeps answering true — the mirror and the fullscreen button
// get stuck. Our handler exits fullscreen honestly via exitFullscreen (and
// does not let a fullscreen window be dragged by the titlebar).
//
// With a file open, the double click is fullscreen, the same as on the
// picture: the bar is a gradient over the video, and a viewer who maximized
// from it took that for fullscreen and tried to leave with a double click on
// the picture — which went into real fullscreen and back out to maximized,
// never to the window they started from. A window already maximized (Snap,
// Win+Up, the button) is restored, so a double click always leads back.
export function onTitlebarMouseDown(e: MouseEvent) {
  if (IS_MAC || e.button !== 0 || e.target !== e.currentTarget) return;
  if (e.detail !== 1 && e.detail !== 2) return;
  e.preventDefault();
  if (e.detail === 2) {
    if (fullscreenWanted()) void exitFullscreen();
    else if (player.hasFile && !chrome.isMaximized) void toggleFullscreen();
    else void mainWindow.toggleMaximize();
  } else if (!chrome.fullscreen) {
    void mainWindow.startDragging();
  }
}

/**
 * A press on a dialog's backdrop where the title bar is: the window is dragged
 * rather than the dialog closed. The backdrop covers the whole window, title
 * bar included, so with the settings open the first press on the bar used to
 * close them and only the second one moved the window. Returns whether it took
 * the press, so the backdrop can let the click that follows go.
 */
export function dragFromTitleStrip(e: MouseEvent): boolean {
  if (e.button !== 0 || e.target !== e.currentTarget || e.clientY > TITLEBAR_STRIP) return false;
  if (chrome.fullscreen || mini.on) return false;
  e.preventDefault();
  void mainWindow.startDragging();
  return true;
}

export function minimizeWindow() {
  void mainWindow.minimize();
}

export function closeWindow() {
  // destroy(), not close(): close() raises CloseRequested, where the libmpv
  // plugin tears mpv down while the window is still on screen (see the
  // onCloseRequested note in onMount). Destroying directly keeps the last
  // video frame alive into the DWM close animation.
  flushPosition();
  void mainWindow.destroy();
}

export function startResize(
  dir: 'East' | 'North' | 'NorthEast' | 'NorthWest' | 'South' | 'SouthEast' | 'SouthWest' | 'West',
) {
  void mainWindow.startResizeDragging(dir);
}

/// Breathing space between the title and whichever cluster it reaches first.
/// Added to the measurement rather than to the CSS, so the number lives in
/// one language only.
const BAR_TITLE_GAP = 16;


function barSideEffect() {
  $effect(() => {
    const sides = [chrome.brandEl, chrome.chromeEl].filter((el): el is HTMLElement => !!el);
    if (!sides.length) return;
    const widths = new Map<Element, number>();
    const publish = () => {
      chrome.barSide = Math.max(...widths.values()) + BAR_TITLE_GAP;
    };
    const measure = () => {
      for (const el of sides) widths.set(el, el.getBoundingClientRect().width);
      publish();
    };
    measure();
    // The observer's own sizes: reading a box from its callback lays the page
    // out once more (`deferWhileResizing`).
    const observer = new ResizeObserver((entries) => {
      if (deferWhileResizing(measure)) return;
      for (const e of entries) widths.set(e.target, observedSize(e).width);
      publish();
    });
    for (const el of sides) observer.observe(el);
    return () => {
      observer.disconnect();
      forgetDeferred(measure);
    };
  });
}

/**
 * Start the shell's four standing effects. **Must be called from a component's
 * initialization.**
 *
 * A bare `$effect` at the top level of a `.svelte.ts` throws `effect_orphan`
 * the moment the module is imported, and `svelte-check` says nothing about it —
 * the module type-checks perfectly and the app dies on load. (Measured against
 * the real compiler: `compileModule` emits `$.user_effect(…)` at module scope,
 * and importing the result throws.) `scripts/check-runes.mjs` is the gate.
 *
 * A block body rather than `const f = () => $effect(…)`: the compiler rejects
 * that outright with "`$effect()` can only be used as an expression statement".
 */
/// As long as the bars take to fade in, which is what it is matching.
const SETTLE_MS = 250;

let settleTimer: ReturnType<typeof setTimeout> | undefined;
let wasUnsteady = false;

function settleEffect() {
  $effect(() => {
    const now = chrome.unsteady;
    if (now) {
      clearTimeout(settleTimer);
      chrome.settling = false;
    } else if (wasUnsteady) {
      chrome.settling = true;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => (chrome.settling = false), SETTLE_MS);
    }
    wasUnsteady = now;
  });
}

/// A hold over the bars pauses the rest that hides them, and its end lets it run
/// from the bars' first frame (`hide-countdown.ts`).
function holdEffect() {
  $effect(() => {
    const held = chrome.unsteady || chrome.warming;
    untrack(() => {
      if (held) {
        hideCountdown.hold();
        openQuiet.hold();
      } else {
        hideCountdown.release();
        openQuiet.release();
      }
    });
  });
}

/// The glass bar's effect drawn once ahead of the bar (`chrome.warming`): a 4 px element with the bar's
/// `--shading` (Overrides.svelte `.start-glass`, as under onboarding's start cover, shell/start-cover.ts)
/// in the window's bottom-left corner, under its rounding, for two frames, once in a process. Not before
/// the window has stopped moving and the curtain has its picture (`chrome.unsteady`): on Windows that wait
/// is the host's size jump, which takes the page's frames, and a frame held by the build there kept the
/// window black until it was over. A look without the glass has nothing to build.
let warmEl: HTMLElement | null = null;
let warmTimer: ReturnType<typeof setTimeout> | undefined;

function glassWarmed() {
  clearTimeout(warmTimer);
  warmEl?.remove();
  warmEl = null;
  chrome.glassCold = false;
}

function warmupEffect() {
  $effect(() => {
    if (!chrome.warming || chrome.unsteady || warmEl) return;
    if (!document.documentElement.matches("[data-glass='slang']")) return glassWarmed();
    warmEl = document.createElement('div');
    warmEl.className = 'start-glass';
    warmEl.setAttribute('style', 'position:fixed;left:0;bottom:0;width:4px;height:4px;pointer-events:none');
    (document.body ?? document.documentElement).append(warmEl);
    // The frame that draws it, then the one after it, which comes only once that one is done.
    requestAnimationFrame(() => requestAnimationFrame(glassWarmed));
    // Frames that never come do not keep the bars away.
    warmTimer = setTimeout(glassWarmed, 3000);
  });
}

export function initChrome() {
  cursorEffect();
  windowButtonsEffect();
  wakeEffect();
  barSideEffect();
  settleEffect();
  holdEffect();
  warmupEffect();
  followEffect();
}

/// The host sizes a film's picture with the window through a live resize by
/// itself; the mini player's stays where the page places it (KNOWN-ISSUES 75).
function followEffect() {
  $effect(() => {
    void windowPictureFollows({ on: !mini.on }).catch(() => {});
  });
}
