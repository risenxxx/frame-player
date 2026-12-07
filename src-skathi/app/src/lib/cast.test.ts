/**
 * AirPlay's ladder is the Cast one with AVFoundation's edits, and every edit is
 * a way for the wrong answer to be silent: WebM offered as playable is a black
 * screen, an HEVC MP4 sent as it is plays only if its tag happens to be `hvc1`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

let props: Record<string, string> = {};

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async () => undefined),
}));

import {
  airplayAudioSource,
  airplayVerdict,
  castVerdict,
  deviceIsVideoCapable,
  deviceKind,
  type TvDevice,
} from './cast.svelte';
import { setLocale } from './i18n.svelte';
import type { Track } from './player.svelte';

function file(video: string, audio: string) {
  props = { 'video-format': video, 'audio-codec-name': audio };
}

beforeEach(() => {
  props = {};
  setLocale('en');
});

describe('airplayVerdict', () => {
  it('plays an H.264/AAC MP4 as it is', async () => {
    file('h264', 'aac');
    expect(await airplayVerdict('/f/a.mp4')).toEqual({ kind: 'direct', transcodeAudio: false });
    expect(await airplayVerdict('/f/a.MOV')).toEqual({ kind: 'direct', transcodeAudio: false });
  });

  it('always prepares HEVC, even in an MP4, for the hvc1 tag', async () => {
    file('hevc', 'eac3');
    expect(await airplayVerdict('/f/a.mp4')).toEqual({ kind: 'prepare', transcodeAudio: false });
  });

  it('refuses VP9 where the Cast ladder takes it', async () => {
    file('vp9', 'opus');
    expect((await airplayVerdict('/f/a.webm')).kind).toBe('refuse');
    expect((await castVerdict('/f/a.webm')).kind).toBe('direct');
  });

  it('transcodes audio AVFoundation lacks, keeps FLAC', async () => {
    file('h264', 'dts');
    expect(await airplayVerdict('/f/a.mkv')).toEqual({ kind: 'prepare', transcodeAudio: true });
    file('h264', 'opus');
    expect(await airplayVerdict('/f/a.mp4')).toEqual({ kind: 'prepare', transcodeAudio: true });
    file('h264', 'flac');
    expect(await airplayVerdict('/f/a.mp4')).toEqual({ kind: 'direct', transcodeAudio: false });
  });

  it('repacks MKV and refuses what nothing can repack', async () => {
    file('h264', 'aac');
    expect(await airplayVerdict('/f/a.mkv')).toEqual({ kind: 'prepare', transcodeAudio: false });
    expect((await airplayVerdict('/f/a.rmvb')).kind).toBe('refuse');
  });

  it('takes the extension from the basename, not a dotted folder', async () => {
    file('h264', 'aac');
    expect((await airplayVerdict('/f/Season.1/episode')).kind).toBe('refuse');
  });
});

describe('deviceKind', () => {
  const base = { key: 'k', name: 'n', model: '', ip: '10.0.0.2' };
  const castHalf = (model: string, video: boolean | null) => ({
    id: 'c', name: 'n', model, ip: '10.0.0.2', port: 8009, video,
  });
  const dlnaHalf = (mimes: string[]) => ({
    id: 'd', name: 'n', model: '', ip: '10.0.0.2', location: '', control_url: '', rendering_url: null, mimes,
  });
  const tv = (d: Partial<TvDevice>): TvDevice => ({ ...base, ...d });

  it('calls a Cast receiver without video out a speaker', () => {
    const nest = tv({ cast: castHalf('Google Nest Mini', false) });
    expect(deviceIsVideoCapable(nest)).toBe(false);
    expect(deviceKind(nest)).toBe('speaker');
  });

  it('keeps a sweep-found receiver, which said nothing, a screen', () => {
    expect(deviceKind(tv({ cast: castHalf('', null) }))).toBe('tv');
  });

  it('knows a Chromecast or Google TV by its own name', () => {
    expect(deviceKind(tv({ cast: castHalf('Chromecast', true) }))).toBe('box');
    expect(deviceKind(tv({ cast: castHalf('Google TV Streamer', true) }))).toBe('box');
    expect(deviceKind(tv({ cast: castHalf('BRAVIA 4K VH2', true) }))).toBe('tv');
  });

  it('reads a renderer by what it accepts', () => {
    expect(deviceKind(tv({ dlna: dlnaHalf(['audio/mpeg', 'audio/flac']) }))).toBe('speaker');
    expect(deviceKind(tv({ dlna: dlnaHalf(['video/mp4']) }))).toBe('tv');
  });

  it('lets a renderer with video outvote a Cast half without it', () => {
    const both = tv({ cast: castHalf('', false), dlna: dlnaHalf(['video/mp4']) });
    expect(deviceKind(both)).toBe('tv');
  });
});

describe('airplayAudioSource', () => {
  const tr = (id: number, codec: string, extra: Partial<Track> = {}): Track => ({
    id,
    selected: false,
    secondary: false,
    label: `t${id}`,
    lang: null,
    title: null,
    codec,
    forced: false,
    external: false,
    path: null,
    channels: 2,
    ...extra,
  });

  it('addresses an embedded track among the embedded ones only', () => {
    const dub = tr(1, 'aac', { external: true, path: '/r/dub.mka', lang: 'rus' });
    const list = [dub, tr(2, 'eac3', { channels: 6 }), tr(3, 'dts', { channels: 8 })];
    // The external dub sits first in mpv's list but is no stream of the film.
    expect(airplayAudioSource(list[2], list)).toMatchObject({ file: null, index: 1, transcode: true, channels: 8 });
    expect(airplayAudioSource(list[1], list)).toMatchObject({ file: null, index: 0, transcode: false });
  });

  it('takes a dub from its own file, with its language', () => {
    const dub = tr(1, 'aac', { external: true, path: '/r/dub.mka', lang: 'rus' });
    expect(airplayAudioSource(dub, [dub])).toMatchObject({ file: '/r/dub.mka', index: 0, lang: 'rus', transcode: false });
  });

  it('refuses an external track with no file behind it', () => {
    const lost = tr(1, 'aac', { external: true, path: null });
    expect(airplayAudioSource(lost, [lost])).toBeNull();
  });
});

describe('castVerdict, when the picture is the problem', () => {
  function picture(video: string, w: number, h: number, gamma = 'bt.1886', pixelformat = 'yuv420p') {
    props = {
      'video-format': video,
      'audio-codec-name': 'ac3',
      'video-params/w': String(w),
      'video-params/h': String(h),
      'video-params/gamma': gamma,
      'video-params/pixelformat': pixelformat,
    };
  }

  it('refuses MPEG-4 in AVI and says it can be converted', async () => {
    picture('mpeg4', 704, 400);
    const verdict = await castVerdict('/f/a.avi');
    expect(verdict.kind).toBe('refuse');
    expect(verdict.kind === 'refuse' && verdict.convert).toBe(true);
    expect(verdict.kind === 'refuse' && verdict.reason).toMatch(/MPEG-4/);
  });

  it('offers nothing for a picture the conversion does not take', async () => {
    picture('mpeg4', 3840, 2160);
    const large = await castVerdict('/f/a.avi');
    expect(large.kind === 'refuse' && large.convert).toBeFalsy();
    expect(large.kind === 'refuse' && large.reason).toMatch(/1080p/);
    picture('vc1', 1920, 1080, 'pq', 'yuv420p10');
    const hdr = await castVerdict('/f/a.mkv');
    expect(hdr.kind === 'refuse' && hdr.convert).toBe(false);
  });

  it('does not offer it for a file Cast plays as it is', async () => {
    picture('h264', 1920, 1080);
    expect((await castVerdict('/f/a.mp4')).kind).not.toBe('refuse');
  });
});
