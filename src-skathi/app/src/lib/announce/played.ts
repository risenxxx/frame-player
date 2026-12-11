/**
 * The videos an announcement's post played in the player. Each is the feed's, nobody's film: like
 * the demo, it stays out of the watch history and the resume snapshot (`history.svelte.ts`). Kept
 * for the life of the page only — the feed names the same address the next time.
 */
const played = new Set<string>();

export function markAnnouncementSource(url: string) {
  played.add(url);
}

export function isAnnouncementSource(path: string | null | undefined): boolean {
  return !!path && played.has(path);
}
