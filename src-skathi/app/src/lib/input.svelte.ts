/**
 * Everything the viewer does with a key, a wheel or a pointer, and where it
 * goes.
 *
 * Three surfaces, one rule between them: **while casting, the window is a
 * remote**. Playback keys drive the television, the wheel is its volume, and
 * the local-only concepts — the frame, the zoom, the loop, the speed, the
 * delays — refuse out loud rather than silently acting on a player nobody is
 * watching.
 *
 * That rule is no longer *spelled* here, which is the point: it lives in
 * `playback.svelte.ts`, whose verbs route themselves and whose table says, for
 * every action, whether a session can carry it. This file went back to
 * deciding *which* thing the viewer asked for; who answers is not its business.
 * The one branch it keeps is the click, because there the two transports want
 * genuinely different gestures rather than the same gesture aimed elsewhere.
 *
 * It needs no hooks into the page, and that is what the surrounding modules are
 * for: the overlay stack (`overlays`), the shell (`chrome`), the opening flow
 * (`open`) and the end-of-file offer (`endscreen`) all answer for themselves, so
 * this file only has to decide *who* is asked.
 */

import { clickAction, doubleInForce } from './video-click';
import { demo } from './demo.svelte';
import { habitsPauseKey, panelKey } from './onboarding-steps';
import { finishOnboarding, onboarding, primaryStep, tryPause, tryingHabits, tryScrub } from './onboarding.svelte';
import { doubleClickTime } from '$host/input';
import { mainWindow } from '$host/window';

import { ActivationGate } from './activation';
import { chrome, closeWindow, exitFullscreen, pokeUi, toggleFullscreen } from './chrome.svelte';
import { backToStart } from './start-screen.svelte';
import { copiesSelection, dropStraySelection, inTextField } from './dom';
import { endOfFile, openFromEnd, refuseAutoSkip, takeSkip } from './endscreen.svelte';
import { menuTakesSettings } from './app-menu';
import { actionFor, chordOf, isDigitJump, type ActionId } from './keys.svelte';
import { toggleLeveling } from './leveling.svelte';
import { openFileDialog, openLinkDialog } from './open.svelte';
import { closeContextMenu, closeTopmost, dismissTopmostOnClick, openSettings, overlays, toggleInfo } from './overlays.svelte';
import { settingsHaveKey } from './settings-place.svelte';
import { menuLog } from './menu-log';
import {
  advance,
  setSpeed,
  showTime,
  stepSpeed,
  nudgeVolume,
  playback,
  refusedBySession,
  seekBy,
  seekFraction,
  stepChapter,
  stepFrame,
  toggleMute,
  togglePause,
} from './playback.svelte';
import { DELAY_STEP, clearAbLoop, cycleAbLoop, cycleLoop, player } from './player.svelte';
import { copyScreenshot, saveScreenshot } from './screenshot';
import { scrubBy } from './seek.svelte';
import { seekSteps } from './seek-steps.svelte';
import { ADJUST_KEY_STEP, nudgeAdjust, resetAdjust } from './picture-adjust.svelte';
import { cycleUpscale } from './upscale.svelte';
import { trashCurrentFile } from './trash';
import { cycleSubs, nudgeDelayHere, nudgeSubScale, toggleSecondSubs, toggleSubs } from './tracks.svelte';
import { mini, toggleMini, toggleWindowShape, windowPrefs } from './window-prefs.svelte';
import { isZoomed, panBy, resetZoom, zoomAt } from './zoom.svelte';
import { zoomStep } from './zoom-step';
import { SpeedWheel, WheelGesture, speedModHeld, systemInverted, unshiftSideways, wheelFeel, type WheelFeel, type WheelInput, type WheelMode } from './wheel';
import { IS_MAC } from './platform';

/// Set once from the system rather than guessed: the cast click path waits it
/// out, and a constant would be wrong on a machine where the interval was
/// changed. 500 ms is the right default on both platforms if the call fails.
let doubleClickMs = 500;

export async function loadDoubleClickInterval() {
  const ms = await doubleClickTime().catch(() => 0);
  if (ms > 0) doubleClickMs = ms;
}

