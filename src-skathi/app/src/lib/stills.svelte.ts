/**
 * Small pictures for the rows of a list over the film: a chapter's frame, a
 * queue entry's.
 *
 * Local files alone (a stream has nothing to decode it from but the stream),
 * one decode at a time, and only for a row that is on screen: a keyframe decode
 * competes with playback (docs/rules/thumbnails.md). A menu that closes takes
 * what it still wanted with it; what was decoded stays for the next opening.
 * Nothing is written to disk.
 */

import { SvelteMap } from 'svelte/reactivity';
import { posterFrame } from '$host/thumbs';

import { isLocalFile } from './source';

/// A picture is about ten kilobytes; this is a season and a film's chapters.
const KEEP = 80;

export interface Wanted {
  path: string;
  pos: number;
}

/// Blob URLs by `stillKey`; an empty one is a frame there is none of.
const urls = new SvelteMap<string, string>();
let queue: Wanted[] = [];
let busy = false;

function stillKey(w: Wanted): string {
  return `${w.pos.toFixed(1)}|${w.path}`;
}

/** Whether a list of this file's can have pictures at all. */
export function canHaveStill(path: string | null): path is string {
  return path !== null && isLocalFile(path);
}

export function stillOf(w: Wanted): string {
  return urls.get(stillKey(w)) ?? '';
}

/** These, in this order, instead of whatever was still wanted. */
export function wantStills(list: readonly Wanted[]) {
  queue = list.filter((w) => !urls.has(stillKey(w)));
  if (!busy) void work();
}

async function work() {
  busy = true;
  for (let w = queue.shift(); w; w = queue.shift()) {
    const key = stillKey(w);
    let url = '';
    try {
      const buf = await posterFrame(w);
      // Eight bytes of the frame's time, then the picture.
      if (buf.byteLength > 8) url = URL.createObjectURL(new Blob([new Uint8Array(buf, 8)], { type: 'image/jpeg' }));
    } catch {
      // The row keeps its plain ground.
    }
    urls.set(key, url);
    prune();
  }
  busy = false;
}

function prune() {
  for (const [key, url] of urls) {
    if (urls.size <= KEEP) return;
    if (url) URL.revokeObjectURL(url);
    urls.delete(key);
  }
}
