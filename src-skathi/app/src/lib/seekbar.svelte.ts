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
import { appearance, setAppearance } from './appearance.svelte';
import { chapterAt, player } from './player.svelte';
import { resume } from './resume.svelte';
import { seek } from './seek.svelte';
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

  hoverChapter = $derived(
    seek.hoverTime !== null && player.hasChapters ? chapterAt(seek.hoverTime) : null,
  );
}

export const seekbar = new SeekbarMarks();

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