/**
 * When the window was last brought forward by a click, so that the click is
 * not also taken as a command.
 *
 * On macOS a click on an inactive window normally only activates it, and the
 * window's `acceptFirstMouse` turns that off — deliberately, because every way
 * of moving this window goes through the webview (`data-drag-region` on
 * the bar, `startDragging` from the picture; `movableByWindowBackground` is off
 * in macos_chrome.rs), so without it the first press on an inactive window was
 * simply lost and the window could not be dragged until it had been clicked
 * once. Worst in the mini player, which spends its life next to another app.
 *
 * But the convention behind the default is right about one thing: the click
 * that brings a window forward is not a request to pause. Pausing on it is a
 * surprise every time, and a double click meant as "fullscreen" ended paused
 * whenever one of its two clicks was the activating one. So a click on the
 * picture is a command only once the window has been the active one for the
 * system's double-click interval — the same span the double click needs, which
 * is how a double click on an inactive window goes straight to fullscreen with
 * no pause in between. To pause an inactive player, click it and click again.
 *
 * Two signals, because the order WebKit delivers them in is not one to rely
 * on. Read from WebKit's source rather than measured: the activating click
 * reaches the page *before* the page is told it is focused — the activity-state
 * change is dispatched at the end of the run-loop turn, the mouse event inside
 * it — so at that click `document.hasFocus()` is still false, and that is the
 * one moment it is. The `focus` event covers the other order, should that be
 * the one that holds, and activation by other means; its cost, a click within
 * half a second of ⌘-Tab doing nothing, is visible and repeatable, which a
 * pause on the activating click was not.
 *
 * macOS only. Windows delivers the activating click to the application, and
 * the player has always acted on it there.
 */
const activation = new ActivationGate(IS_MAC);

export function initInput(): () => void {
  const onFocus = () => activation.activated(performance.now());
  // Capture, so that a control stopping its own press cannot leave the
  // previous one recorded.
  const onPress = (e: PointerEvent) => {
    if (e.button === 0) pressTarget = e.target;
    dropStraySelection(e.target, window.getSelection?.());
  };
  window.addEventListener('focus', onFocus);
  window.addEventListener('pointerdown', onPress, true);
  return () => {
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('pointerdown', onPress, true);
  };
}

function clickActivatesWindow(): boolean {
  return activation.swallows(performance.now(), document.hasFocus(), doubleClickMs);
}

/// A drag or a pan just ended, so the click that follows is its tail rather than
/// a press on the video. Cleared by the next pointerdown rather than by a timer:
/// a drag longer than the timer cleared it before the click arrived, and the
/// window toggled pause at the end of the drag.
let suppressNextClick = false;

export function armClickSuppression() {
  suppressNextClick = true;
}

export function clearClickSuppression() {
  suppressNextClick = false;
}

/// Whether the click being handled is the tail of a drag. For a surface over
/// the video whose own click means something — the end screen's backdrop
/// cancels the countdown — and which would otherwise act on the click a
/// window drag ends with. Reads the flag without clearing it: the click goes
/// on to `onVideoClick`, which does.
export function clickEndsDrag(): boolean {
  return suppressNextClick;
}

// Dragging the video area: without zoom it moves the window (5 px threshold, so
// a click stays a click); zoomed in, it pans the magnified region.
let videoDragStart: { x: number; y: number } | null = null;
let panning = false;
let panMoved = false;
let panLast: { x: number; y: number } | null = null;

/// The pending single-click toggle while casting, if any.
let castClickTimer: ReturnType<typeof setTimeout> | null = null;

/// Where the last press landed. A click and a double click belong to the
/// element the press was on, and the browser does not see it that way: it
/// sends `click` to the common ancestor of the press and the release, and
/// `dblclick` to wherever the release was. A double click on the Windows title
/// bar maximizes the window on its second press, the window grows before the
/// button comes up, and the release lands on the picture — which took the
/// double click for fullscreen and the click for a pause. The fullscreen mirror
/// stayed set over a window that had only maximized, and the next double click
/// on the bar went to leaving fullscreen instead of restoring: a flicker and a
/// window stuck at full size, every other time.
let pressTarget: EventTarget | null = null;

/// The gesture ended on, or inside, what it started on.
function releasedWherePressed(e: MouseEvent): boolean {
  return pressTarget instanceof Node && e.target instanceof Node && pressTarget.contains(e.target);
}

export function onVideoPointerDown(e: PointerEvent) {
  if (e.button !== 0 || !player.hasFile) return;
  // The picture itself, or a surface over it that stands in for the picture
  // (`data-drag-surface`: the end screen's backdrop, which covers all of it —
  // without it the window could not be moved once a file had ended).
  const target = e.target as HTMLElement | null;
  if (target !== e.currentTarget && target?.dataset.dragSurface === undefined) return;
  // While a television plays, the picture under the casting screen is a paused one nobody sees: a zoom
  // left from before the cast does not make the press a pan of it, and the window is dragged instead.
  if (isZoomed() && !playback.remote) {
    panning = true;
    panMoved = false;
    panLast = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    return;
  }
  if (chrome.fullscreen || chrome.isMaximized) return;
  videoDragStart = { x: e.clientX, y: e.clientY };
}

