/**
 * Converting for a television: the offer must not be made for a picture the host would refuse
 * (`refusal` in convert.rs holds the same limit), the shape follows the device's transport, and
 * the sentence a viewer reads names the codec and the container as formats are named.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { setLocale } from '../i18n.svelte';
import type { Track } from '../player.svelte';
import { cannotOpenText, codecName, conversionText, convertAudioIndex, convertFailureText, convertTarget, pictureLimit } from './conversion';
import type { TvDevice } from './state.svelte';

beforeEach(() => setLocale('en'));

describe('pictureLimit', () => {
  it('takes SD, 720p and 1080p, landscape or portrait', () => {
    expect(pictureLimit(704, 400, 'bt.1886', 'yuv420p')).toBeNull();
    expect(pictureLimit(1920, 1080, 'bt.1886', 'yuv420p')).toBeNull();
    expect(pictureLimit(1080, 1920, 'bt.1886', 'nv12')).toBeNull();
    expect(pictureLimit(1920, 800, 'srgb', 'yuvj420p')).toBeNull();
  });

  it('refuses anything larger than 1080p, by either side', () => {
    expect(pictureLimit(3840, 2160, 'bt.1886', 'yuv420p')).toBe('too_large');
    expect(pictureLimit(2048, 858, 'bt.1886', 'yuv420p')).toBe('too_large');
    expect(pictureLimit(1440, 1440, 'bt.1886', 'yuv420p')).toBe('too_large');
  });

  it('refuses HDR and more than 8 bits, which the 8-bit SDR encode would ruin', () => {
    expect(pictureLimit(1920, 1080, 'pq', 'yuv420p10')).toBe('hdr');
    expect(pictureLimit(1920, 1080, 'hlg', 'yuv420p')).toBe('hdr');
    expect(pictureLimit(1920, 1080, 'bt.1886', 'yuv420p10le')).toBe('hdr');
    expect(pictureLimit(1920, 1080, 'bt.1886', 'p010')).toBe('hdr');
    expect(pictureLimit(1280, 720, 'bt.1886', 'yuv422p12')).toBe('hdr');
  });

  it('does not take the number in nv12 or nv16 for a depth', () => {
    expect(pictureLimit(1280, 720, 'bt.1886', 'nv16')).toBeNull();
  });
});

describe('convertTarget', () => {
  const base = { key: 'k', name: 'n', model: '', ip: '192.0.2.2' };
  const castHalf = { id: 'c', name: 'n', model: '', ip: '192.0.2.2', port: 8009, video: true };
  const dlnaHalf = { mimes: ['video/mp4'] } as unknown as TvDevice['dlna'];

  it('is HLS over Cast, the shape measured to play, wherever a device has a Cast half', () => {
    expect(convertTarget({ ...base, cast: castHalf } as TvDevice)).toBe('hls');
    expect(convertTarget({ ...base, cast: castHalf, dlna: dlnaHalf } as TvDevice)).toBe('hls');
  });

  it('is one MPEG-TS for a renderer with nothing else, and nothing for AirPlay', () => {
    expect(convertTarget({ ...base, dlna: dlnaHalf } as TvDevice)).toBe('ts');
    expect(convertTarget({ ...base, airplay: true } as unknown as TvDevice)).toBeNull();
  });
});

describe('the sentences', () => {
  it('names the codec and the container', () => {
    expect(codecName('mpeg4')).toBe('MPEG-4');
    expect(codecName('rv40')).toBe('RealVideo');
    expect(codecName('something')).toBe('SOMETHING');
    expect(cannotOpenText('mpeg4', 'avi')).toBe('The TV could not open this file (MPEG-4 in AVI)');
    expect(cannotOpenText('msmpeg4v3', '')).toBe('The TV could not open this file (MPEG-4 (Microsoft))');
    expect(cannotOpenText('', 'avi')).toBe('The TV could not open this file');
  });

  it('says the host refusal it was given, and a plain failure for anything else', () => {
    expect(convertFailureText('too_large')).toMatch(/1080p/);
    expect(convertFailureText('hdr')).toMatch(/HDR/);
    expect(convertFailureText('no_encoder')).toMatch(/encoder/);
    expect(convertFailureText('ffmpeg exited with 1')).toBe('The picture could not be converted');
  });

  it('records the encoder, the picture and the speed for the report', () => {
    const info = {
      path: '/f/a.avi',
      encoder: 'h264_videotoolbox',
      target: 'hls' as const,
      start: 61.4,
      duration: 3600,
      width: 704,
      height: 400,
      bitrate: 2500,
      audio: 'aac' as const,
    };
    expect(conversionText(info, 21.04)).toBe(
      'h264_videotoolbox → H.264 704×400 2500 kbit/s, HLS (TS segments) from 61 s, audio aac, 21.0× real time',
    );
    expect(conversionText({ ...info, target: 'ts' }, 0)).not.toMatch(/real time/);
  });
});

describe('convertAudioIndex', () => {
  const track = (id: number, external: boolean) => ({ id, external }) as unknown as Track;

  it('counts a track among the file\'s own, and refuses one from another file', () => {
    const [a, dub, b] = [track(1, false), track(2, true), track(3, false)];
    const tracks = [a, dub, b];
    expect(convertAudioIndex(tracks, a)).toBe(0);
    // The host reads the film's second sound track, not the list's third entry.
    expect(convertAudioIndex(tracks, b)).toBe(1);
    expect(convertAudioIndex(tracks, dub)).toBeNull();
  });
});
