import { describe, expect, it } from 'vitest';

import { nowPlayingVeiled } from './now-playing-veil';

const privateRoot = '/Users/anna/Private';
const isPrivate = (p: string) => p.startsWith(privateRoot + '/');

describe('nowPlayingVeiled', () => {
  it('names a private file playing here', () => {
    expect(nowPlayingVeiled(false, [`${privateRoot}/clip.mp4`, null], isPrivate)).toBe(false);
  });

  it('veils a private file while it is cast', () => {
    expect(nowPlayingVeiled(true, [`${privateRoot}/clip.mp4`, `${privateRoot}/clip.mp4`], isPrivate)).toBe(true);
  });

  it('veils a cast torrent whose file on disk is private though mpv holds a loopback URL', () => {
    expect(nowPlayingVeiled(true, ['http://127.0.0.1:3030/torrents/0/stream/1', `${privateRoot}/film.mkv`], isPrivate)).toBe(true);
  });

  it('names a public file while it is cast', () => {
    expect(nowPlayingVeiled(true, ['/Users/anna/Movies/film.mkv', '/Users/anna/Movies/film.mkv'], isPrivate)).toBe(false);
  });

  it('names nothing private when there is no path', () => {
    expect(nowPlayingVeiled(true, [null, undefined, ''], isPrivate)).toBe(false);
  });
});
