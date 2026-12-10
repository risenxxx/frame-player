/**
 * An episode's opening and closing credits found without chapters (ROADMAP 46,
 * V2-32).
 *
 * The skip button reads chapter names, and most series carry no chapters at
 * all. Two searches stand in for them, both in the host:
 *
 * - **The opening, by sound.** What every episode of a season shares is its
 *   theme music, so the first minutes of this episode are compared with a
 *   neighbour from the queue (`introFind`, src/intro.rs) and the stretch they
 *   share is the opening.
 * - **The credits, by their song and by the picture** (`creditsFind`,
 *   src/credits.rs). A series that keeps its ending song shares it with a
 *   neighbour as it shares its opening, and that finds credits drawn over a
 *   picture; they end before the file does when a scene follows them. Credits
 *   whose music changes each episode still look the same: text on black. The
 *   last long run of black frames is the credits, moved past the last line of
 *   dialogue in the subtitles.
 *
 * The answers feed the same button as a chapter would (`endscreen.svelte.ts`).
 * Only whole files on disk are read: a local file, or a torrent's file once
 * every byte of it has arrived. A file still downloading reads zeros where it
 * has holes, and the demuxer hunting through those was measured spinning a core
 * for minutes. Nothing leaves the machine.
 */

import { untrack } from 'svelte';

import { creditsFind, introFind, thumbCacheClears } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';
import { latest } from './latest';
import { player } from './player.svelte';
import { neighbour, playlist } from './playlist.svelte';
import { isLocalFile, parseTorrentUrl } from './source';
import { torrent } from './torrent/state.svelte';

/// The opening is looked for this long after a file opens: chapters arrive
/// after `file-loaded` for some containers, and a file that has them needs none
/// of this. It also keeps a second of decoding off the moment the picture is
/// starting.
const INTRO_DELAY_MS = 4000;

/// The credits later: they are needed only at the end, and by then the
/// external subtitles they are checked against have been found.
const CREDITS_DELAY_MS = 30_000;

/// How often a neighbour still downloading is asked whether it has arrived,
/// when the credits were not found without it.
const NEIGHBOUR_POLL_MS = 30_000;

export interface FoundSpan {
  /// The source it was found for, as mpv holds it.
  path: string;
  start: number;
  end: number;
}

class Found {
  intro = $state<FoundSpan | null>(null);
  credits = $state<FoundSpan | null>(null);
  /// The file playing is all on disk: always for a local file, and for a
  /// torrent once its live figures say every byte has arrived. A boolean of its
  /// own so the searches below start again when a torrent completes during
  /// playback, rather than on every poll of its figures.
  whole = $derived.by(() => {
    if (!parseTorrentUrl(player.filePath ?? '')) return true;
    const status = torrent.status;
    return !!status && status.file_size > 0 && status.file_done >= status.file_size;
  });
}

export const found = new Found();

/// The opening found for this source, if it is the one found.
export function introOf(path: string | null): FoundSpan | null {
  return of(found.intro, path);
}

/// The closing credits found for this source, if they are the ones found.
export function creditsOf(path: string | null): FoundSpan | null {
  return of(found.credits, path);
}

function of(span: FoundSpan | null, path: string | null): FoundSpan | null {
  return span && path && span.path === path ? span : null;
}

/// The file a source's bytes are in, when every one of them is there.
///
/// A torrent's is asked of the live session, which knows piece by piece. The
/// offline answer (`torrentOfflineFile`) is not used: it judges a file by its
/// allocated size and lets up to 1/64 of it be missing, which is good enough
/// for a poster and not for a search that becomes a skip.
async function wholeOnDisk(path: string): Promise<string | null> {
  if (isLocalFile(path)) return path;
  const ref = parseTorrentUrl(path);
  if (!ref) return null;
  const file = await torrentLocalPath<{ path: string; complete: boolean } | null>(ref).catch(() => null);
  return file?.complete ? file.path : null;
}

const introSearches = latest();
const creditsSearches = latest();

/// Bumped when a neighbour the credits' search had to leave out has arrived
/// whole: the search runs again, for the file still open.
let creditsRetry = $state(0);

