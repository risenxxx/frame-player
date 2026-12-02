// How the seekbar on a panel (the glass and matte bars) draws what a torrent has on disk: the value of
// `data-seek-ranges` on the document, which Overrides.svelte's rules read.
//
// FPUI_GLASS_SEEK_RANGES=fill|fill-always|edge|line. `fill` is the default (the user's pick,
// 2026-11-28): three tones, the fainter track only under a source that has a map, what is there a
// fill of the track's full height. `line` is the thin white line it replaced; `edge` and
// `fill-always` are the other two candidates of that comparison.

export const SEEK_RANGES = ['fill', 'fill-always', 'edge', 'line'] as const;
export type SeekRanges = (typeof SEEK_RANGES)[number];

/** FPUI_GLASS_SEEK_RANGES as the attribute's value: one of the four, unset or anything else `fill`. */
export function seekRangesArg(env: string): SeekRanges {
  return (SEEK_RANGES as readonly string[]).includes(env) ? (env as SeekRanges) : 'fill';
}
