/**
 * What the top-right chip says while a stream has stopped mid-film to fill its
 * cache — `opening.streamStall`, drawn by TopBar; pure and tested.
 *
 * mpv stops a network stream whose cache ran dry (`paused-for-cache`) and
 * resumes it once `cache-pause-wait` seconds are buffered again;
 * `cache-buffering-state` is how far along that refill is, 0..100. Before this
 * the picture simply froze: the loading overlay covers only the wait before
 * the first frame (`opening.busy`), and the top-right chip that says "waiting
 * for data" is a torrent's. A torrent keeps that chip, which also knows about
 * peers; everything else that streams gets this.
 */

export interface StallFacts {
  /// mpv's `paused-for-cache`.
  stalled: boolean;
  hasFile: boolean;
  /// The loading overlay is up (`opening.busy`): it already says all of this.
  opening: boolean;
  /// A network source that is not a torrent.
  stream: boolean;
  /// `cache-buffering-state`, or null when there is no figure.
  percent: number | null;
  /// `cache-speed`, bytes a second, or null.
  speed: number | null;
}

export interface StallReadout {
  /// The refill as a whole percentage, or null when there is none to give —
  /// then the chip says it is waiting rather than inventing a 0 %.
  percent: number | null;
  /// The same for the bar, 0..1.
  progress: number | null;
  /// Bytes a second worth showing, or null.
  speed: number | null;
}

/** The chip's content, or null when there should be no chip. */
export function stallReadout(f: StallFacts): StallReadout | null {
  if (!f.stalled || !f.hasFile || f.opening || !f.stream) return null;
  // mpv can report 100 for a moment before it lets go of the stall; "100 %"
  // over a stopped picture reads as a fault, so it is not a figure here.
  const percent =
    f.percent !== null && Number.isFinite(f.percent) && f.percent < 100
      ? Math.max(0, Math.round(f.percent))
      : null;
  return {
    percent,
    progress: percent === null ? null : percent / 100,
    speed: f.speed !== null && Number.isFinite(f.speed) && f.speed > 0 ? f.speed : null,
  };
}