async function searchIntro(path: string, candidates: string[]) {
  const run = introSearches.begin();
  // One search, one admission: each `introFind` binds its own writes to the
  // host's clear count, and a clear between two neighbours ends the search
  // rather than letting the next one write a fingerprint after it.
  const clears = thumbCacheClears();
  const here = await wholeOnDisk(path);
  if (!here || run.stale) return;
  for (const candidate of candidates) {
    const there = await wholeOnDisk(candidate);
    if (run.stale || thumbCacheClears() !== clears) return;
    if (!there) continue;
    const span = await introFind({ path: here, neighbour: there }).catch(() => null);
    if (run.stale) return;
    if (span) {
      found.intro = { path, start: span.start, end: span.end };
      return;
    }
  }
}

async function searchCredits(path: string, subtitles: string[], candidates: string[]) {
  const run = creditsSearches.begin();
  // A clear of the caches ends the wait for a neighbour: the search it would
  // start again could write a fingerprint after the clear (as `searchIntro`).
  const clears = thumbCacheClears();
  const here = await wholeOnDisk(path);
  if (!here || run.stale) return;
  // The neighbours whose bytes are all here; the host tries them in order.
  // One still downloading is never read (holes read as zeros), but waited for.
  const neighbours: string[] = [];
  const waiting: string[] = [];
  for (const candidate of candidates) {
    const there = await wholeOnDisk(candidate);
    if (run.stale) return;
    if (there) neighbours.push(there);
    else waiting.push(candidate);
  }
  if (thumbCacheClears() !== clears) return;
  const span = await creditsFind({ path: here, subtitles, neighbours }).catch(() => null);
  if (run.stale) return;
  if (span) {
    found.credits = { path, start: span.start, end: span.end };
    return;
  }
  // Nothing without them: try again once one of them has arrived. Ends with
  // the run — another file, another queue, a retry of its own.
  while (waiting.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, NEIGHBOUR_POLL_MS));
    if (run.stale || thumbCacheClears() !== clears) return;
    for (const candidate of waiting) {
      const there = await wholeOnDisk(candidate);
      if (run.stale || thumbCacheClears() !== clears) return;
      if (there) {
        creditsRetry += 1;
        return;
      }
    }
  }
}

/// The neighbours an opening is compared with: the next episode first, the
/// previous one when this is the last.
function neighbours(path: string): string[] {
  return [neighbour(1), neighbour(-1)]
    .map((entry) => entry?.path)
    .filter((p): p is string => !!p && p !== path);
}

/**
 * Look for the opening and the credits of each file that opens without
 * chapters.
 *
 * Started from the page rather than at module scope: a `$effect` written at a
 * module's top level throws on import (see `initChrome`).
 */
export function initSkipDetect() {
  $effect(() => {
    const path = player.filePath;
    if (!path || !player.hasFile || player.hasChapters || player.duration <= 0 || !found.whole) return;
    // Re-read when the queue grows, which it does after a torrent's first
    // episode opens.
    void playlist.entries.length;
    void player.playlistPos;
    const candidates = untrack(() => neighbours(path));
    if (candidates.length === 0 || untrack(() => introOf(path))) return;
    const timer = setTimeout(() => void searchIntro(path, candidates), INTRO_DELAY_MS);
    return () => {
      clearTimeout(timer);
      // A search already running belongs to a file or a queue that is no
      // longer this one: a newer attempt makes it stale, so it cannot write
      // its answer over one that is current.
      introSearches.begin();
    };
  });
  $effect(() => {
    const path = player.filePath;
    if (!path || !player.hasFile || player.hasChapters || player.duration <= 0 || !found.whole) return;
    // The queue, for the song's neighbours, as the opening's search reads it,
    // and a neighbour that has finished downloading since.
    void playlist.entries.length;
    void player.playlistPos;
    void creditsRetry;
    if (untrack(() => creditsOf(path))) return;
    const timer = setTimeout(() => {
      // The external subtitle files mpv found for it, of every language: the
      // timing of any of them says when somebody is still talking.
      const subtitles = player.subTracks.filter((t) => t.external && t.path).map((t) => t.path as string);
      void searchCredits(path, subtitles, neighbours(path));
    }, CREDITS_DELAY_MS);
    return () => {
      clearTimeout(timer);
      creditsSearches.begin();
    };
  });
}