export function onVideoPointerMove(e: PointerEvent) {
  if (panning && panLast) {
    const mx = e.clientX - panLast.x;
    const my = e.clientY - panLast.y;
    panLast = { x: e.clientX, y: e.clientY };
    if (mx === 0 && my === 0) return;
    panMoved = true;
    panBy(mx, my);
    return;
  }
  if (!videoDragStart) return;
  const dx = e.clientX - videoDragStart.x;
  const dy = e.clientY - videoDragStart.y;
  if (dx * dx + dy * dy > 25) {
    videoDragStart = null;
    // The native drag loop swallows pointerup, but the click can still
    // arrive. The flag is cleared by the next pointerdown rather than by a
    // timer: a drag longer than the timer cleared it before the click
    // arrived, and the window toggled pause at the end of the drag.
    suppressNextClick = true;
    void mainWindow.startDragging();
  }
}

export function onVideoPointerUp(e: PointerEvent) {
  if (panning) {
    panning = false;
    panLast = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    // panning must not toggle pause with a trailing click
    if (panMoved) suppressNextClick = true;
  }
  videoDragStart = null;
}

export function onVideoClick(e: MouseEvent) {
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  // A click that dismisses a menu does not also pause: closing is what the
  // click was for.
  if (dismissTopmostOnClick()) return;
  if (e.target !== e.currentTarget || !releasedWherePressed(e)) return;
  // What the viewer gave the click to (`video-click.ts`): nothing, fullscreen at once (the second
  // click of a double click is not one), or the pause below.
  const does = clickAction(windowPrefs.clicks, e.detail);
  if (does === 'none') return;
  // The click that brought the window forward, or the second half of a double
  // click on it: not a command. See `activation`.
  if (clickActivatesWindow()) return;
  if (does === 'fullscreen') {
    void toggleFullscreen();
    return;
  }
  // Pause fires immediately, without waiting to see whether this is a double
  // click. Waiting for anything is not an option: the macOS double-click
  // threshold defaults to 500 ms, and any delay within it is exactly that
  // much delay on the player's most frequent action. The double click still
  // works: the browser sends click, click, dblclick, so the second click
  // cancels the first one's pause (togglePlayback goes through `cycle`, i.e. it
  // is idempotent in pairs) and dblclick is left to do fullscreen alone. The
  // old scheme with a 175 ms timer was worse twice over: both a delay and a
  // false trigger — 175 ms is below the system threshold, so an ordinary
  // double click toggled pause one extra time.
  //
  // A DELIBERATE TRADE-OFF, not an oversight. The trick is free only in the
  // "pause it" direction: the frame freezes and moves on, nothing is lost.
  // The other way round it is not: a double click on paused video really does
  // play 150-300 ms (the frame blinks, the audio clicks), and the position
  // after a pair of `cycle pause` does NOT come back — that is a start and a
  // stop, not an undo. So a double click on a paused video nudges the frame
  // forward. The alternative (waiting out the system threshold before
  // unpausing) was discussed and rejected: half a second of delay on every
  // "resume" costs more than an artifact on a double click. The instant path
  // without this ambiguity is Space and K. Do not "fix" without discussing.
  //
  // **While casting, that trade inverts and so does the code.** The canceling
  // trick relies on a pair of toggles costing nothing; on a television a
  // pause and a resume 100 ms apart is not a frozen frame but a decode
  // restart — two remote commands, a buffer flush and a visible hiccup. And
  // the delay that was too expensive locally is free here: the remote already
  // answers in a few hundred milliseconds and nobody frame-steps a TV. So the
  // click waits out the *system's own* double-click interval (never a guessed
  // constant — the reason `double_click_time` exists) and the double click
  // cancels it outright.
  // With nothing on a double click there is nothing to wait for: the pause goes at once, once for
  // a double click too (its second click is not a second command to a television).
  if (playback.remote && doubleInForce(windowPrefs.clicks) === 'none') {
    if (e.detail < 2) togglePause();
    return;
  }
  if (playback.remote) {
    clearCastClick();
    castClickTimer = setTimeout(() => {
      castClickTimer = null;
      togglePause();
    }, doubleClickMs);
    return;
  }
  togglePause();
}

/// The casting screen's click: the same deferral as the video area, without
/// the target check (the card is one box and every part of it is "the
/// picture" as far as the gesture is concerned).
export function onCastScreenClick(e: MouseEvent) {
  // The tail of a window drag started on the card (`data-drag-surface`), not a pause for the television.
  // Read, not cleared: the click goes on to `onVideoClick`, which clears it.
  if (suppressNextClick) return;
  if (dismissTopmostOnClick()) return;
  const does = clickAction(windowPrefs.clicks, e.detail);
  if (does === 'none') return;
  if (clickActivatesWindow()) return;
  if (does === 'fullscreen') {
    void toggleFullscreen();
    return;
  }
  if (doubleInForce(windowPrefs.clicks) === 'none') {
    if (e.detail < 2) togglePause();
    return;
  }
  clearCastClick();
  castClickTimer = setTimeout(() => {
    castClickTimer = null;
    togglePause();
  }, doubleClickMs);
}

