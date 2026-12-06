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
