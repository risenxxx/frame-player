/**
 * A frame step in a room is published, paused, once the stepping stops — and
 * only if nothing newer has happened meanwhile. Both ways of being wrong are
 * silent on one machine: a step published over another member's seek undoes
 * their seek for everybody, and a publication of an earlier step landing in
 * the middle of the next sends the room a frame this player is leaving.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async () => null),
  setProperty: vi.fn(async () => undefined),
}));

/// Each step's promise, resolved by the test: true = accepted, false = turned away.
const steps: ((accepted: boolean) => void)[] = [];
vi.mock('./step-engine.svelte', async (orig) => ({
  ...(await orig<typeof import('./step-engine.svelte')>()),
  stepBy: vi.fn(() => new Promise<boolean>((resolve) => steps.push(resolve))),
}));

const room = { moves: 0, publishes: 0 };
const published: { paused: boolean; position: number }[] = [];
vi.mock('./sync/wire.svelte', async (orig) => {
  const real = await orig<typeof import('./sync/wire.svelte')>();
  return {
    ...real,
    wire: {
      shared: true,
      mayDrive: true,
      timeline: { content: { kind: 'url', url: 'a', title: 'a', duration: 100 }, speed: 1, paused: true },
    },
    holdFor: () => {},
    holdDuring: <T>(work: Promise<T>) => work,
    publishCount: () => room.publishes,
    roomMoveCount: () => room.moves,
    publishState: (paused: boolean, position: number) => {
      room.publishes++;
      published.push({ paused, position });
    },
  };
});

import { stepFrame } from './playback.svelte';
import { player } from './player.svelte';

beforeEach(() => {
  vi.useFakeTimers();
  steps.length = 0;
  published.length = 0;
  room.moves = 0;
  room.publishes = 0;
  player.paused = true;
  player.duration = 100;
  player.timePos = 10;
});

afterEach(() => {
  vi.useRealTimers();
});

/** Press a step and let it finish at `at`, accepted or not. */
async function step(at: number, accepted = true) {
  const pressed = stepFrame(1);
  await vi.advanceTimersByTimeAsync(0);
  player.timePos = at;
  steps.shift()!(accepted);
  await pressed;
}

describe('a frame step in a room', () => {
  it('is published, paused, once the stepping stops', async () => {
    await step(11);
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([{ paused: true, position: 11 }]);
  });

  it('is not published over another member seeking within the delay', async () => {
    await step(11);
    room.moves++;
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([]);
  });

  it('is not published over another member seeking while the step runs', async () => {
    const pressed = stepFrame(1);
    await vi.advanceTimersByTimeAsync(0);
    room.moves++;
    player.timePos = 11;
    steps.shift()!(true);
    await pressed;
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([]);
  });

  it('is not published over another member seeking between two presses of a held key', async () => {
    // A key's auto-repeat: a press every 50 ms, the seek arriving after the
    // first. The later presses step on from where this player was, because the
    // reconciler is held off the whole time; their frame is not the room's.
    await step(11);
    await vi.advanceTimersByTimeAsync(50);
    room.moves++;
    await step(12);
    await vi.advanceTimersByTimeAsync(50);
    await step(13);
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([]);
    // The key let go and pressed again: a run of its own, published.
    await step(21);
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([{ paused: true, position: 21 }]);
  });

  it('does not keep the run of a press turned away with nothing running', async () => {
    // No file yet: the press is turned away and no step will end its run.
    await step(10, false);
    room.moves++;
    await vi.advanceTimersByTimeAsync(5000);
    await step(11);
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([{ paused: true, position: 11 }]);
  });

  it('sends only the frame of the last step, not an earlier one mid-step', async () => {
    await step(11);
    await vi.advanceTimersByTimeAsync(200);
    // A second step, still running when the first one's delay runs out.
    const second = stepFrame(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(published).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(published).toEqual([]);
    player.timePos = 12;
    steps.shift()!(true);
    await second;
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([{ paused: true, position: 12 }]);
  });

  it('still says the running step when another press is turned away', async () => {
    const first = stepFrame(1);
    await vi.advanceTimersByTimeAsync(0);
    const turnedAway = stepFrame(1);
    await vi.advanceTimersByTimeAsync(0);
    steps.pop()!(false);
    await turnedAway;
    player.timePos = 11;
    steps.shift()!(true);
    await first;
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toEqual([{ paused: true, position: 11 }]);
  });
});
