/**
 * A series' opening found by its sound, for an episode without chapters
 * (ROADMAP 46).
 *
 * The skip button reads chapter names, and most series carry no chapters at
 * all. What every episode of a season shares is its theme music, so the host
 * compares the first minutes of this episode with a neighbour from the queue
 * (`introFind`, src/intro.rs) and answers the stretch they share. The answer
 * feeds the same button (`endscreen.svelte.ts`), as an opening.
 *
 * Only whole files on disk are compared: a local file, or a torrent's file once
 * every byte of it has arrived. A file still downloading reads zeros where it
 * has holes, and a fingerprint of zeros still matches something. Nothing leaves
 * the machine.
 */

import { untrack } from 'svelte';

import { introFind } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';
import { latest } from './latest';
import { player } from './player.svelte';
import { neighbour, playlist } from './playlist.svelte';
import { isLocalFile, parseTorrentUrl } from './source';
import { torrent } from './torrent/state.svelte';

/// Started this long after a file opens: chapters arrive after `file-loaded`
/// for some containers, and a file that has them needs none of this. It also
/// keeps a second of decoding off the moment the picture is starting.
const START_DELAY_MS = 4000;

export interface FoundIntro {
  /// The source it was found for, as mpv holds it.
  path: string;
  start: number;
  end: number;
}

class Intro {
  found = $state<FoundIntro | null>(null);
  /// The file playing is all on disk: always for a local file, and for a
  /// torrent once its live figures say every byte has arrived. A boolean of its
  /// own so the search starts again when a torrent completes during playback,
  /// rather than on every poll of its figures.
  whole = $derived.by(() => {
    if (!parseTorrentUrl(player.filePath ?? '')) return true;
    const status = torrent.status;
    return !!status && status.file_size > 0 && status.file_done >= status.file_size;
  });
}

export const intro = new Intro();

/// The opening found for this source, if it is the one found.
export function introOf(path: string | null): FoundIntro | null {
  const found = intro.found;
  return found && path && found.path === path ? found : null;
}

/// The file a source's bytes are in, when every one of them is there.
///
/// A torrent's is asked of the live session, which knows piece by piece. The
/// offline answer (`torrentOfflineFile`) is not used: it judges a file by its
/// allocated size and lets up to 1/64 of it be missing, which is good enough
/// for a poster and not for sound that becomes a skip.
async function wholeOnDisk(path: string): Promise<string | null> {
  if (isLocalFile(path)) return path;
  const ref = parseTorrentUrl(path);
  if (!ref) return null;
  const file = await torrentLocalPath<{ path: string; complete: boolean } | null>(ref).catch(() => null);
  return file?.complete ? file.path : null;
}

const searches = latest();

async function search(path: string, candidates: string[]) {
  const run = searches.begin();
  const here = await wholeOnDisk(path);
  if (!here || run.stale) return;
  for (const candidate of candidates) {
    const there = await wholeOnDisk(candidate);
    if (run.stale) return;
    if (!there) continue;
    const span = await introFind({ path: here, neighbour: there }).catch(() => null);
    if (run.stale) return;
    if (span) {
      intro.found = { path, start: span.start, end: span.end };
      return;
    }
  }
}

/**
 * Look for the opening of each file that opens without chapters.
 *
 * Started from the page rather than at module scope: a `$effect` written at a
 * module's top level throws on import (see `initChrome`).
 */
export function initIntroDetect() {
  $effect(() => {
    const path = player.filePath;
    if (!path || !player.hasFile || player.hasChapters || player.duration <= 0 || !intro.whole) return;
    // The neighbours: the next episode first, the previous one when this is the
    // last. Re-read when the queue grows, which it does after a torrent's
    // first episode opens.
    void playlist.entries.length;
    void player.playlistPos;
    const candidates = untrack(() =>
      [neighbour(1), neighbour(-1)]
        .map((entry) => entry?.path)
        .filter((p): p is string => !!p && p !== path),
    );
    if (candidates.length === 0 || untrack(() => introOf(path))) return;
    const timer = setTimeout(() => void search(path, candidates), START_DELAY_MS);
    return () => {
      clearTimeout(timer);
      // A search already running belongs to a file or a queue that is no
      // longer this one: a newer attempt makes it stale, so it cannot write
      // its answer over one that is current.
      searches.begin();
    };
  });
}
