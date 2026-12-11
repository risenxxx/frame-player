/**
 * What an import would bring, as the screen counts it: one number per switch. Pure; the merge it
 * counts with is the one that runs (`merge.ts`), against what is here now.
 */
import { GROUPS, allowed, merge, takenBy, type Group, type Stored } from './merge';

/** A switch of the screen: the four groups of stored values, and the subtitle fonts (files). */
export const PICKS = [...GROUPS, 'fonts'] as const;
export type Pick = (typeof PICKS)[number];

export interface Files {
  fonts: number;
  fontBytes: number;
  options: number;
  apiKey: boolean;
}

export const NOTHING: Record<Pick, number> = { history: 0, tracks: 0, keys: 0, settings: 0, fonts: 0 };

export function planOf(theirs: Stored, files: Files, ours: (key: string) => string | null): Record<Pick, number> {
  const every: ReadonlySet<Group> = new Set(GROUPS);
  const result = merge(allowed(theirs, every), ours, every);
  return {
    // Videos to go on with and recent links: the titles and subtitle lists that come with them are theirs, not more.
    // With none of either, what else the history would bring (a title, a subtitle list) is still something to bring.
    history: (result.taken.positions ?? 0) + (result.taken.links ?? 0) || takenBy(result, 'history'),
    tracks: takenBy(result, 'tracks'),
    keys: takenBy(result, 'keys'),
    // mpv.conf's options and the viewer's own OpenSubtitles key are settings too.
    settings: takenBy(result, 'settings') + files.options + (files.apiKey ? 1 : 0),
    fonts: files.fonts,
  };
}

/** How many torrents version 1 remembers: they are not moved by this import, and the screen says so. */
export function torrentsOf(theirs: Stored): number {
  try {
    const stored: unknown = JSON.parse(theirs['frameplayer.torrents'] ?? '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.keys(stored).length : 0;
  } catch {
    return 0;
  }
}
