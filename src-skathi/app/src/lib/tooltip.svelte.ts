/**
 * The tooltips: one delegated mechanism for every `[data-tip]`, instead of the
 * native `title` (which neither engine lets us place or style). The listeners
 * are the window's; `Tooltip.svelte` only draws what is in `tips`.
 *
 * Out of the page's script, where the listeners were registered in `onMount`
 * and the state sat beside it. `initTooltips` is still called at that same
 * point of the start-up (see boot.ts).
 */

import { tick } from 'svelte';
import { OWN_WINDOW_ROOTS } from './dom';
import { flipAxis, shiftAxis } from './floating';

class Tips {
  el = $state<HTMLDivElement | undefined>();
  // Custom tooltips: one delegated mechanism for every [data-tip]
  tooltip = $state<{ text: string; pos: { x: number; y: number } | null } | null>(null);
  /// The window the anchor is drawn in when that is not the player's: the root
  /// of a window of the page's own (the settings', `SettingsHost`; a level of
  /// the right-click menu, `PopupContextMenu`). The tip is
  /// drawn there, by that window's own `Tooltip`, and placed inside its box:
  /// an element's rectangle is counted from the window that paints it, and
  /// `innerWidth` is the player's whoever asks.
  host = $state<Element | null>(null);
  /// The widest the tip may be in `host`, or null in the player's window,
  /// where the style's own limit holds. A window of the page's own can be
  /// narrower than a tip (a menu level is 256px), and what does not fit in it
  /// is not drawn at all.
  maxWidth = $state<number | null>(null);
}

export const tips = new Tips();

/// The room kept between a tip and the edges of a window of the page's own.
const TIP_EDGE = 6;

let tipTimer: ReturnType<typeof setTimeout> | undefined;
/// The window of the page's own whose anchor the pending timer is for (null:
/// the player's window, or nothing pending).
let waitingIn: Element | null = null;

/// The anchor a press took the tip down on, which stays quiet until the
/// pointer is over something else. A button that swaps its icon on click
/// (mute, play) removes the node under a stationary cursor, and the browser
/// re-dispatches `pointerover` for the one that replaces it — which used to
/// read as a fresh hover and bring the tip back 450 ms after the click took
/// it away.
let pressed: Element | null = null;

/// The anchor of the tip on screen, watched for its `data-tip` changing under
/// it. A tip read its text once, when it appeared, so one that names a value —
/// the volume slider's "Volume: 30" — went on saying 30 while the wheel took
/// the volume to 80 under a stationary cursor. Watching the attribute rather
/// than the value keeps this file knowing nothing about what a tip says.
let shown: HTMLElement | null = null;
let watcher: MutationObserver | null = null;
/// A re-placement for the watcher is waiting for the next frame.
let replaceQueued = false;

function clearTip() {
  clearTimeout(tipTimer);
  waitingIn = null;
  takeDown();
}

/// The tip on screen comes down; one still waiting for its delay is left alone.
function takeDown() {
  tips.tooltip = null;
  watcher?.disconnect();
  shown = null;
}

/// The anchor a drag holds up: a slider whose tip names its value. Its tip is
/// on screen from the press to the release wherever the pointer goes — the
/// value is changing, and the tip is where it is read — and comes down at the
/// release only if the pointer is off the anchor by then. Before, the pointer
/// leaving the slider mid-drag took the tip with it (`pointerout`).
let held: HTMLElement | null = null;

/// Whether a press on this anchor starts a drag whose value its tip shows: a
/// range input, or an element marked `data-tip-drag` (the volume's popup,
/// whose slider is the page's own).
function dragsValue(el: Element): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    ((el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range') || el.hasAttribute('data-tip-drag'))
  );
}

/// Takes a tooltip down at once — for a press anywhere, which comes before
/// the pointer has moved off the anchor. Given the press's target, the
/// anchor under it stays quiet until the pointer leaves it — unless the press
/// starts a slider's drag, whose tip comes up at once and stays (`held`).
export function hideTooltip(target?: EventTarget | null) {
  const anchor = target instanceof Element ? target.closest('[data-tip]') : null;
  if (anchor && dragsValue(anchor) && !anchor.hasAttribute('disabled')) {
    pressed = null;
    held = anchor;
    clearTimeout(tipTimer);
    void place(anchor);
    return;
  }
  held = null;
  clearTip();
  pressed = anchor;
}

/// The drag that held a tip ended at this point: down unless the pointer is
/// still over its anchor, where an ordinary hover keeps it.
function releaseHeld(x: number, y: number) {
  const el = held;
  if (!el) return;
  held = null;
  const over = document.elementFromPoint(x, y)?.closest('[data-tip]');
  if (over !== el) clearTip();
}

