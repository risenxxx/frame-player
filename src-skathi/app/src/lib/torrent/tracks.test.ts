import { describe, expect, it } from 'vitest';

import { channelsLabel, codecLabel, languageOf, mainVideo, pictureParts, trackParts, type ProbedTrack } from './tracks';

const track = (over: Partial<ProbedTrack>): ProbedTrack => ({
  codec: 'ac3',
  channels: 6,
  language: 'rus',
  title: null,
  default: false,
  forced: false,
  sdh: false,
  commentary: false,
  ...over,
});

describe('the main video of a release', () => {
  it('is the largest, so a sample or a trailer beside the film is passed over', () => {
    const files = [
      { path: 'Sample/sample.mkv', size: 40e6 },
      { path: 'Film.mkv', size: 9e9 },
      { path: 'Trailer.mp4', size: 90e6 },
    ];
    expect(mainVideo(files)?.path).toBe('Film.mkv');
  });

  it('is nothing for a release without videos', () => {
    expect(mainVideo([])).toBeNull();
  });
});

describe("a stream's facts", () => {
  it("read language, the voice-over's name, then codec and channels", () => {
    expect(trackParts(track({ title: 'MVO LostFilm' }))).toEqual(['Русский', 'MVO LostFilm', 'AC3 5.1']);
  });

  it('say the language once when the title only repeats it', () => {
    expect(trackParts(track({ language: 'eng', title: 'English', codec: 'eac3', channels: 8 }))).toEqual(['English', null, 'E-AC3 7.1']);
  });

  it('leave out an undetermined language, and a subtitle has no channels', () => {
    expect(trackParts(track({ language: 'und', title: 'Full', codec: 'subrip', channels: 0 }))).toEqual([null, 'Full', 'SRT']);
  });

  it('take a two-letter tag as well as a three-letter one', () => {
    expect(languageOf('uk')).toBe(languageOf('ukr'));
    expect(languageOf(null)).toBeNull();
  });
});

describe('codec and channel words', () => {
  it('are the ones trackers use, and an unknown codec is shown as it is', () => {
    expect(codecLabel('hdmv_pgs_subtitle')).toBe('PGS');
    expect(codecLabel('pcm_s24le')).toBe('PCM');
    expect(codecLabel('dts')).toBe('DTS');
    expect(codecLabel('atmos_x')).toBe('ATMOS_X');
    expect(codecLabel('')).toBe('');
  });

  it('give a layout for the usual counts and a count otherwise', () => {
    expect(channelsLabel(2)).toBe('2.0');
    expect(channelsLabel(6)).toBe('5.1');
    expect(channelsLabel(4)).toBe('4ch');
    expect(channelsLabel(0)).toBe('');
  });
});

describe('the picture', () => {
  it('is named by its width, so a scope crop is still 1080p, and HDR is said', () => {
    expect(pictureParts({ codec: 'hevc', width: 3840, height: 1608, hdr: true })).toEqual(['HEVC 2160p', 'HDR']);
    expect(pictureParts({ codec: 'h264', width: 1920, height: 800, hdr: false })).toEqual(['H.264 1080p', null]);
    expect(pictureParts({ codec: 'mpeg4', width: 720, height: 400, hdr: false })).toEqual(['MPEG-4 400p', null]);
  });
});
