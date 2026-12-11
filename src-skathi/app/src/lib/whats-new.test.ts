import { describe, expect, it } from 'vitest';

import { justUpdated, releaseUrl } from './whats-new.svelte';

describe('what is new after an update', () => {
  it('is said on the first start of another version', () => {
    expect(justUpdated('2.0.0-beta.86', '2.0.0-beta.87', false)).toBe(true);
    expect(justUpdated('2.0.0-beta.87', '2.0.0-beta.87', true)).toBe(false);
  });

  it('is said with nothing remembered only when Velopack restarted the player into this version', () => {
    expect(justUpdated(null, '2.0.0-beta.87', true)).toBe(true);
    expect(justUpdated(null, '2.0.0-beta.87', false)).toBe(false);
  });

  it('is never said by a development build', () => {
    expect(justUpdated('2.0.0-beta.86', null, true)).toBe(false);
  });

  it('points at the release', () => {
    expect(releaseUrl('2.0.0-beta.87')).toBe('https://github.com/frameplayer/frame-player/releases/tag/v2.0.0-beta.87');
  });
});
