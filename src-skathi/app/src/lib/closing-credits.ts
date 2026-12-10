/**
 * Where a file's closing credits begin, from what is known of it: a chapter
 * named as credits, or credits found by their song or the picture
 * (`skip-detect.svelte.ts`).
 *
 * The history's question, not the end screen's: a viewer who stops in the
 * credits — leaves for the start screen, closes the window — has watched the
 * film, and a "continue watching" card that opens on the cast list is the
 * 97 % entry this list exists to avoid, only earlier.
 */

/// A chapter, reduced to what this asks of it.
export interface CreditsChapter {
  time: number;
  credits: boolean;
}

/// The share of the file before which a credits chapter is an opening's, not
/// the closing one: "Opening credits" is matched by the opening's pattern, but
/// an "Ending" or "Credits" chapter near the start is somebody's cold open.
const CLOSING_FROM = 0.5;

/// The earliest start of closing credits, or null when none are known. A
/// chapter of credits in the first half does not count; found credits do —
/// the search looks only at the end of the file.
export function closingCreditsStart(
  chapters: readonly CreditsChapter[],
  duration: number,
  found: number | null,
): number | null {
  let start = found !== null && found > 0 ? found : null;
  if (duration > 0) {
    for (const chapter of chapters) {
      if (!chapter.credits || chapter.time < duration * CLOSING_FROM) continue;
      if (start === null || chapter.time < start) start = chapter.time;
    }
  }
  return start;
}
