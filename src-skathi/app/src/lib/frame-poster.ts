/**
 * The start screen's poster, taken from the picture playback shows
 * (ROADMAP-v2 V2-12, step 3).
 *
 * A card's picture used to be decoded from the file at the watch position
 * (`poster_frame`): software decoding, colour rebuilt by `color.rs`, an HDR
 * frame tone-mapped by our own approximation, and nothing at all for a link or
 * for a torrent whose holes read back as zeros. The frame playback has on
 * screen is all of that done already, by playback's own renderer: one mpv
 * `screenshot-to-file … video` gives it, tone-mapped to SDR by mpv for an HDR
 * film, and `poster_from_frame` scales it, refuses a degenerate one
 * (`poster_usable`: black, a white flash, a flat card) and files it under the
 * source id the history uses. `posterOf` reads a saved poster before decoding
 * anything, so a refused or missing frame leaves the decode as before.
 *
 * **Why a screenshot and not a read-back of the presented texture**, which is
 * what the roadmap first said: the presented frame of an HDR film is PQ (or
 * extended linear), so a JPEG of it needs a tone mapping of our own on both
 * systems, while mpv's screenshot renders the same frame through the same
 * renderer to SDR — and the route already existed for links. Decided by the
 * owner, 2026-12-10.
 *
 * **When.** The card should show where the film was left, and nothing says in
 * advance which frame that will be. So a frame is taken:
 * - when the file is closed from inside the player — back to the start screen,
 *   another file opened, the next or the previous of a playlist
 *   (`posterBeforeClose`, awaited before mpv is told to leave the file);
 * - and on a schedule while it plays (`PosterClock`, frame-poster-plan.ts): a
 *   first one early, then every couple of minutes, and whenever the picture
 *   stands paused at a new place. That is what covers a window closed or the
 *   app quit with the film open, where nothing can be waited for.
 * A frame Rust refuses leaves the last good one in place.
 *
 * Every source: a local file, a link (behind its own switch, `linkPostersOn`:
 * that is the one picture of a link kept on disk with its address), a torrent
 * (filed with its file on this disk as the source, so the link switch does not
 * take it, as the torrent's own capture before this one filed it). Not a demo,
 * not a private source, not a place the history would not keep (before its
 * start, past the finished fraction, a song), not a cast session (mpv is parked
 * on the frame it handed over), and not while mpv is seeking or waiting for the
 * network, when the picture on screen is not the one at the position.
 *
 * **The screenshot goes with mpv's `async` prefix.** Measured with the mpv
 * 0.41 command line on a 4K60 HEVC stream over loopback HTTP, one
 * `screenshot-to-file … video` every 5 s for a minute: the plain command
 * answered in 60–270 ms and playback dropped about one frame per shot (11 and
 * 12 in two runs of 11 shots, 0 without shots); with `async` it answered at
 * once and nothing dropped. Why the plain call drops is not settled by mpv's
 * source — the command runs on a worker thread either way and lets go of the
 * core while it writes the file — so the measurement is the reason, and what
 * `async` provably changes is only that the caller (here the libmpv client
 * call) does not wait; in this host that call holds the page's thread for as
 * long as it runs (v2-host). The command then answers before mpv has even
 * grabbed the frame, so every way out of a capture first waits for a whole
 * JPEG (`posterFrameReady`) — and the close waits for it before `stop` or
 * `loadfile`, or the grab could land after the file is gone.
 */

import { command, getProperty } from '$host/mpv';
import { discardPosterFrame, forgetPoster, posterFramePath, posterFrameReady, posterFromFrame, sweepPosterFrames } from '$host/thumbs';
import { torrentLocalPath } from '$host/torrents';

import { onBeforeClose } from './before-close';
import { isDemoSource } from './demo.svelte';
import { historyClears, isPrivatePath, linkPostersOn, onPosterForgotten, posterRenewed, positionKept } from './history.svelte';
import { PosterClock } from './frame-poster-plan';
import { playback } from './playback.svelte';
import { isNetworkSource, player } from './player.svelte';
import { parseTorrentUrl, sourceId } from './source';

/// The longest a close waits for its frame. mpv answered a 4K frame's JPEG in
/// about a tenth of a second; past this the file is left without one, and the
/// schedule's last frame stands.
const CLOSE_WAIT_MS = 700;

/// The file being watched and its schedule; a new file gets a new clock.
let current: string | null = null;
let clock = new PosterClock();
/// Where a torrent's frame is filed from: its file on this disk, looked up once
/// per file (the stream server may be gone by the time the file is closed).
let torrentFile: { of: string; path: string | null } | null = null;
/// The capture in flight, which the close waits for rather than starting a second:
/// until its frame is grabbed (`grabbed`) when it is the closing frame, until it
/// is filed (`done`) when it is not.
type Busy = { done: Promise<void>; grabbed: Promise<void> };
let busy: Busy | null = null;
/// The file and the place the capture in flight is taking, once it has decided.
let capturing: { path: string; pos: number } | null = null;

// The history deleted this file's poster (a seek back before the start floor,
// a finish): the next frame is taken as if none had been.
onPosterForgotten((id) => {
  if (current && sourceId(current) === id) clock = new PosterClock();
});

/// Once at start: frames a run that ended mid-capture left in the cache are
/// swept, and the close is told to wait for this file's frame.
export function initFramePosters() {
  void sweepPosterFrames().catch(() => {});
  onBeforeClose(posterBeforeClose);
}

