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
import { skipLog } from './skip-log';
import { isLocalFile, parseTorrentUrl } from './source';
import { torrent } from './torrent/state.svelte';

/// The opening is looked for this long after a file's first frames are up
/// (`notePlaying`): chapters arrive after `file-loaded` for some containers,
/// and a file that has them needs none of this. From the first frames rather
/// than from the open, where it was four seconds whatever the file: the
/// decoding stays off the moment the picture is starting, and an opening at
/// the start of a file is known three seconds sooner.
const INTRO_SETTLE_MS = 1000;

/// The credits later: they are needed only at the end, and by then the
/// external subtitles they are checked against have been found.
const CREDITS_DELAY_MS = 30_000;

/// ...unless the file was opened this close to its end (a resumed position):
/// then they are looked for as soon as the picture has settled.
const CREDITS_NEAR_SECONDS = 12 * 60;
const CREDITS_SOON_MS = 3000;

/// The next file's opening is looked for this long after this file's first
/// frames: after its own two searches, one thing at a time.
const AHEAD_DELAY_MS = 45_000;

/// Openings remembered by file, this many: a queue's worth of going back and
/// forth.
const KNOWN_ENTRIES = 32;

/// How often a neighbour still downloading is asked whether it has arrived,
/// when the credits were not found without it.
const NEIGHBOUR_POLL_MS = 30_000;

export interface FoundSpan {
  /// The source it was found for, as mpv holds it.
  path: string;
  start: number;
  end: number;
  /// Where playback was when this was found, when that was already inside it:
  /// the offer is first shown there rather than at `start`, which had passed.
  late?: number;
}

/// A span as the host found it, for the file playing now: marked late when
/// playback is already inside it.
function arrived(path: string, span: { start: number; end: number }): FoundSpan {
  const pos = player.timePos;
  const inside = player.filePath === path && pos > span.start && pos < span.end;
  return { path, start: span.start, end: span.end, late: inside ? pos : undefined };
}

