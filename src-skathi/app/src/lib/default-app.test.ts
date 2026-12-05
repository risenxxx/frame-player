import { describe, expect, it } from 'vitest';

import { isDefault } from './default-app.svelte';

const state = (video: [number, number], audio: [number, number], available = true) => ({
  available,
  video: { ours: video[0], types: video[1] },
  audio: { ours: audio[0], types: audio[1] },
  allVideo: video[0] === video[1] && video[1] > 0,
  saved: 0,
});

describe('the default app', () => {
  it('is the player once every video type is its own, and every audio type when audio is asked for', () => {
    expect(isDefault(state([31, 31], [0, 30]), false)).toBe(true);
    expect(isDefault(state([31, 31], [0, 30]), true)).toBe(false);
    expect(isDefault(state([31, 31], [30, 30]), true)).toBe(true);
    expect(isDefault(state([4, 31], [30, 30]), true)).toBe(false);
  });

  it('is not where nothing can be set, or nothing is known yet', () => {
    expect(isDefault(state([31, 31], [30, 30], false), false)).toBe(false);
    expect(isDefault(null, false)).toBe(false);
  });
});
