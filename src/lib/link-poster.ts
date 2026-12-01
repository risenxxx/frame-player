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
 * parts of the file; casting is left alone, because mpv is parked on the frame
 * it handed over.
 */

import { invoke } from '@tauri-apps/api/core';
import { command } from 'tauri-plugin-libmpv-api';

import { isPrivatePath, linkPostersOn } from './history.svelte';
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
  if (player.duration <= 0 || player.videoW <= 0 || playback.remote) return;
  // History off, or the source excluded: nothing of it is kept, a picture least of all.
  if (isPrivatePath(path)) return;
  const pos = player.timePos;
  if (!clock.tick(player.paused, pos) || busy) return;
  busy = true;
  void capture(path, pos, clock).finally(() => (busy = false));
}

async function capture(path: string, pos: number, of: PosterClock) {
  try {
    const target = await invoke<string>('poster_frame_path');
    // The clean frame: no subtitles, no OSD.
    await command('screenshot-to-file', [target, 'video']);
    // The file may have changed while mpv wrote it; the frame would then be
    // another source's.
    if (player.filePath !== path) return;
    const kept = await invoke<boolean>('poster_from_frame', { id: sourceId(path), source: path });
    if (player.filePath !== path) return;
    if (kept) of.kept(pos);
    else of.refused();
  } catch (e) {
    console.warn('link poster failed:', e);
  }
}
