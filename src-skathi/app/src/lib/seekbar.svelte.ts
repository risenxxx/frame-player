/**
 * What the seekbar draws over the track besides the playhead: the chapter
 * notches, the A–B band, the chapter under the hover, and the hover preview's
 * shape. Derived from the player's mirrors and handed to `SeekBar.svelte` as
 * props.
 *
 * Out of the page's script. The preview's shape is the one piece of state:
 * it only ever moves to a real value (see `lastAspect`), so it has to outlive
 * the control bar, which leaves the page on the start screen.
 */

import { PREVIEW_PLACES, type PreviewPlace } from './appearance';
import { loadDragPreview, previewShown } from './drag-preview';
import { HoverRest } from './hover-rest';
import { appearance, setAppearance } from './appearance.svelte';
import { player } from './player.svelte';
import { chapterIndexAt } from './seek-segments';
import { resume } from './resume.svelte';
import { refitHover, seek } from './seek.svelte';
import { thumbs } from './thumbs.svelte';

class SeekbarMarks {
  /// Chapter boundaries as percentages of the bar. The one at zero is dropped:
  /// containers write it for the first chapter almost every time, and a notch
  /// under the very end of the track reads as a rendering artifact rather than
  /// as a boundary.
  chapterMarks = $derived(
    resume.barDuration > 0
      ? player.chapters
          .filter((c) => c.time > 0 && c.time < resume.barDuration)
          .map((c) => (c.time / resume.barDuration) * 100)
      : [],
  );
  /// The looping segment as a band on the bar. Drawn while only A is set too —
  /// a mark that appears the moment you press the key is what tells you the key
  /// did anything, and the band then grows with the playhead.
  abRegion = $derived.by(() => {
    if (player.loopA === null || resume.barDuration <= 0) return null;
    const from = Math.max(0, Math.min(player.loopA, resume.barDuration));
    const to = Math.max(from, Math.min(player.loopB ?? player.timePos, resume.barDuration));
    // mpv only loops while the position is inside the segment; past B it keeps
    // the marks but stops acting on them, and re-arms when playback returns.
    // The band says which of the two it is, or it would be claiming that
    // something is looping when nothing is.
    const armed = player.loopB === null || player.timePos < player.loopB;
    return {
      left: (from / resume.barDuration) * 100,
      width: ((to - from) / resume.barDuration) * 100,
      armed,
    };
  });

  /// The preview box's shape, and it **only ever moves to a real value**.
  ///
  /// `dwidth`/`dheight` are observed with `none`, so mpv reports them as
  /// *unavailable* whenever the VO reconfigures — which on a torrent happens
  /// every time playback stalls for pieces. Read directly, the box fell back to
  /// 16:9 for those frames and snapped back, which is the blink seen while
  /// hovering. Same rule as `media-title`, where a transient null must not erase
  /// what is already known: keep the last real one.
  lastAspect = $state('16 / 9');
  thumbAspect = $derived(this.lastAspect);

  /// Whether the hover popup has a frame to show. Read from the thumbnail
  /// module rather than from the source kind: a torrent earns previews part-way
  /// through playback, when its file finishes downloading, which no test of the
  /// URL could tell you.
  hasThumbs = $derived(thumbs.available);

  /// The chapter under the pointer, and none before the first chapter's start when that is later
  /// than the film's (`chapterIndexAt`): `chapterAt` gives the first chapter there, which would title
  /// a stretch the film leaves untitled.
  hoverChapter = $derived(
    seek.hoverTime !== null && player.hasChapters
      ? (player.chapters[chapterIndexAt(player.chapters.map((c) => c.time), seek.hoverTime)] ?? null)
      : null,
  );
}

export const seekbar = new SeekbarMarks();

/// How long a hover must rest on the bar before its preview opens: enough to skip a pass across the bar,
/// short enough not to be felt. 60 ms, chosen by hand: 120 felt slow, 50 was good, 60 for a margin (ROADMAP-v2 V2-16; a
/// constant, no setting).
export const HOVER_REST_MS = 60;
/// A return to the bar within this long after an open preview closed opens it again at once, so scanning
/// back and forth never waits twice.
export const HOVER_GRACE_MS = 300;

/// The gate in front of the hover preview (`hover-rest.ts`), fed by `SeekBar.svelte` from `seek.hoverTime`
/// and `seek.dragging`. Opening it fits the popup and makes the storyboard request the hover held back
/// while it waited (`refitHover`).
export const hoverRest = new HoverRest(HOVER_REST_MS, HOVER_GRACE_MS, (open) => {
  seek.rested = open;
  if (open) refitHover();
});

/// `lastAspect`'s standing effect. Call during a component's initialization —
/// see the `$effect` rule in docs/rules/frontend.md.
export function initThumbAspect() {
  $effect(() => {
    if (player.videoW > 0 && player.videoH > 0) {
      seekbar.lastAspect = `${player.videoW} / ${player.videoH}`;
    }
  });
}

// ---- The time readout on the right ------------------------------------------

const REMAINING_KEY = 'frameplayer.timeRemaining';

function loadRemaining(): boolean {
  try {
    return localStorage.getItem(REMAINING_KEY) === '1';
  } catch {
    return false;
  }
}

/// Whether the readout at the right end of the bar shows the length of the
/// file or what is left of it. A click on it switches, and the choice is the
/// viewer's for good — the same convention as every player that has one.
class TimeReadout {
  remaining = $state(loadRemaining());
}

