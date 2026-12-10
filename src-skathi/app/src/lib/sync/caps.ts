/**
 * What a player can open, as its `hello` tells the room (`Member.caps`).
 *
 * A leaf, for the reason `protocol.ts` is one: the panel reads it to warn a
 * publisher, and the wire's setup sends it.
 *
 * The words are the clients' vocabulary, not the relay's — it stores them
 * unread, the `reason` rule — so a new one is a frontend change. A member whose
 * list lacks a word cannot open that kind of source; a member with no list at
 * all ran a player that did not say, and is never warned about.
 *
 * - `torrent`: a magnet, fetched by the player itself.
 * - `url`: a web page's video, resolved through yt-dlp.
 * - `file`: a local file, by opening one's own copy. Said for version 1's
 *   sake, which lists it; nothing here is warned about on it.
 *
 * Version 1 lists `ready-progress` and `host-transfer` too; they are not read.
 * `resume` is the one word the relay does read — it holds a dropped member's
 * seat only for a player that lists it — and the wire adds it to this list.
 */
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from '../media-extensions';
import type { ContentRef } from './protocol';

export type ClientCap = 'torrent' | 'url' | 'file';

/**
 * What this build can open right now. A web page's video needs yt-dlp, which
 * is not part of the player (the viewer installs it from the link box) — so it
 * is on the list only when one was found.
 */
export function clientCaps(ytdlp: boolean): ClientCap[] {
  return ytdlp ? ['torrent', 'url', 'file'] : ['torrent', 'file'];
}

/// A link straight to a media file or a stream's playlist: mpv opens it with
/// no yt-dlp, so every player can. The media files are the player's own lists
/// (`media-extensions.ts`) — a shorter list here refused `.mpeg`, `.wmv` and
/// the rest of what the player opens for want of a yt-dlp they do not need.
const DIRECT = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, 'm3u8', 'mpd']);

/** The word a member needs to open this, or null when everybody can. */
export function capFor(ref: ContentRef | null): ClientCap | null {
  if (!ref) return null;
  if (ref.kind === 'torrent') return 'torrent';
  if (ref.kind === 'url') return isDirect(ref.url) ? null : 'url';
  return null;
}

/// Streaming protocols mpv speaks itself, with no page in between to read.
const NATIVE = /^(rtsps?|rtmp[es]?|rtmpt[es]?|srt|udp|rtp|mmsh?|mmst):$/i;

function isDirect(url: string): boolean {
  try {
    const u = new URL(url);
    if (NATIVE.test(u.protocol)) return true;
    const dot = u.pathname.lastIndexOf('.');
    return dot >= 0 && DIRECT.has(u.pathname.slice(dot + 1).toLowerCase());
  } catch {
    return false;
  }
}