export function clearCastClick() {
  if (castClickTimer !== null) {
    clearTimeout(castClickTimer);
    castClickTimer = null;
  }
}

/// The picture panel from the keyboard: the context menu opened near the top
/// left with its picture submenu already out, so the panel stands beside it
/// and the middle of the frame stays in view. The same key closes it.
function togglePictureMenu() {
  if (overlays.ctxAt) {
    closeContextMenu('picture key');
    return;
  }
  if (!player.hasFile) return;
  menuLog('ask: picture key');
  overlays.ctxAt = { x: 24, y: 64, sub: 'picture' };
}

/// How a `contextmenu` event was asked for, for the verbose log: a right click, a Control-click, or the keyboard
/// (the menu key or Shift+F10, which come with no button and no pointer).
function contextVia(e: MouseEvent): string {
  if (e.button === 0 && e.ctrlKey) return 'ctrl-click';
  if (e.button === 2) return 'right click';
  if (e.detail === 0 && e.screenX === 0 && e.screenY === 0) return 'keyboard';
  return `button ${e.button}`;
}

export function onContextMenu(e: MouseEvent) {
  if (inTextField(e)) return;
  e.preventDefault();
  pokeUi();
  // Onboarding: the menu is not there yet, and a menu of one line says so.
  if (onboarding.active) {
    onboarding.menuAt = { x: e.clientX, y: e.clientY };
    return;
  }
  // Only where it was asked for. Placing it — flipping, shifting and capping
  // it against the window — is the menu's own business and happens once it
  // has a size to measure, which is after it renders.
  menuLog(`ask: ${contextVia(e)}${overlays.ctxAt ? ' (moves the open menu)' : ''}`);
  overlays.ctxAt = { x: e.clientX, y: e.clientY };
}

export function onVideoDblClick(e: MouseEvent) {
  // The second press was somewhere else — see `pressTarget`.
  if (!releasedWherePressed(e)) return;
  // Nothing on a double click (or a click that already went fullscreen): it has no meaning of its
  // own. Its two clicks have already done what clicks do, or, casting, left one pause pending —
  // which must then go through, so the cancel below is skipped as well.
  if (doubleInForce(windowPrefs.clicks) === 'none') return;
  // The pause was already undone by the second click — fullscreen only here.
  // Casting is the exception: there the first click is still pending, and
  // this is what stops it reaching the television at all.
  clearCastClick();
  void toggleFullscreen();
}

// The axis machinery — the lock, Shift, the accumulators — is `wheel.ts`;
// what is left here is the timer that ends a gesture on Windows, where nothing
// says the wheel has stopped, and who the result goes to.
const wheel = new WheelGesture();
const speedWheel = new SpeedWheel();
let wheelAxisTimer: ReturnType<typeof setTimeout> | undefined;
const WHEEL_AXIS_RESET_MS = 400;

/// Surfaces that own their own wheel: menus, panels, dialogs and the start
/// and end screens. The player reads a vertical wheel as volume and a
/// horizontal one as a scrub, which is right over the video and wrong
/// everywhere else — scrolling the queue was changing the volume. One list
/// here rather than a stopPropagation on each surface, because that is a
/// list nobody sees until the one surface missing from it is found by hand.
const WHEEL_SURFACES = '.ctxmenu, .popmenu, .menu, .settings, .settings-backdrop, .roompanel, .overlay';

/**
 * The gesture is over — fingers lifted off the trackpad, which macOS reports
 * and Windows does not. Lets the axis be picked afresh without waiting out
 * `WHEEL_AXIS_RESET_MS`, so a swipe immediately after a scrub is not still
 * locked to the previous direction.
 */
export function resetWheelGesture() {
  wheel.reset();
  speedWheel.reset();
}

/**
 * The wheel over a control means that control, whatever the setting says: over
 * the seekbar (its hover preview included) it seeks, over the volume slider
 * (in the row, or standing over the mute button in a narrow one) it sets the
 * volume. Everywhere else — the video, the rest of the bar — it is the
 * viewer's choice. Shift still swaps the two, as it does over the video.
 */
/// The wheel over the speed control on the bar, or anywhere over the video
/// with the modifier chosen in the settings.
function speedWheelAsked(e: WheelEvent): boolean {
  if ((e.target as HTMLElement | null)?.closest('.controls button.speed, .controls .speedpop')) return true;
  return speedModHeld(e, seekSteps.speedMod);
}

