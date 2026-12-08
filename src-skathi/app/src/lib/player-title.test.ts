/**
 * What the player calls the open file (`player.displayTitle`, which the title bar, the window's title
 * and the casting screen show). mpv answers `media-title` with the file name when the container has no
 * title of its own, and taken for a title it put `Show.Name.S01E02.1080p.mkv` on screen as it is on disk.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { player } from './player.svelte';

afterEach(() => {
  player.filename = null;
  player.mediaTitle = null;
});

describe('displayTitle', () => {
  it('tidies the file name that mpv gives in place of a title', () => {
    player.filename = 'The.Example.Show.S01E02.1080p.WEB-DL.mkv';
    player.mediaTitle = 'The.Example.Show.S01E02.1080p.WEB-DL.mkv';
    expect(player.ownTitle).toBeNull();
    expect(player.displayTitle).toBe('The Example Show S01E02 1080p WEB-DL');
  });

  it("keeps the container's own title", () => {
    player.filename = 'The.Example.Show.S01E02.1080p.WEB-DL.mkv';
    player.mediaTitle = 'The Example Show — Episode Two';
    expect(player.ownTitle).toBe('The Example Show — Episode Two');
    expect(player.displayTitle).toBe('The Example Show — Episode Two');
  });

  it('tidies the file name before any title has arrived', () => {
    player.filename = 'holiday.2024.mp4';
    expect(player.displayTitle).toBe('holiday 2024');
  });
});
