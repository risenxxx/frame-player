import type { Attachment } from 'svelte/attachments';

/// Small DOM predicates shared between the page and the dialog shell.
///
/// These live outside a component because both sides need the same answer and
/// a second copy is the kind that drifts: `blockContextMenu` is what every
/// dialog backdrop hands to `oncontextmenu`, while the page's own
/// `onContextMenu` has to make the identical text-field exception.

/// The system's own context menu is the only way to copy or paste in a text
/// field once the app has replaced the menu bar's Copy item (see the macOS menu
/// notes in docs/rules/window.md), so the player must never take that offer away.
/// Suppressing it there is how the link field ended up with no way to paste at
/// all.
export function inTextField(e: Event): boolean {
  const target = e.target as HTMLElement | null;
  return !!target?.closest('input, textarea, [contenteditable="true"]');
}

/// The system's copy chord pressed over selected text (the report dialog's
/// `<pre>`, anything selectable) is the engine's copy, not the player's key bound
/// to the same chord (`copy_frame` by default): the caller lets the event go
/// without `preventDefault`. Read by the text, not by `isCollapsed`, so a
/// selection object that lacks the flag never takes the key from the player.
export function copiesSelection(chord: string, mac: boolean, sel: { toString(): string } | null | undefined): boolean {
  return chord === (mac ? 'meta+KeyC' : 'ctrl+KeyC') && !!sel && sel.toString() !== '';
}

/// The texts a viewer may select carry `data-selectable` beside their
/// `user-select: text` (the media info, the room code, the report, a license, an
/// error line); Skathi's `getComputedStyle` does not report `user-select`, so the
/// attribute is what script can ask. Text fields select by themselves.
export const SELECTABLE = '[data-selectable], input, textarea, [contenteditable="true"]';

/// A press on something that cannot be selected lets the selection go. Every
/// surface but a few texts is `user-select: none`, and a press there leaves an
/// old selection in place (the room code selected once, then the picture
/// clicked), which would keep taking the copy chord from the player's key
/// (`copiesSelection`). A press on selectable text is the engine's: it starts a
/// selection there, or extends the one there is with Shift held, and clearing
/// it first would turn that Shift+click into a new selection. The selection's
/// own extent is not the test: Ctrl+A makes a range over the whole page, the
/// picture inside it.
type Press = { closest?(selector: string): unknown } | null | undefined;
type Sel = { toString(): string; removeAllRanges(): void };
export function dropStraySelection(target: unknown, sel: Sel | null | undefined) {
  if (!sel || sel.toString() === '') return;
  const el = target as Press;
  if (typeof el?.closest === 'function' && el.closest(SELECTABLE)) return;
  try {
    sel.removeAllRanges();
  } catch {
    // an engine without ranges keeps the selection; the copy chord then waits for it to go
  }
}

/// Dialog backdrops swallow the context menu so the player's does not open
/// behind them — but not over a text field, for the reason above.
export function blockContextMenu(e: MouseEvent) {
  if (inTextField(e)) return;
  e.preventDefault();
  e.stopPropagation();
}

/**
 * Follow a slider drag from its `pointerdown` to its release, wherever the
 * pointer goes in between.
 *
 * Two things a drag on a floating surface has to be defended against, both
 * found on the picture sliders. The release lands wherever the pointer is, and
 * a release outside the surface produces a `click` there — on the video or a
 * dialog's backdrop, which reads it as "dismiss". And the input keeps focus
 * afterwards, and a focused input is a text field to the hotkeys
 * (`inTextField`), so Space and the arrows would stop working until something
 * else was clicked.
 */
export function holdSlider(e: PointerEvent, onEnd: () => void) {
  const input = e.currentTarget as HTMLInputElement;
  const surface = input.closest('[role="menu"], [role="dialog"]');
  const end = (up: PointerEvent) => {
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    onEnd();
    input.blur();
    if (surface && !surface.contains(up.target as Node)) {
      const swallow = (c: Event) => c.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      // The click, when there is one, is dispatched in the same task as the
      // release; anything later is a click of its own.
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    }
  };
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
}

/// A control that took the focus inside something that scrolls, brought into
/// view: Skathi moves the focus and leaves the box where it was.
export function keepFocusInView(e: FocusEvent) {
  if (e.target !== e.currentTarget) (e.target as HTMLElement).scrollIntoView({ block: 'nearest' });
}

/// A `ResizeObserver` entry's border box, the size `getBoundingClientRect`
/// and `offsetWidth` give for an element without a transform — read from the
/// entry, so the callback does not lay the page out again to answer it
/// (`deferWhileResizing` in chrome.svelte.ts). `contentRect` is the fallback
/// for an engine without `borderBoxSize` (Skathi gives the border box in both).
export function observedSize(e: ResizeObserverEntry): { width: number; height: number } {
  const box = e.borderBoxSize?.[0];
  return box ? { width: box.inlineSize, height: box.blockSize } : { width: e.contentRect.width, height: e.contentRect.height };
}

/// `bind:offsetHeight` without its read: Svelte's binding asks the element for
/// `offsetHeight` at every report of its observer, which lays the page out
/// again inside the frame being drawn, at every step of a window resize. This
/// takes the height from the report itself (rounded, as `offsetHeight` is).
export function borderHeight(set: (px: number) => void): Attachment<HTMLElement> {
  return (el) => {
    set(el.offsetHeight);
    const observer = new ResizeObserver((entries) => set(Math.round(observedSize(entries[entries.length - 1]).height)));
    observer.observe(el);
    return () => observer.disconnect();
  };
}

/// What Skathi paints in a system window of its own while it stays a part of this page's tree: the
/// settings' window (`SkWindow`'s root, `SettingsHost`) and a level of the context menu in its own
/// window (`.popmenu`, `PopupContextMenu`).
export const OWN_WINDOW_ROOTS = '.sk-window-root, .popmenu';

/// The event happened in one of those windows and not in the player's: one realm and one document,
/// so a pointer moved in the settings' window reaches `<main>`'s handlers as a `mousemove` in that
/// window's own coordinates (measured: `FPUI_GLASS_SETTINGS_SEQ` `move:`). Asked of the target's
/// ancestors, so it holds for whatever a window of its own holds.
export function inOwnWindow(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return typeof el?.closest === 'function' && el.closest(OWN_WINDOW_ROOTS) != null;
}