/// Read per event, not once: a trackpad and a mouse take turns in one session,
/// and the system turns one around and not the other when a utility runs the
/// mouse the classic way. Skathi passes WebKit's
/// `webkitDirectionInvertedFromDevice` through on macOS since 44b05b55
/// (argon-chat/skathi#231), so a Mac's wheel follows the hand with natural
/// scrolling on or off; on Windows the field is absent and nothing is
/// turned around. A utility that reverses the deltas (Scroll Reverser) leaves
/// the flag as the system set it: that is what the reverse switches are for.
function feelOf(e: WheelEvent): WheelFeel {
  return wheelFeel(systemInverted(e as WheelEvent & { webkitDirectionInvertedFromDevice?: unknown }, IS_MAC), seekSteps.wheelPrefs);
}

/// The event in the shape `wheel.ts` reads. On Windows Skathi hands Shift+wheel
/// over sideways (see `unshiftSideways`); a Mac's sideways Shift is the
/// system's and stays as it came, as in version 1.
function wheelInput(e: WheelEvent): WheelInput {
  return unshiftSideways(e, !IS_MAC);
}

function wheelModeAt(target: EventTarget | null): WheelMode {
  const el = target as HTMLElement | null;
  if (el?.closest('.seekwrap')) return 'seek';
  // The slider in the row, or the popup it becomes in a narrow one.
  if (el?.closest('.volumebar, .volpop')) return 'volume';
  return seekSteps.wheel;
}

/**
 * The wheel while onboarding is up. The demo is not a film: nothing seeks,
 * zooms or changes speed. With a sound under it the volume is real, though,
 * and the wheel changes it wherever it would over a film: on the volume
 * slider always, elsewhere when the wheel is the viewer's volume. A gesture
 * that would have been a seek locks as one and does nothing.
 */
function onDemoWheel(e: WheelEvent) {
  e.preventDefault();
  // On the Habits step the wheel is tried: a seek moves the demo's playhead (`tryScrub`).
  const trying = tryingHabits();
  if ((!demo.sound && !trying) || e.ctrlKey) return;
  clearTimeout(wheelAxisTimer);
  wheelAxisTimer = setTimeout(() => wheel.reset(), WHEEL_AXIS_RESET_MS);
  const r = wheel.feed(wheelInput(e), wheelModeAt(e.target), seekSteps.wheelStep, feelOf(e), trying);
  if (!r) return;
  if ('volume' in r) {
    if (demo.sound) nudgeVolume(r.volume);
  } else tryScrub(r.seek);
}

export function onWheel(e: WheelEvent) {
  if (onboarding.active) return onDemoWheel(e);
  const onSurface = !!(e.target as HTMLElement | null)?.closest(WHEEL_SURFACES);
  // The speed, ahead of everything else: the chosen modifier may include Ctrl
  // (Ctrl+Shift), which below is the zoom.
  if (!onSurface && speedWheelAsked(e)) {
    e.preventDefault();
    if (!player.hasFile || !playback.can.speed) return;
    clearTimeout(wheelAxisTimer);
    wheelAxisTimer = setTimeout(() => speedWheel.reset(), WHEEL_AXIS_RESET_MS);
    const steps = speedWheel.feed(wheelInput(e), feelOf(e));
    for (let i = 0; i < Math.abs(steps); i++) stepSpeed(steps > 0 ? 1 : -1);
    return;
  }
  if (e.ctrlKey) {
    // Ctrl+wheel zooms the video around the point under the cursor. On a
    // trackpad this is the pinch gesture, whose sign the device sets itself —
    // "natural scrolling" does not flip it, so there is nothing to invert.
    // On macOS a pinch only gets here when it is the zoom's: the native side
    // takes it for the window's size otherwise (`window_pinch_mode`), and ⌥
    // held is how a viewer asks for the zoom regardless — read there, since
    // WebKit drops the modifiers on the way (measured). preventDefault
    // regardless of where the pointer is: without it the webview zooms the
    // whole UI, which there is no way back from.
    e.preventDefault();
    if (player.hasFile && !onSurface && playback.can.zoom) {
      zoomAt(e.clientX, e.clientY, zoomStep(e.deltaY, e.deltaMode));
    }
    return;
  }
  if (onSurface) return;

  // The gesture is held to its end, which on Windows nothing reports — so a
  // pause in the events stands for one.
  clearTimeout(wheelAxisTimer);
  wheelAxisTimer = setTimeout(() => wheel.reset(), WHEEL_AXIS_RESET_MS);

  // While casting the wheel drives the TV's volume, whatever the setting: there
  // is no scrub — keyframe previews are a local concept and every landing
  // would cost the TV seconds of buffering. So the event is fed as the plain
  // vertical wheel of volume mode, which `nudgeVolume` routes to the TV.
  //
  // It did not always: this branch used to nudge by `steps * 0.02`, i.e. two
  // units where the local path moves one and where both key steps move five —
  // a scale nobody chose, arrived at by writing the same gesture twice.
  const remote = playback.remote;
  const input = wheelInput(e);
  const r = wheel.feed(
    remote ? { deltaX: 0, deltaY: input.deltaY, deltaMode: input.deltaMode, shiftKey: false } : input,
    remote ? 'volume' : wheelModeAt(e.target),
    seekSteps.wheelStep,
    feelOf(e),
    player.hasFile && player.duration > 0,
  );
  if (!r) return;
  // A seek can still come out while casting, from a gesture locked before the
  // session began; it has nowhere to go.
  if ('seek' in r) {
    if (!remote) scrubBy(r.seek);
  } else nudgeVolume(r.volume);
}