/// What a frame of `path` is filed under as its source, or null when none is
/// to be taken of it. A torrent's local file is null until looked up.
function posterSource(path: string): string | null {
  if (isDemoSource(path) || isPrivatePath(path)) return null;
  if (parseTorrentUrl(path)) {
    const local = torrentFile?.of === path ? torrentFile.path : null;
    // The file on disk is what is filed, so it is the one a folder's exclusion is asked about.
    return local && !isPrivatePath(local) ? local : null;
  }
  if (isNetworkSource(path)) return linkPostersOn() ? path : null;
  return path;
}

/// Whether the picture on screen is a frame of this file worth a poster at all.
function showsVideo(): boolean {
  return player.duration > 0 && player.videoW > 0 && !playback.session;
}

function follow(path: string | null) {
  if (path === current) return;
  current = path;
  clock = new PosterClock();
  torrentFile = null;
  const ref = path ? parseTorrentUrl(path) : null;
  if (!path || !ref) return;
  torrentFile = { of: path, path: null };
  void torrentLocalPath<{ path: string } | null>(ref)
    .then((local) => {
      if (torrentFile?.of === path) torrentFile.path = local?.path ?? null;
    })
    .catch(() => {});
}

/// Called once a second, beside the position bookkeeping.
export function tickFramePoster() {
  const path = player.filePath;
  follow(path);
  if (!path || !posterSource(path) || !showsVideo() || busy) return;
  start((grabbed) => step(path, clock, grabbed));
}

/// Runs a capture as `busy`; `grabbed` is called once mpv has the frame (or
/// there will be none), which is all a close has to wait for.
function start(run: (grabbed: () => void) => Promise<void>): Promise<void> {
  let grabbed!: () => void;
  const was = new Promise<void>((done) => (grabbed = done));
  const done = run(grabbed).finally(() => {
    grabbed();
    if (busy?.done === done) busy = null;
  });
  busy = { done, grabbed: was };
  return was;
}

async function step(path: string, of: PosterClock, grabbed: () => void) {
  const pos = player.timePos;
  // `seeking` is read rather than mirrored: asked once a second, and a failed
  // read counts as settled.
  const seeking = await getProperty('seeking', 'flag').catch(() => false);
  if (player.filePath !== path) return;
  if (!of.tick(player.paused, pos, !seeking && !player.stalled)) return;
  if (!positionKept(path, pos, player.duration)) return;
  await capture(path, pos, of, grabbed);
}

/**
 * The frame on screen, filed as the poster of the file about to be closed;
 * awaited before mpv is told to leave it (`stop`, `loadfile`, a playlist move),
 * at most `CLOSE_WAIT_MS`. Nothing when the frame would not be kept, or the
 * schedule has just taken this one (a pause that settled).
 */
export async function posterBeforeClose(): Promise<void> {
  const path = player.filePath;
  if (!path) return;
  follow(path);
  const until = performance.now() + CLOSE_WAIT_MS;
  if (busy) {
    // A frame of the schedule being taken here is the frame on screen: mpv
    // having it is enough. Another place's (a seek since) or another file's
    // is let finish first, and then this one is taken, in the same budget.
    if (capturing?.path === path && Math.abs(capturing.pos - player.timePos) < 1) {
      await within(busy.grabbed, until);
      return;
    }
    await within(busy.done, until);
    if (busy || player.filePath !== path) return;
  }
  if (!posterSource(path) || !showsVideo() || player.stalled) return;
  const pos = player.timePos;
  if (!clock.worthAtClose(pos) || !positionKept(path, pos, player.duration)) return;
  const seeking = await getProperty('seeking', 'flag').catch(() => false);
  if (seeking || player.filePath !== path || performance.now() >= until) return;
  // Another close waiter started a capture while this one read `seeking`: join it. (The cast undoes
  // the narrowing from before the await, which the other waiter's `start` can have made stale.)
  const other = busy as Busy | null;
  if (other) {
    await within(other.grabbed, until);
    return;
  }
  await within(start((grabbed) => capture(path, pos, clock, grabbed)), until);
}

/// `p`, or `until` (a `performance.now()` time), whichever comes first.
function within(p: Promise<void>, until: number): Promise<void> {
  return Promise.race([p, new Promise<void>((done) => setTimeout(done, Math.max(0, until - performance.now())))]);
}

async function capture(path: string, pos: number, of: PosterClock, grabbed: () => void) {
  let filed = false;
  const clearsAt = historyClears();
  capturing = { path, pos };
  try {
    const target = await posterFramePath();
    // `video`: the picture without subtitles or OSD. `async` (see the head of
    // this file): the command answers before mpv grabs the frame, which it
    // does a moment later on a worker.
    await command('async', ['screenshot-to-file', target, 'video']);
    // Waited for on every path, so nothing below deletes the file before mpv
    // has finished writing it (mpv would write it again after the delete).
    const ready = await posterFrameReady();
    // mpv is done with the file being closed: the close goes on while Rust files the frame.
    grabbed();
    // Checked only now, with the grab behind us: had the file changed before
    // it, the frame is another source's; a switch may have gone off too.
    const source = posterSource(path);
    if (!ready || player.filePath !== path || !source) return;
    filed = true;
    const id = sourceId(path);
    const kept = await posterFromFrame({ id, source });
    // A link's switch turned off while Rust was filing it, or the history was
    // cleared: the purge has already run, and this poster is a picture of before it.
    if (kept && ((isNetworkSource(source) && !linkPostersOn()) || historyClears() !== clearsAt)) {
      void forgetPoster({ id }).catch(() => {});
      return;
    }
    if (kept) {
      of.kept(pos);
      posterRenewed(id);
    } else {
      of.refused();
    }
  } catch (e) {
    console.warn('frame poster failed:', e);
  } finally {
    capturing = null;
    // `poster_from_frame` deletes the frame itself; on every other way out the
    // full-size picture would stay in the cache root.
    if (!filed) void discardPosterFrame().catch(() => {});
  }
}