export const timeReadout = new TimeReadout();

export function toggleRemaining() {
  timeReadout.remaining = !timeReadout.remaining;
  try {
    localStorage.setItem(REMAINING_KEY, timeReadout.remaining ? '1' : '0');
  } catch {
    // the choice simply will not survive a restart
  }
}

/// What is left in *real* time: at 2× a minute of film takes thirty seconds,
/// at 0.5× two minutes. That is the number the readout exists for — "how long
/// until this is over" — and the film's own remainder is one subtraction away
/// on the bar anyway.
export function remainingSeconds(duration: number, position: number, speed: number): number {
  const left = Math.max(0, duration - position);
  return speed > 0 ? left / speed : left;
}

// ---- How thick the bar is ----------------------------------------------------

const THICKNESS_KEY = 'frameplayer.seekbarThickness';

/// The viewer's choice of bar: the track, the knob and the band around them
/// that takes the pointer, all three together — a thicker line with the same
/// hit area would only look easier to grab.
export const SEEKBAR_THICKNESS = ['normal', 'thick', 'thicker'] as const;
export type SeekbarThickness = (typeof SEEKBAR_THICKNESS)[number];

/// Pixels: the track, the knob's diameter, and the hit band above and below.
export const THICKNESS_PX: Record<SeekbarThickness, { track: number; knob: number; pad: number }> = {
  normal: { track: 4, knob: 12, pad: 6 },
  thick: { track: 7, knob: 16, pad: 8 },
  thicker: { track: 10, knob: 20, pad: 10 },
};

function loadThickness(): SeekbarThickness {
  try {
    const v = localStorage.getItem(THICKNESS_KEY);
    return SEEKBAR_THICKNESS.find((t) => t === v) ?? 'normal';
  } catch {
    return 'normal';
  }
}

// ---- How the hover preview's text stands ---------------------------------------

const PREVIEW_TEXT_KEY = 'frameplayer.previewText';

/// The time and the chapter's title under the preview's frame: `stacked`, the
/// title on a line under the time; `row`, the two side by side on one line, as
/// the mini player always has them. Not one of the linked choices of the look
/// (`appearance.ts`): it follows nothing and nothing follows it, and it holds in
/// every place and on every bar. The mini player keeps its own row whatever
/// this says. `row` until the viewer picks (the owner, 2026-12-03).
export const PREVIEW_TEXTS = ['stacked', 'row'] as const;
export type PreviewText = (typeof PREVIEW_TEXTS)[number];

function loadPreviewText(): PreviewText {
  try {
    const v = localStorage.getItem(PREVIEW_TEXT_KEY);
    return PREVIEW_TEXTS.find((t) => t === v) ?? 'row';
  } catch {
    return 'row';
  }
}

// ---- The preview while the bar is held ----------------------------------------

const DRAG_PREVIEW_KEY = 'frameplayer.dragPreview';

/// Whether the hover preview stays up while the knob is dragged: `drag-preview.ts` (the pure part, the
/// stored value's reading and when the preview is drawn), here the key, the state and its setter.
export { loadDragPreview, previewShown };

function readDragPreview(): boolean {
  try {
    return loadDragPreview(localStorage.getItem(DRAG_PREVIEW_KEY));
  } catch {
    return true;
  }
}

// ---- Where the hover preview sits ---------------------------------------------

/// Where the hover preview (the frame, the time, the chapter's title) sits
/// against a control bar that is a panel with an edge, which is version 2's:
/// - `above`: all of it over the picture, clear of the bar's top edge;
/// - `near`: on a plate of its own, down by the track, over the bar's edge;
/// - `overlap`: the frame resting on the bar's top edge and the text under
///   that edge, inside the bar, straight on its glass.
/// The bar's edge must not run through a line of text in any of them: a plate
/// under the text or a line wholly on one side. The classic bar has no edge
/// and no such choice.
///
/// One of the four linked choices of the look (`appearance.ts`): until the
/// viewer picks a place it follows the bar's style, and only a pick is stored.
export { PREVIEW_PLACES, type PreviewPlace };

/// Whether the control bar is a panel (version 2's glass or matte bar).
export function barIsPanel(): boolean {
  return appearance.panel;
}

class SeekbarLook {
  thickness = $state<SeekbarThickness>(loadThickness());
  previewText = $state<PreviewText>(loadPreviewText());
  dragPreview = $state(readDragPreview());
  /// The place in force.
  get previewPlace(): PreviewPlace {
    return appearance.look.preview;
  }
}

export const seekbarLook = new SeekbarLook();

export function setPreviewPlace(v: PreviewPlace) {
  setAppearance('preview', v);
}

export function setSeekbarThickness(v: SeekbarThickness) {
  seekbarLook.thickness = v;
  try {
    localStorage.setItem(THICKNESS_KEY, v);
  } catch {
    // the choice simply will not survive a restart
  }
}

export function setPreviewText(v: PreviewText) {
  seekbarLook.previewText = v;
  try {
    localStorage.setItem(PREVIEW_TEXT_KEY, v);
  } catch {
    // the choice simply will not survive a restart
  }
}

export function setDragPreview(v: boolean) {
  seekbarLook.dragPreview = v;
  try {
    localStorage.setItem(DRAG_PREVIEW_KEY, v ? '1' : '0');
  } catch {
    // the choice simply will not survive a restart
  }
}
