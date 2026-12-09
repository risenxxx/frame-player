/**
 * Converting the picture for a television that cannot decode it — the decisions, pure: whether a
 * picture can be converted, which shape it goes in for a device, how a codec and a container are
 * named in a sentence, and what a refusal from the host means. The session that runs it is in
 * `session.ts` (`castConverted`); the encode is the host's (`src-skathi/src/cast/convert.rs`).
 */

import type { ConvertInfo } from '$host/cast';

import { t } from '../i18n.svelte';
import type { Track } from '../player.svelte';
import { sizeLabel, type ConvertSignature, type SizeClass } from './convert-memory';
import type { TvDevice } from './state.svelte';

/// The sound track a conversion is asked for, by its place among the file's own tracks — the host
/// reads the film's file and nothing else. `null`: a track from another file (a dub beside the
/// film), which a conversion cannot carry.
export function convertAudioIndex(audioTracks: readonly Track[], track: Track): number | null {
  if (track.external) return null;
  return Math.max(0, audioTracks.filter((tr) => !tr.external).indexOf(track));
}

/// Why a picture is not converted: larger than 1080p, or HDR / more than 8 bits (the encode is
/// 8-bit SDR and nothing here maps HDR down). `null`: it can be.
export type PictureLimit = 'too_large' | 'hdr' | null;

/**
 * The same limit the host holds (`refusal` in convert.rs), asked of what mpv reports so the offer
 * is not made for a picture the host would refuse. Portrait is the same picture turned.
 */
export function pictureLimit(width: number, height: number, gamma: string, pixelFormat: string): PictureLimit {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long > 1920 || short > 1080) return 'too_large';
  if (gamma === 'pq' || gamma === 'hlg') return 'hdr';
  // `yuv420p10`, `p010`, `yuv422p12le`… — a depth above 8 at the end of the name. `nv12` and
  // `nv16` end in a number that is not a depth.
  const deep = !/^nv/.test(pixelFormat) && /(?:9|10|12|14|16)(?:le|be)?$/.test(pixelFormat);
  if (deep || /^p01[026]/.test(pixelFormat)) return 'hdr';
  return null;
}

/// The shape a conversion takes for a device: HLS for a Cast receiver (the cell measured to play,
/// and seekable), one MPEG-TS for a renderer with no Cast half. `null`: neither.
export function convertTarget(device: TvDevice): 'hls' | 'ts' | null {
  if (device.cast) return 'hls';
  if (device.dlna) return 'ts';
  return null;
}

/// What a codec is called in a sentence a viewer reads. The names are the formats' own, the same in
/// every language; an unknown one is said as mpv spells it.
const CODEC_NAMES: Record<string, string> = {
  mpeg4: 'MPEG-4',
  msmpeg4v1: 'MPEG-4 (Microsoft)',
  msmpeg4v2: 'MPEG-4 (Microsoft)',
  msmpeg4v3: 'MPEG-4 (Microsoft)',
  mpeg1video: 'MPEG-1',
  mpeg2video: 'MPEG-2',
  h263: 'H.263',
  h264: 'H.264',
  hevc: 'HEVC',
  vp8: 'VP8',
  vp9: 'VP9',
  av1: 'AV1',
  vc1: 'VC-1',
  wmv1: 'WMV',
  wmv2: 'WMV',
  wmv3: 'WMV',
  flv1: 'Sorenson Spark',
  rv30: 'RealVideo',
  rv40: 'RealVideo',
  theora: 'Theora',
  prores: 'ProRes',
  dvvideo: 'DV',
  mjpeg: 'Motion JPEG',
};

export function codecName(format: string): string {
  return CODEC_NAMES[format] ?? format.toUpperCase();
}

/**
 * The sentence for a television that took the file and could not play it, naming what it was
 * given: "The TV could not open this file (MPEG-4 in AVI)". Without a codec to name, the plain one.
 */
export function cannotOpenText(videoFormat: string, container: string): string {
  if (!videoFormat) return t('cast.err_load');
  const codec = codecName(videoFormat);
  return container
    ? t('cast.cannot_open', { codec, container: container.toUpperCase() })
    : t('cast.cannot_open_codec', { codec });
}

/// A refusal from the host (`castConvertStart`) as the viewer is told it.
export function convertFailureText(error: string): string {
  switch (error) {
    case 'too_large':
      return t('cast.convert_too_large');
    case 'hdr':
      return t('cast.convert_hdr');
    case 'no_encoder':
      return t('cast.convert_no_encoder');
    case 'no_space':
      return t('cast.convert_no_space');
    case 'no_duration':
      return t('cast.convert_no_duration');
    default:
      return t('cast.convert_failed');
  }
}

/// The conversion as the issue report says it: the encoder, the shape, the picture and the sound,
/// and the encoder's speed when one was seen.
export function conversionText(info: ConvertInfo, speed: number): string {
  const shape = info.target === 'hls' ? 'HLS (TS segments)' : 'progressive MPEG-TS';
  const pace = speed > 0 ? `, ${speed.toFixed(1)}× real time` : '';
  return `${info.encoder} → H.264 ${info.width}×${info.height} ${info.bitrate} kbit/s, ${shape} from ${Math.round(info.start)} s, audio ${info.audio}${pace}`;
}

/// A kind of file as a remembered "convert without asking" holds it — "MPEG-4 up to 720p", "VC-1 in
/// WMV up to 1080p" — for the dialog's line and the settings' list; `null` for a picture of no known
/// size, which no such answer covers.
export function convertKind(sig: Pick<ConvertSignature, 'codec' | 'container'> & { size: SizeClass | null }): string | null {
  if (sig.size === null) return null;
  const codec = codecName(sig.codec);
  const size = sizeLabel(sig.size);
  return sig.container
    ? t('cast.convert_kind_in', { codec, container: sig.container.toUpperCase(), size })
    : t('cast.convert_kind', { codec, size });
}