class Found {
  intro = $state<FoundSpan | null>(null);
  credits = $state<FoundSpan | null>(null);
  /// The file playing is all on disk: always for a local file, and for a
  /// torrent once its live figures say every byte has arrived. A boolean of its
  /// own so the searches below start again when a torrent completes during
  /// playback, rather than on every poll of its figures.
  /// The file whose first frames are up (`notePlaying`): the searches wait for
  /// it, so they never start under a file that is still opening.
  playing = $state<string | null>(null);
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

/// From the page's `file-loaded` hook: a file has opened, the one before it
/// or the same one again. What was confirmed and what was playing belong to
/// the open before, so an opening remembered for this path is asked of the
/// host again.
export function noteFileOpened() {
  confirmed = null;
  found.playing = null;
}

/// From the page's `playback-restart` hook: frames of this file are being
/// produced.
export function notePlaying() {
  if (found.playing !== player.filePath) found.playing = player.filePath;
}

/// A remembered opening, and the file it was found against: asking the host
/// about the same two files again is how it is confirmed.
interface Known {
  start: number;
  end: number;
  against: string;
}

/// Openings already found, by file: one found ahead for the next episode
/// (`searchAhead`), or for a file the viewer comes back to. Shown the moment
/// the file opens. Emptied with the thumbnail cache, as the fingerprints are.
const known = new Map<string, Known>();
let knownClears = -1;

function remember(path: string, span: { start: number; end: number }, against: string) {
  const clears = thumbCacheClears();
  if (clears !== knownClears) known.clear();
  knownClears = clears;
  known.delete(path);
  known.set(path, { start: span.start, end: span.end, against });
  while (known.size > KNOWN_ENTRIES) known.delete(known.keys().next().value as string);
}

function remembered(path: string): Known | null {
  return thumbCacheClears() === knownClears ? (known.get(path) ?? null) : null;
}

/// One line per file and reason: the effects below run again whenever the
/// queue changes.
let saidFor: string | null = null;
const saidLines = new Set<string>();

function sayOnce(path: string, line: string) {
  if (saidFor !== path) {
    saidFor = path;
    saidLines.clear();
  }
  if (saidLines.has(line)) return;
  saidLines.add(line);
  skipLog(line);
}

/// The file whose opening the host has answered for since it opened. One
/// shown from memory is shown at once and searched all the same: the host
/// reads the file's size and date, the memory here only its path.
let confirmed: string | null = null;

/// Ask the host about an opening shown from memory, against the same file it
/// was found against: the same two files give the same answer, so a different
/// one means another file has taken this path since. Then it is withdrawn and
/// looked for anew — through "nothing shown", so a countdown running on the
/// old range ends with it rather than passing to a new one. An answer that
/// could not be had (the other file gone, the host failing) leaves it shown.
async function confirmIntro(path: string, memory: Known, candidates: string[]) {
  const run = introSearches.begin();
  // One admission for the whole of it, the search anew included, as
  // `searchIntro` has: nothing is asked of the host after a clear of the
  // caches, which would write a fingerprint the clear was meant to remove.
  const clears = thumbCacheClears();
  const here = await wholeOnDisk(path);
  if (run.stale) return;
  const there = here ? await wholeOnDisk(memory.against) : null;
  if (run.stale || thumbCacheClears() !== clears) return;
  const answer = here && there ? await introFind({ path: here, neighbour: there }).then((span) => ({ span }), () => null) : null;
  if (run.stale || thumbCacheClears() !== clears) return;
  const same = !answer || (!!answer.span && Math.abs(answer.span.start - memory.start) <= 0.5 && Math.abs(answer.span.end - memory.end) <= 0.5);
  if (same) {
    confirmed = path;
    return;
  }
  found.intro = null;
  known.delete(path);
  skipLog('the opening known before the file opened is not in the file now: withdrawn, looked for anew');
  void searchIntro(path, candidates);
}

const introSearches = latest();
const creditsSearches = latest();
const aheadSearches = latest();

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
  const began = performance.now();
  let compared = 0;
  for (const candidate of candidates) {
    const there = await wholeOnDisk(candidate);
    if (run.stale || thumbCacheClears() !== clears) return;
    if (!there) continue;
    compared += 1;
    const span = await introFind({ path: here, neighbour: there }).catch(() => null);
    if (run.stale) return;
    if (span) {
      remember(path, span, candidate);
      found.intro = arrived(path, span);
      confirmed = path;
      skipLog(`opening found ${span.start.toFixed(1)}-${span.end.toFixed(1)} in ${Math.round(performance.now() - began)} ms, playback at ${player.timePos.toFixed(1)}`);
      return;
    }
  }
  confirmed = path;
  skipLog(
    compared
      ? `no opening found against ${compared} neighbour(s) in ${Math.round(performance.now() - began)} ms`
      : 'no opening looked for: no neighbour is all on disk',
  );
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
  const began = performance.now();
  const span = await creditsFind({ path: here, subtitles, neighbours }).catch(() => null);
  if (run.stale) return;
  const took = `in ${Math.round(performance.now() - began)} ms, ${neighbours.length} neighbour(s), ${subtitles.length} subtitle file(s)`;
  if (span) {
    found.credits = arrived(path, span);
    skipLog(`credits found ${span.start.toFixed(1)}-${span.end.toFixed(1)} of ${player.duration.toFixed(1)} ${took}, playback at ${player.timePos.toFixed(1)}`);
    return;
  }
  skipLog(`no credits found ${took}${waiting.length ? `, ${waiting.length} neighbour(s) still downloading` : ''}`);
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

/// The next file's opening, found while this one plays: both fingerprints are
/// on disk by the time it opens, and its button is there from its first frame
/// instead of a few seconds in. One search, against this file only; whatever
/// it does not find is looked for again when the file opens, as before.
async function searchAhead(path: string) {
  const run = aheadSearches.begin();
  const next = neighbour(1)?.path;
  if (!next || next === path || remembered(next)) return;
  const clears = thumbCacheClears();
  const here = await wholeOnDisk(path);
  if (!here || run.stale) return;
  const there = await wholeOnDisk(next);
  if (!there || run.stale || thumbCacheClears() !== clears) return;
  const began = performance.now();
  const span = await introFind({ path: there, neighbour: here }).catch(() => null);
  if (run.stale) return;
  if (span) remember(next, span, path);
  skipLog(`the next file's opening ${span ? `found ahead ${span.start.toFixed(1)}-${span.end.toFixed(1)}` : 'not found ahead'} in ${Math.round(performance.now() - began)} ms`);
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
    if (!path || !player.hasFile || player.duration <= 0 || found.playing !== path) return;
    if (player.hasChapters) return sayOnce(path, 'the file has chapters: the button follows their names, nothing is searched');
    if (!found.whole) return sayOnce(path, 'nothing is searched yet: the torrent\'s file is not all on disk');
    // Re-read when the queue grows, which it does after a torrent's first
    // episode opens.
    void playlist.entries.length;
    void player.playlistPos;
    const memory = untrack(() => remembered(path));
    const shown = untrack(() => introOf(path));
    if (shown && (confirmed === path || !memory)) return;
    if (!shown && memory) {
      found.intro = { path, start: memory.start, end: memory.end };
      sayOnce(path, `opening ${memory.start.toFixed(1)}-${memory.end.toFixed(1)} known before the file opened`);
    }
    const candidates = untrack(() => neighbours(path));
    if (candidates.length === 0 && !memory) return sayOnce(path, 'no opening looked for: no other file in the queue to compare with');
    const timer = setTimeout(() => void (memory ? confirmIntro(path, memory, candidates) : searchIntro(path, candidates)), INTRO_SETTLE_MS);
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
    if (!path || !player.hasFile || player.hasChapters || player.duration <= 0 || !found.whole || found.playing !== path) return;
    // The queue, for the song's neighbours, as the opening's search reads it,
    // and a neighbour that has finished downloading since.
    void playlist.entries.length;
    void player.playlistPos;
    void creditsRetry;
    if (untrack(() => creditsOf(path))) return;
    const search = () => {
      // The external subtitle files mpv found for it, of every language: the
      // timing of any of them says when somebody is still talking.
      const subtitles = player.subTracks.filter((t) => t.external && t.path).map((t) => t.path as string);
      void searchCredits(path, subtitles, neighbours(path));
    };
    let timer = setTimeout(() => {
      if (player.duration - player.timePos < CREDITS_NEAR_SECONDS) search();
      else timer = setTimeout(search, CREDITS_DELAY_MS - CREDITS_SOON_MS);
    }, CREDITS_SOON_MS);
    return () => {
      clearTimeout(timer);
      creditsSearches.begin();
    };
  });
  $effect(() => {
    const path = player.filePath;
    if (!path || !player.hasFile || player.hasChapters || player.duration <= 0 || !found.whole || found.playing !== path) return;
    void playlist.entries.length;
    void player.playlistPos;
    const timer = setTimeout(() => void searchAhead(path), AHEAD_DELAY_MS);
    return () => {
      clearTimeout(timer);
      aheadSearches.begin();
    };
  });
}
