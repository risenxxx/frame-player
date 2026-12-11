/**
 * The catalog's "Tracks": what a release's main file carries, as the host read it from the file's
 * head (`torrent/tracks.rs`), and the facts a row shows for each stream. Pure — no state, no host —
 * so the words are tested here and `probe.svelte.ts` only fetches.
 */

import { LANG_ALIASES, languageName } from '../languages';
import type { Part } from '../parts';

/** One audio or subtitle stream, as `Track` in torrent/tracks.rs serialises it. */
export interface ProbedTrack {
  codec: string;
  /** Audio only; 0 where the file does not say. */
  channels: number;
  /** The stream's `language` tag as written (`rus`, `eng`, `und`…). */
  language: string | null;
  /** The stream's `title` tag: where a release names its voice-over. */
  title: string | null;
  default: boolean;
  forced: boolean;
  sdh: boolean;
  commentary: boolean;
}

export interface ProbedPicture {
  codec: string;
  width: number;
  height: number;
  hdr: boolean;
}

/** `Tracks` in torrent/tracks.rs. */
export interface TrackProbe {
  video: ProbedPicture | null;
  audio: ProbedTrack[];
  subtitles: ProbedTrack[];
}

/**
 * The file a release *is*: its largest video. A film's sample, a trailer or an extra is always the
 * smaller file, and a season's episodes are alike, so any of them speaks for the release's dub —
 * the largest is simply the one least likely to be something else.
 */
export function mainVideo<T extends { size: number }>(videos: readonly T[]): T | null {
  let best: T | null = null;
  for (const v of videos) if (!best || v.size > best.size) best = v;
  return best;
}

/** FFmpeg's codec names as people read them on a tracker page. */
const CODECS: Record<string, string> = {
  aac: 'AAC',
  ac3: 'AC3',
  eac3: 'E-AC3',
  dts: 'DTS',
  truehd: 'TrueHD',
  mlp: 'MLP',
  flac: 'FLAC',
  opus: 'Opus',
  vorbis: 'Vorbis',
  mp3: 'MP3',
  mp2: 'MP2',
  alac: 'ALAC',
  subrip: 'SRT',
  srt: 'SRT',
  ass: 'ASS',
  ssa: 'SSA',
  webvtt: 'WebVTT',
  mov_text: 'TX3G',
  hdmv_pgs_subtitle: 'PGS',
  dvd_subtitle: 'VobSub',
  dvb_subtitle: 'DVB',
  hevc: 'HEVC',
  h264: 'H.264',
  av1: 'AV1',
  vp9: 'VP9',
  mpeg2video: 'MPEG-2',
  mpeg4: 'MPEG-4',
  vc1: 'VC-1',
};

export function codecLabel(codec: string): string {
  const c = codec.trim().toLowerCase();
  if (!c || c === 'none') return '';
  if (c.startsWith('pcm_')) return 'PCM';
  return CODECS[c] ?? c.toUpperCase();
}

/** The channel count as a layout: 2 is "2.0" and 6 is "5.1", the way releases write it. */
export function channelsLabel(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  const layouts: Record<number, string> = { 1: '1.0', 2: '2.0', 3: '2.1', 6: '5.1', 7: '6.1', 8: '7.1' };
  return layouts[n] ?? `${n}ch`;
}

/**
 * A stream's language by its own name, from the tag a container writes (three letters in Matroska
 * and MP4, two in some). "Undetermined" and its kin are no language at all.
 */
export function languageOf(code: string | null): string | null {
  const c = code?.trim().toLowerCase() ?? '';
  if (!c || c === 'und' || c === 'mis' || c === 'mul' || c === 'zxx') return null;
  return languageName(LANG_ALIASES[c] ?? c);
}

/**
 * The facts of one stream, in the order a viewer scans for them: whose language, whose voice (the
 * title, which is where "MVO LostFilm" or "Дубляж" is written), then the codec and channels. A title
 * that only repeats the language is said once.
 */
export function trackParts(track: ProbedTrack): Part[] {
  const lang = languageOf(track.language);
  const title = track.title?.trim() || null;
  const repeats = !!title && !!lang && title.toLowerCase() === lang.toLowerCase();
  const tech = [codecLabel(track.codec), channelsLabel(track.channels)].filter(Boolean).join(' ');
  return [lang, repeats ? null : title, tech || null];
}

/** The picture in a few characters: "HEVC 2160p HDR". By width, so a scope crop of 1920×800 is 1080p. */
export function pictureParts(p: ProbedPicture): Part[] {
  const res =
    p.width >= 3200 ? '2160p' : p.width >= 1800 ? '1080p' : p.width >= 1200 ? '720p' : p.height > 0 ? `${p.height}p` : '';
  return [[codecLabel(p.codec), res].filter(Boolean).join(' ') || null, p.hdr ? 'HDR' : null];
}
