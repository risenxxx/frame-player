/**
 * The volume bar's scale is the volume itself: a place on the bar is a
 * volume, mpv's report of it is the same number, and the bar drawn from that
 * report stands where it was put. If any step of that rounded or curved, some
 * values would be sticky under a drag (the bar would snap to a neighbour).
 * KNOWN-ISSUES 99 checked this as a cause; it is pinned here.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const writes: [string, unknown][] = [];

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => {}),
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async (name: string, value: unknown) => {
    writes.push([name, value]);
  }),
}));

import { VOLUME_SCALE } from './playback.svelte';
import { applyAmplify, player, setVolume } from './player.svelte';
import { applyProperty } from './player/mirrors';

beforeEach(() => {
  writes.length = 0;
  player.muted = false;
});

describe('the volume bar round trip', () => {
  for (const amplify of [true, false]) {
    it(`every place of the bar comes back to itself (amplification ${amplify ? 'on' : 'off'})`, () => {
      applyAmplify(amplify);
      for (let v = 0; v <= VOLUME_SCALE; v++) {
        writes.length = 0;
        // The engine's range gives whole steps (step 1); the bar's handler passes them on.
        expect(setVolume(v)).toBe(v);
        expect(writes).toContainEqual(['volume', v]);
        // mpv reports a double; the mirror and the bar's rounded value are the place again.
        applyProperty({ event: 'property-change', id: 0, name: 'volume', data: v + 0 } as never);
        expect(player.volume).toBe(v);
        expect(Math.round(player.volume)).toBe(v);
      }
    });
  }
});
