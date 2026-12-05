/**
 * The seek preview while the seekbar is held (Settings → Appearance): the pure part of
 * `seekbar.svelte.ts`'s setting.
 */

/// Whether the hover preview (the frame, the time, the chapter's title) stays up while the seekbar's knob
/// is dragged. Off, a held bar has no preview at all, in every place and on every bar, the mini player's
/// too: the picture itself shows where the drag is. A hover without a press keeps its preview either way,
/// and after a release it comes back at the next move over the bar, not at once (`seek.held`). Precise
/// seeking's hint is not the preview and stays. On until the viewer switches it off (the owner,
/// 2026-12-03). Stored as `0` only: anything else, a missing key included, is on.
export function loadDragPreview(stored: string | null): boolean {
  return stored !== '0';
}

/// Whether the preview is drawn: it has something to show, and no press has held the bar since the last
/// hover move while the preview is switched off for a drag.
export function previewShown(open: boolean, held: boolean, dragPreview: boolean): boolean {
  return open && (dragPreview || !held);
}