/// Waits until the tip's box in a window of the page's own reads the same two
/// frames running (at most a few frames). Such a window lays its page out at
/// its own frame, and a box just given a new text read, until then, the size
/// of the tip shown before it in that window (measured on Windows, a menu
/// level: a long tip after a short one centred as if short, and cut off by
/// the level's edge). The size read on the frame after the change was still
/// the old one, the next frame's the new one.
/// A box with a text in it is never 0×0, so 0×0 is a box the window has not
/// laid out yet — a tip mounted afresh after the last one was taken down — and
/// never counts as settled: two such reads in a row were taken for the size,
/// and the tip went above its row at the anchor's middle, over the row and cut
/// off by the level's edge (Windows, a busy frame; 2 hovers in 40).
async function settledSize(box: HTMLElement): Promise<void> {
  let last = '';
  for (let i = 0; i < 8; i++) {
    await nextFrame();
    // Taken down meanwhile (the pointer left, or its window is being resized):
    // nothing is left to measure.
    if (!tips.tooltip || !box.isConnected) return;
    const now = `${box.offsetWidth}x${box.offsetHeight}`;
    if (now === last && box.offsetWidth > 0) return;
    last = now;
  }
}

/// Shows `el`'s tip, placed against it. Run when the hover delay is over, and
/// again whenever the anchor's text changes while its tip is up: a new text is
/// a new width, so it is measured and centred afresh, before paint as the
/// first time. The window it is placed in is found here too, so a placement
/// done again counts in the same box as the first.
async function place(el: HTMLElement) {
  const text = el.getAttribute('data-tip');
  // The anchor may have been removed during the wait, and a detached
  // element's rect is **all zeros** (measured) — which `flipAxis` and
  // `shiftAxis` then faithfully place in the top-left corner of the
  // window, where it sat with no anchor left to send a pointerout.
  if (!el.isConnected || !text) {
    clearTip();
    return;
  }
  // Rendered unplaced first, then measured, then moved — all before
  // paint. Measuring has to happen at the window's origin, because a box
  // positioned with `left` has only the space to its right to lay out
  // in: a tip near the right edge wrapped to one word per line, and the
  // clamp that followed then read that wrapped width and called it a
  // fit. It is placed with a transform for the same reason — a transform
  // moves the box after layout instead of deciding it.
  // Every root of a window of the page's own, not the settings' alone: a tip
  // of a menu level placed in the player's window by the level's own
  // coordinates came up in the player's top left corner.
  const host = el.closest(OWN_WINDOW_ROOTS);
  tips.host = host;
  tips.maxWidth = host ? Math.max(120, host.clientWidth - 2 * TIP_EDGE) : null;
  tips.tooltip = { text, pos: null };
  const mine = tips.tooltip;
  ++passes;
  await tick();
  if (host && tips.el) await settledSize(tips.el);
  // `tooltip` already null means something else cleared it — a click, or
  // the pointer leaving — and this pass has simply been overtaken; another
  // tooltip than this pass's, that a later pass has taken over.
  if (!tips.el || !tips.tooltip || tips.tooltip !== mine) return;
  // Checked again on this side of the await, because `tick()` is exactly
  // when a pending unmount flushes: the anchor can be connected when the
  // timer fires and gone one line later.
  if (!el.isConnected) {
    clearTip();
    return;
  }
  const pass = ++passes;
  let used = position(el, host, text);
  if (shown !== el) {
    watcher?.disconnect();
    shown = el;
    watcher?.observe(el, { attributes: true, attributeFilter: ['data-tip'] });
  }
  // In a window of the page's own the size just read may still be the last
  // tip's, also after two equal reads. And the row under a tip moves while it
  // is up: a choice that adds a row above it (Anime adds its models' row), a
  // status line that grows a line — and the tip stayed where the row had been,
  // over it or under its neighbour, until the hover moved on (Windows, a menu
  // level). So for as long as it is up, the tip is placed again whenever its
  // size or its anchor's box is not the one it was placed from.
  if (!host) return;
  // Without end only in a menu level, whose rows move and whose window nobody
  // resizes by hand. Any other window of the page's own (the settings') gets
  // the late size and no more: a tip left up over its resize edge would read
  // layout on every frame of the resize.
  const frames = host.matches('.popmenu') ? Infinity : LATE_SIZE_FRAMES;
  for (let i = 0; i < frames; i++) {
    await nextFrame();
    if (pass !== passes || !tips.el || !tips.tooltip || !el.isConnected) return;
    if (placedFrom(el) !== used) used = position(el, host, text);
  }
}

/// How many frames a tip outside a menu level is watched for a size that
/// arrives late.
const LATE_SIZE_FRAMES = 20;
/// The placement in force: a later one ends an earlier one's watch.
let passes = 0;

/// What a placement depends on, as one string: the tip's size and its
/// anchor's box.
function placedFrom(el: HTMLElement): string {
  const r = el.getBoundingClientRect();
  return `${tips.el!.offsetWidth}x${tips.el!.offsetHeight} ${r.left},${r.top},${r.width},${r.height}`;
}

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/// Puts the tip against its anchor from the sizes that read now; returns what
/// it was placed from (`placedFrom`).
function position(el: HTMLElement, host: Element | null, text: string): string {
  const box = tips.el!;
  const r = el.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  // Above by default, which is right for anything in a bar: the tip
  // appears over the picture rather than over the next control. An
  // element opts out with `data-tip-below` when the thing it names is
  // *above* it and would be covered — a recents card, where the tip
  // belongs to the poster it would otherwise hide. Only the preference
  // moves; flipAxis still puts the tip on whichever side has the room.
  // In a menu level it is below: a row's neighbours above it are the title
  // and the choice it belongs to, and under it there is nearly always room.
  const v = flipAxis({
    near: r.top,
    far: r.bottom,
    size: h,
    limit: host ? host.clientHeight : window.innerHeight,
    gap: 7,
    preferBefore: !host?.matches('.popmenu') && !el.hasAttribute('data-tip-below'),
  });
  tips.tooltip = {
    text,
    pos: { x: shiftAxis(r.left + r.width / 2 - w / 2, w, host ? host.clientWidth : window.innerWidth), y: v.pos },
  };
  return `${w}x${h} ${r.left},${r.top},${r.width},${r.height}`;
}

