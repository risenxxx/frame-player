import { describe, expect, it } from 'vitest';
import { canReveal } from './reveal';

describe('canReveal', () => {
  it('shows a local file and a torrent, not other links', () => {
    expect(canReveal('/films/a film.mkv')).toBe(true);
    expect(canReveal('C:\\films\\a.mkv')).toBe(true);
    expect(canReveal(`http://127.0.0.1:51234/t/${'a'.repeat(40)}/3`)).toBe(true);
    expect(canReveal('https://example.com/video.mp4')).toBe(false);
    expect(canReveal('http://127.0.0.1:51234/other')).toBe(false);
    expect(canReveal(null)).toBe(false);
  });
});
