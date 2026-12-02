/** The end screen's row in every window, its countdown, and its cards' names. */

import { describe, expect, it } from 'vitest';

import { END_MARGIN_X, END_MARGIN_Y, endSize, entryName, rowHeight, rowWidth, secondsLeft } from './end-layout';
import { episodeMarker, parseEpisode } from './format';

describe('endSize', () => {
  it('is the wide row only in a window with room for it', () => {
    expect(endSize(1280, 800, 48, 122).card).toBe(288);
    expect(endSize(1099, 700, 48, 122).card).toBe(224);
    expect(endSize(960, 600, 48, 122).card).toBe(224);
  });
  it('gives up the frames size by size, then the names, then the frames', () => {
    expect(endSize(960, 401, 48, 122)).toMatchObject({ card: 176, nameLines: 1 });
    expect(endSize(480, 320, 48, 122)).toMatchObject({ card: 112, nameLines: 0, actions: true });
    expect(endSize(420, 236, 48, 81)).toMatchObject({ card: 0, actions: true });
    expect(endSize(240, 135, 0, 81)).toMatchObject({ card: 0, actions: false });
  });
  it('never reaches a bar or an edge, down to the least window', () => {
    for (let w = 480; w <= 1920; w += 40) {
      for (let h = 320; h <= 1080; h += 20) {
        for (const bottom of [72, 94, 99, 122]) {
          const s = endSize(w, h, 48, bottom);
          expect(rowHeight(s)).toBeLessThanOrEqual(h - 48 - bottom - 2 * END_MARGIN_Y);
          expect(rowWidth(s)).toBeLessThanOrEqual(w - 2 * END_MARGIN_X);
        }
      }
    }
  });
});

describe('secondsLeft', () => {
  it('starts at the whole of it and never says 0', () => {
    expect([0, 1, 1000, 4999, 5200].map((now) => secondsLeft(5000, now))).toEqual([5, 5, 4, 1, 1]);
  });
});

describe('entryName', () => {
  const cut = (title: string, path = `/v/${title}.mkv`, link = false) => entryName({ title, path }, link);

  it('cuts an episode out of its own name', () => {
    expect(cut('Ночная смена S01E05 Снег')).toBe('S01E05 Снег');
    expect(cut('Show - s1e5 - Snow')).toBe('S01E05 Snow');
    expect(cut('Show S01E05')).toBe('S01E05 Show');
    expect(cut('Show (S01E05)')).toBe('S01E05 Show');
  });
  it('takes the number from the file when the title has none', () => {
    expect(cut('Snow', '/v/Show.S01E05.1080p.mkv')).toBe('S01E05 Snow');
  });
  it('reads nothing out of a link, and nothing out of a film', () => {
    expect(cut('Part two', 'https://example.com/Show.S01E05.mkv', true)).toBe('Part two');
    expect(cut('Отпуск, день 2')).toBe('Отпуск, день 2');
    expect(cut('Clip 1920x1080 test')).toBe('Clip 1920x1080 test');
  });
});

describe('episodeMarker', () => {
  it('is where parseEpisode looks', () => {
    expect(episodeMarker('Show S01E05 Snow')).toMatchObject({ season: 1, episode: 5, end: 11 });
    expect(parseEpisode('/v/Show.S01E05.Snow.mkv')).toEqual({ title: 'Show', season: 1, episode: 5 });
    expect(episodeMarker('Show S01E00')).toBeNull();
  });
});