/// The pointer has left the window `root` is the root of, or that window is
/// closing: a tip drawn there comes down. Such a window hears no `pointerout`
/// when the pointer goes from an anchor straight past its edge, and the tip of
/// a menu level's cell stayed up over a menu the pointer had left.
export function leaveTipHost(root: Element) {
  if (held) return;
  // Also a tip still waiting for its delay: `tips.host` is not this window
  // yet, and the timer drew the tip in a menu the pointer had already left.
  if (waitingIn === root) {
    clearTimeout(tipTimer);
    waitingIn = null;
  }
  // Only what is drawn there: `tips.host` outlives its tip, and a tip waiting
  // in the player's window is not this window's to cancel.
  if (tips.host === root) takeDown();
}

/// The window `root` is the root of is being resized by hand: its tip comes
/// down and one waiting there is dropped, so no measuring of either reads
/// layout through the resize. The pointer is on the window's edge by then, off
/// any anchor, and such a window sends no `pointerout` for it.
export function resizeTipHost(root: Element) {
  leaveTipHost(root);
}

/// Registers the window's listeners and returns their removal.
export function initTooltips(): () => void {
  // **A tooltip is cleared by the pointer not being over an anchor, never by
  // being told it left one.** `pointerout` is not delivered when the hovered
  // node is *removed* (measured, both engines), and the transition from the
  // start screen into playback removes anchors under a stationary cursor by
  // the handful — the torrent file picker being the one that gets noticed.
  // Relying on that event alone left a tooltip nothing could dismiss: moving
  // the mouse over the video hit the early return below, so only a click
  // (which clears it in the pointerdown capture handler) or landing on
  // another anchor would take it away.
  const onTipOver = (e: PointerEvent) => {
    // A drag holds its own tip, wherever the pointer goes meanwhile.
    if (held) return;
    const el = (e.target as HTMLElement | null)?.closest('[data-tip]') as HTMLElement | null;
    const text = el?.getAttribute('data-tip');
    if (el !== pressed) pressed = null;
    else if (el) {
      clearTimeout(tipTimer);
      return;
    }
    if (!el || !text) {
      // The pointer is over something that has no tooltip, which is the
      // authoritative "nothing to show" — including the pointerover the
      // browser re-dispatches for whatever is revealed when an element under
      // the cursor disappears.
      clearTip();
      return;
    }
    // Another anchor than the one whose tip is up: that tip goes now, not when
    // this one's delay is over. A window of the page's own sends no
    // `pointerout` from one cell to the next, and a menu level's tip stayed up
    // over the neighbour the pointer had moved to — or, the row having moved
    // under a still pointer, under a row it was not about.
    if (shown && shown !== el) clearTip();
    clearTimeout(tipTimer);
    waitingIn = el.closest(OWN_WINDOW_ROOTS);
    tipTimer = setTimeout(() => void place(el), 450);
  };
  const onTipOut = (e: PointerEvent) => {
    if (held || !(e.target as HTMLElement | null)?.closest('[data-tip]')) return;
    clearTip();
  };
  // The end of a held drag. Capture, because a slider's own handlers stop
  // their events; `pointercancel` too, which is how a drag lost to the system
  // ends.
  const onRelease = (e: PointerEvent) => releaseHeld(e.clientX, e.clientY);

  // Only while a tip is up, and only its own anchor: one observer, created
  // here and re-pointed by `place`. An attribute set to the same string does
  // not reach Svelte's DOM — nor, in Skathi, a mutation record — so this
  // fires on a real change only.
  // At most once a frame: a dragged slider renames its anchor on every move,
  // and only the text of the frame that is painted is ever read.
  watcher = new MutationObserver(() => {
    if (replaceQueued) return;
    replaceQueued = true;
    requestAnimationFrame(() => {
      replaceQueued = false;
      if (shown && tips.tooltip) void place(shown);
    });
  });

  window.addEventListener('pointerover', onTipOver);
  window.addEventListener('pointerout', onTipOut);
  window.addEventListener('pointerup', onRelease, true);
  window.addEventListener('pointercancel', onRelease, true);
  return () => {
    window.removeEventListener('pointerover', onTipOver);
    window.removeEventListener('pointerout', onTipOut);
    window.removeEventListener('pointerup', onRelease, true);
    window.removeEventListener('pointercancel', onRelease, true);
    held = null;
    clearTip();
    watcher = null;
  };
}
