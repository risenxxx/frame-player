/**
 * A poster for a link on the start screen, taken from the picture while it
 * plays.
 *
 * A card's picture is decoded from the file at the watch position
 * (`poster_frame`), which a link does not have: decoding a URL would pull the
 * stream from the server a second time while mpv is buffering it, which is why
 * the storyboard stays off links too. So a link's card used to show the link
 * mark for ever. The torrent case taught the way round it — take the picture
 * while it is on screen and keep it (`torrent/poster.ts`) — and for a link the
 * frame is already decoded and tone-mapped by mpv, so it costs one
 * `screenshot-to-file`, written where Rust expects it, scaled and filed by
 * `poster_from_frame` under the source id the history uses. `loadPosters`
 * reads saved posters before anything else, so the card needs nothing new.
 *
 * **The card should show where the film was left, as a file's card does**, and
 * nothing says in advance which frame that will be. So the picture is kept
 * fresh rather than taken once: a first one early, then one every couple of
 * minutes of playback, and one whenever the picture stands paused at a new
 * place — a pause is the likeliest moment before closing, and a still frame is
 * the cheapest one to take, since nothing is being drawn against it. A frame
 * Rust refuses as degenerate (a fade, a black scene) leaves the last good one
 * in place. The schedule is `PosterClock` (link-poster-plan.ts, tested).
 *
 * Torrents are left to their own capture, which chooses among the buffered
 * parts of the file; a cast session is left alone from the moment it starts
 * (`playback.session`, not `remote`), because mpv is parked on the frame it
 * handed over. Nothing is taken for a place the history would not keep (past
 * the finished fraction, a song), nor while mpv is seeking or waiting for the
 * network, when the picture on screen is not the one at the position.
 *
 * **The screenshot runs with mpv's `async` prefix, off its core thread.**
 * Measured with mpv 0.41 on a 4K60 HEVC stream over loopback HTTP, one
 * `screenshot-to-file … video` every 5 s for a minute: a plain call held the
 * core for 60–270 ms and cost about one dropped frame per shot (11 and 12 in
 * two runs of 11 shots, 0 without shots); with `async` mpv encodes on a worker
 * thread and dropped none. The command then answers before the file is
 * written, so Rust waits for a whole JPEG (`poster_from_frame`).
 */

import { invoke } from '@tauri-apps/api/core';
import { command, getProperty } from 'tauri-plugin-libmpv-api';

import { isPrivatePath, linkPostersOn, positionKept } from './history.svelte';
import { PosterClock } from './link-poster-plan';
import { playback } from './playback.svelte';
import { isNetworkSource, player } from './player.svelte';
import { parseTorrentUrl, sourceId } from './source';

/// The file being watched and its schedule; a new file gets a new clock.
let current: string | null = null;
let clock = new PosterClock();
let busy = false;

/// Called once a second, beside the position bookkeeping.
export function tickLinkPoster() {
  const path = player.filePath;
  if (path !== current) {
    current = path;
    clock = new PosterClock();
  }
  if (!path || !linkPostersOn() || !isNetworkSource(path) || parseTorrentUrl(path)) return;
  if (player.duration <= 0 || player.videoW <= 0 || playback.session) return;
  // History off, or the source excluded: nothing of it is kept, a picture least of all.
  if (isPrivatePath(path)) return;
  if (busy) return;
  busy = true;
  void step(path, clock).finally(() => (busy = false));
}

async function step(path: string, of: PosterClock) {
  const pos = player.timePos;
  // `seeking` is read rather than mirrored: only a link that is playing asks,
  // once a second. A failed read counts as settled, as before it existed.
  const seeking = await getProperty('seeking', 'flag').catch(() => false);
  if (player.filePath !== path) return;
  if (!of.tick(player.paused, pos, !seeking && !player.stalled)) return;
  // The history drops the entry past the finished fraction (and a song), so
  // a frame taken there would be a poster for nothing.
  if (!positionKept(path, pos, player.duration)) return;
  await capture(path, pos, of);
}

async function capture(path: string, pos: number, of: PosterClock) {
  let filed = false;
  try {
    const target = await invoke<string>('poster_frame_path');
    // The clean frame: no subtitles, no OSD; `async` so the encode is not on
    // mpv's core thread (see the head of this file).
    await command('async', ['screenshot-to-file', target, 'video']);
    // The file may have changed, or the switch gone off, while mpv wrote it;
    // the frame would then be another source's, or unwanted.
    if (player.filePath !== path || !linkPostersOn()) return;
    filed = true;
    const kept = await invoke<boolean>('poster_from_frame', { id: sourceId(path), source: path });
    // Turned off while Rust was filing it: the purge has already run.
    if (kept && !linkPostersOn()) void invoke('forget_poster', { id: sourceId(path) });
    if (player.filePath !== path) return;
    if (kept) of.kept(pos);
    else of.refused();
  } catch (e) {
    console.warn('link poster failed:', e);
  } finally {
    // `poster_from_frame` deletes the frame itself; on every other way out the
    // full-size picture would stay in the cache root.
    if (!filed) void invoke('discard_poster_frame').catch(() => {});
  }
}