/// Every hotkey action, by id. The chord that reached it is deliberately not
/// passed in: an action reading `e.shiftKey` would be two actions wearing one
/// name, which is exactly what an editor cannot express — "rebind screenshot"
/// would have to mean rebinding a key *and* a modifier convention. So the old
/// overloads (Shift+S, Shift+Z, Shift+A, the three things the arrows did) are
/// rows of their own, and this switch has no branches in it.
///
/// **Including no casting branches.** It used to open with a second switch that
/// re-implemented a dozen of these against the television, and the local-only
/// ones with a list of `case`s falling through to one popup — a shape where
/// forgetting a row is silent and where the two halves could disagree about
/// what an action means. Now every line below either calls a `playback` verb,
/// which routes itself, or is genuinely about this window; what a session
/// cannot carry is refused by `refusedBySession` from a table the compiler
/// forces to be complete.
/// One key step of the volume, on the scale both transports speak.
const VOLUME_KEY_STEP = 5;
/// One key step of the subtitle size: the settings slider's 0.05, doubled so a
/// press is visible.
const SUB_SCALE_STEP = 0.1;

export function runAction(id: ActionId) {
  if (refusedBySession(id)) return;
  switch (id) {
    case 'pause': togglePause(); break;
    case 'seek_back': seekBy(-seekSteps.short); break;
    case 'seek_fwd': seekBy(seekSteps.short); break;
    case 'seek_back_precise': seekBy(-1, true); break;
    case 'seek_fwd_precise': seekBy(1, true); break;
    case 'seek_back_10': seekBy(-seekSteps.long); break;
    case 'seek_fwd_10': seekBy(seekSteps.long); break;
    case 'seek_start': seekFraction(0); break;
    case 'seek_end': seekFraction(100); break;
    case 'frame_prev': void stepFrame(-1); break;
    case 'frame_next': void stepFrame(1); break;
    case 'chapter_prev': stepChapter(-1); break;
    case 'chapter_next': stepChapter(1); break;
    case 'playlist_prev': advance(-1); break;
    case 'playlist_next': advance(1); break;
    case 'speed_down': stepSpeed(-1); break;
    case 'speed_up': stepSpeed(1); break;
    case 'speed_reset': setSpeed(1); break;
    case 'loop': cycleLoop(); break;
    case 'ab_loop': cycleAbLoop(); break;
    case 'ab_clear': clearAbLoop(); break;
    case 'volume_up': nudgeVolume(VOLUME_KEY_STEP); break;
    case 'volume_down': nudgeVolume(-VOLUME_KEY_STEP); break;
    case 'mute': toggleMute(); break;
    case 'normalize': toggleLeveling(); break;
    case 'audio_delay_down': nudgeDelayHere('audio', -DELAY_STEP); break;
    case 'audio_delay_up': nudgeDelayHere('audio', DELAY_STEP); break;
    case 'sub_delay_down': nudgeDelayHere('sub', -DELAY_STEP); break;
    case 'sub_delay_up': nudgeDelayHere('sub', DELAY_STEP); break;
    case 'subs_toggle': toggleSubs(); break;
    case 'subs_next': cycleSubs(1); break;
    case 'subs_prev': cycleSubs(-1); break;
    case 'subs2_toggle': toggleSecondSubs(); break;
    case 'sub_scale_up': nudgeSubScale(SUB_SCALE_STEP); break;
    case 'sub_scale_down': nudgeSubScale(-SUB_SCALE_STEP); break;
    case 'fullscreen': void toggleFullscreen(); break;
    case 'mini': if (player.hasFile || mini.on) void toggleMini(); break;
    case 'info': toggleInfo(player.hasFile); break;
    case 'show_time': showTime(); break;
    case 'open_settings': openSettings(); break;
    case 'reset_zoom': resetZoom(); break;
    case 'win_fit': toggleWindowShape(); break;
    case 'picture_menu': togglePictureMenu(); break;
    case 'brightness_down': nudgeAdjust('brightness', -ADJUST_KEY_STEP); break;
    case 'brightness_up': nudgeAdjust('brightness', ADJUST_KEY_STEP); break;
    case 'contrast_down': nudgeAdjust('contrast', -ADJUST_KEY_STEP); break;
    case 'contrast_up': nudgeAdjust('contrast', ADJUST_KEY_STEP); break;
    case 'saturation_down': nudgeAdjust('saturation', -ADJUST_KEY_STEP); break;
    case 'saturation_up': nudgeAdjust('saturation', ADJUST_KEY_STEP); break;
    case 'gamma_down': nudgeAdjust('gamma', -ADJUST_KEY_STEP); break;
    case 'gamma_up': nudgeAdjust('gamma', ADJUST_KEY_STEP); break;
    case 'hue_down': nudgeAdjust('hue', -ADJUST_KEY_STEP); break;
    case 'hue_up': nudgeAdjust('hue', ADJUST_KEY_STEP); break;
    case 'adjust_reset': resetAdjust(); break;
    case 'upscale_cycle': cycleUpscale(); break;
    case 'open_file': void openFileDialog(); break;
    case 'back_to_start': if (player.hasFile) void backToStart(); break;
    case 'quit': closeWindow(); break;
    case 'open_link': void openLinkDialog(); break;
    case 'screenshot': void saveScreenshot(false); break;
    case 'screenshot_subs': void saveScreenshot(true); break;
    case 'copy_frame': void copyScreenshot(); break;
    case 'trash_file': void trashCurrentFile(); break;
  }
}

