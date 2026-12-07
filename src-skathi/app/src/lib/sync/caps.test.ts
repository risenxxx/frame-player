import { describe, expect, it } from 'vitest';

import { capFor } from './caps';

const url = (u: string) => ({ kind: 'url' as const, url: u, title: '', duration: 0 });

describe('capFor', () => {
  it('asks for yt-dlp only for a web page', () => {
    expect(capFor(url('https://video.example/watch?v=1'))).toBe('url');
    expect(capFor(url('https://cdn.example/film.mkv'))).toBeNull();
    expect(capFor(url('https://cdn.example/live/index.m3u8'))).toBeNull();
  });

  it('opens every media file the player opens without yt-dlp', () => {
    for (const ext of ['mpeg', 'mpg', 'wmv', 'flv', 'MPEG', 'wma'])
      expect(capFor(url(`https://media.example/film.${ext}`))).toBeNull();
    expect(capFor(url('https://media.example/watch.html'))).toBe('url');
  });

  it('opens a protocol mpv speaks itself without yt-dlp', () => {
    // No extension, and no page either: refusing these "for want of yt-dlp"
    // was wrong at once.
    expect(capFor(url('rtsp://camera.example/stream'))).toBeNull();
    expect(capFor(url('srt://relay.example:9000'))).toBeNull();
    expect(capFor(url('rtmp://live.example/app/key'))).toBeNull();
  });
});