/// Enter takes whatever the player is currently offering: the skip button
/// while it is up, otherwise the next entry on the end screen. Both are the
/// same gesture — "yes, that one" — and neither exists unless something is
/// actually being proposed, so Enter stays free the rest of the time rather
/// than becoming a second play/pause. Contextual in the same way Escape is,
/// and reserved for the same reason.
function takeOffer(e: KeyboardEvent) {
  // A focused button or link already answers to Enter by itself; acting here
  // too would fire two things at once — and cancel the link's own activation.
  const focused = document.activeElement;
  if (e.repeat || focused instanceof HTMLButtonElement || focused instanceof HTMLAnchorElement) return;
  if (endOfFile.hint) {
    e.preventDefault();
    takeSkip();
  } else if (endOfFile.shown && endOfFile.next) {
    e.preventDefault();
    openFromEnd(endOfFile.next);
  }
}

/// The actions a demo with a sound lets through: the ones that are the volume.
const DEMO_SOUND_ACTIONS = new Set<ActionId>(['volume_up', 'volume_down', 'mute']);

export function onKeydown(e: KeyboardEvent) {
  // **A key stops the skip that counts down by itself** — any key but Enter,
  // which takes it. The countdown is for a viewer with no hand on the keyboard;
  // one who presses something (opens the info, a menu, pauses) is choosing.
  // Escape pressed for the player does nothing else then, so it does not also
  // leave fullscreen; pressed in the settings window it is still theirs.
  const enter = e.code === 'Enter' || e.code === 'NumpadEnter';
  if (!enter && refuseAutoSkip(`a key (${e.code})`) && e.code === 'Escape' && !(overlays.settingsApart && settingsHaveKey())) {
    e.preventDefault();
    pokeUi();
    return;
  }
  // **A key pressed in a text field belongs to the field.** One rule here
  // rather than a `stopPropagation` on each input, for the same reason
  // `WHEEL_SURFACES` is one list: the per-input version is invisible until the
  // one input missing from it is found by hand — which is exactly how it was
  // found. A room code could not be typed at all, because `KeyF`, `KeyM`,
  // `KeyS`, `KeyZ` and the rest ran their actions and then `preventDefault`
  // swallowed the character, leaving paste as the only way to fill the field.
  // The link box and the subtitle search escaped it only because each of them
  // had grown its own guard.
  //
  // Escape still belongs to the player: it unwinds the surface stack, which is
  // what a viewer expects from a field inside a dialog. Enter does not — there
  // it is the field's own, and the dialogs that submit on it say so themselves.
  // Cmd+comma, the system's own way to an app's settings. No row of the editor holds it
  // (`menuMac`). The host puts "Settings…" with this chord in the app's menu (app_menu.m), and
  // AppKit hands the menu a key equivalent the page did not take: so while the item is there
  // (`menuTakesSettings`) the page lets the chord go, untouched, and the item's call is the one
  // opening, whichever window has the keyboard, a text field included. Taken here as well, the
  // settings would be asked for twice by one press. Without the item (a host without the call,
  // its menu bar not built yet) the page opens them itself. A second press brings the settings'
  // window to the front (`openSettings`). Over onboarding the chord is swallowed, the menu's call
  // refused (app-menu.ts).
  if (IS_MAC && chordOf(e) === 'meta+Comma') {
    if (!onboarding.active && menuTakesSettings()) return;
    e.preventDefault();
    if (!e.repeat && !onboarding.active) openSettings();
    return;
  }
  if (inTextField(e)) {
    if (e.code === 'Escape') {
      e.preventDefault();
      closeTopmost();
    }
    return;
  }
  // Copy over selected text is the text's copy, whatever the chord is bound to.
  if (copiesSelection(chordOf(e), IS_MAC, window.getSelection?.())) return;
  // e.code is the physical key, so hotkeys work in any keyboard layout — and
  // that is what the editor stores, so the property survives a rebind.
  const action = actionFor(chordOf(e));
  // Onboarding: the player behind the panel is a picture of itself, and a key
  // that paused or seeked it would be acting on nobody's film. Fullscreen is
  // the window's and stays; the volume is the viewer's own and stays while
  // the demo has a sound to hear it by; Enter and Escape are the panel's
  // (`panelKey`), Escape after whatever is above it and after fullscreen.
  if (onboarding.active) {
    // Except on the Habits step, where the pause key is tried like the click: the demo's own pause,
    // with the OSD (`tryPause`), never mpv's behind the demo's back.
    const onControl = !!document.activeElement?.matches('.onb-panel button:focus-visible, .onb-panel input:focus-visible');
    if (action?.id === 'pause' && tryingHabits() && habitsPauseKey(e.code, onControl)) {
      e.preventDefault();
      if (!e.repeat) tryPause();
      return;
    }
    if (action?.id === 'fullscreen' || (action && demo.sound && DEMO_SOUND_ACTIONS.has(action.id))) {
      if (e.repeat && action.noRepeat) return;
      e.preventDefault();
      runAction(action.id);
      return;
    }
    const key = panelKey(e.code, !!document.activeElement?.matches('.onb-panel button:focus-visible'));
    if (!key || e.repeat) return;
    e.preventDefault();
    if (key === 'primary') void primaryStep();
    else if (chrome.fullscreen || overlays.overOnboarding) closeTopmost();
    else void finishOnboarding();
    return;
  }
  if (action) {
    if (e.repeat && action.noRepeat) return;
    // A bound chord belongs to the player, so the webview never gets its
    // default for it. That used to be a per-case decision and was wrong the
    // moment keys became movable: Ctrl+= is the webview's zoom whichever
    // action a viewer puts on it, and Space scrolls whatever it lands on.
    e.preventDefault();
    runAction(action.id);
    // `quiet` rides on the action rather than on the key, because "already
    // has a popup of its own" is a fact about what happens, not about which
    // button was pressed.
    // The pause key is the one whose popup is the viewer's to turn off
    // (`pauseShowsBar`): pausing to look at a frame should not cover it.
    if (!action.quiet && !(action.id === 'pause' && !windowPrefs.pauseShowsBar)) pokeUi();
    return;
  }
  // The reserved families, which have no row in the editor. Digits and Enter
  // are quiet; Escape closes something, and the OSC coming back is how the
  // player says it did.
  // **Through the verb, which is how this stopped being the fifth missed
  // site.** A digit jump has no row in the editor, so it never appeared in the
  // casting switch either — and while a television was playing, pressing 5
  // seeked the paused local player, silently and with nothing on screen to say
  // so.
  if (isDigitJump(e)) {
    seekFraction(Number(e.code.slice(5)) * 10);
    return;
  }
  if (e.code === 'Enter' || e.code === 'NumpadEnter') {
    takeOffer(e);
    return;
  }
  if (e.code === 'Escape') {
    // **The one reserved key that was not consuming its event**, and the only
    // one where that showed. A bound chord gets `preventDefault` unconditionally
    // (see the note in docs/rules/frontend.md); Escape skipped it, so on macOS it was handled
    // twice — once here, closing the settings sheet, and once by AppKit, which
    // answers `cancelOperation:` in a fullscreen window by leaving fullscreen.
    // Both happened, so closing a dialog also dropped the window out of
    // fullscreen. Nothing showed on Windows, where the window is undecorated and
    // Escape means nothing to the system.
    //
    // Consuming it also keeps the no-dialog case ours: `exitFullscreen` is what
    // keeps mpv's mirror honest, and letting AppKit do it instead is the path
    // that leaves `isFullscreen()` disagreeing with the button (macos_chrome.rs).
    e.preventDefault();
    closeTopmost();
    pokeUi();
  }
  // Any other key is not ours, and it does not raise the controls either. It
  // used to: a modifier on its own (someone reaching for a chord, or Alt, the
  // Windows habit of opening a menu bar this window does not have) and every
  // unbound key put the bars over the picture for nothing.
}
