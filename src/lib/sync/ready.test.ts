/**
 * The readiness rule, which is the one decision in watching together that
 * cannot be seen from outside.
 *
 * Every case below is a room's evening going wrong in one of two directions,
 * and neither prints anything: a member stuck "loading" freezes the film for
 * everybody until the relay's grace expires, and a member who claims to be
 * ready while nothing is on their screen is simply left behind. Both had
 * shipped, at the same time, in the same expression.
 */

import { describe, expect, it } from 'vitest';

import { RESOLVE_STEP_MS, isBusy, progressOf, readinessOf, type Readiness } from './ready';

/// A guest in a room that is watching something, with their own copy playing.
function guest(over: Partial<Readiness> = {}): Readiness {
  return {
    hasFile: true,
    playing: true,
    stalled: false,
    opening: false,
    failed: false,
    unopenable: false,
    roomHasContent: true,
    ...over,
  };
}

describe('holding the room up', () => {
  it('does not, while the film is running', () => {
    expect(isBusy(guest())).toBe(false);
  });

  it('does while the room is being caught up with', () => {
    // Nothing open, and the room is watching something we are about to fetch.
    expect(isBusy(guest({ hasFile: false, playing: false }))).toBe(true);
    // ...and while the fetch itself runs, even though the previous film is
    // still on screen and looks perfectly healthy.
    expect(isBusy(guest({ opening: true }))).toBe(true);
  });

  it('does while playback is stopped for the network', () => {
    expect(isBusy(guest({ stalled: true }))).toBe(true);
  });

  it('does when mpv has been handed a file it has not started playing', () => {
    // **The case a viewer found.** `filename` is set the moment a load is
    // issued, so a torrent that never delivers a byte is indistinguishable from
    // one that is playing by every mirror in the player — and this player was
    // announcing itself ready in front of a black window while the room went on
    // without it.
    expect(isBusy(guest({ playing: false }))).toBe(true);
  });

  it('stops once the attempt has definitively failed', () => {
    // The other half of the same report. A magnet that timed out will not
    // resolve on the next tick either, so going on saying "buffering" asks an
    // evening to wait for something that is not coming — which is what it did,
    // for the rest of the session, until the relay stopped listening.
    expect(isBusy(guest({ hasFile: false, playing: false, failed: true }))).toBe(false);
  });

  it('stops for something this player cannot open at all', () => {
    // A local file, or one somebody has hidden: waiting changes nothing, and
    // the panel is what tells the viewer to open their own copy.
    expect(isBusy(guest({ hasFile: false, playing: false, unopenable: true }))).toBe(false);
  });

  it('stops in a room where nothing is playing', () => {
    expect(isBusy(guest({ hasFile: false, playing: false, roomHasContent: false }))).toBe(false);
  });

  it('is decided by the open in flight, not by what is on screen', () => {
    // Opening outranks a failure and an unopenable reference alike: those
    // describe the *previous* answer, and this one has not come back yet.
    expect(isBusy(guest({ opening: true, failed: true, unopenable: true }))).toBe(true);
  });
});

// What the others are told. Not decoration: "loading" for all of it is what
// made a room unable to distinguish somebody two minutes into a download from
// somebody whose torrent never resolved, and the second is when you stop
// waiting and start talking to them.
describe('what the room is told', () => {
  const reason = (over: Partial<Readiness> = {}) => readinessOf(guest(over)).reason;

  it('says nothing while the film is running', () => {
    expect(reason()).toBe('');
  });

  it('separates fetching the film from waiting for its bytes', () => {
    expect(reason({ opening: true })).toBe('opening');
    expect(reason({ hasFile: false, playing: false })).toBe('opening');
    expect(reason({ stalled: true })).toBe('buffering');
    expect(reason({ playing: false })).toBe('buffering');
  });

  it('says why it stopped waiting, which is the half a ready flag cannot carry', () => {
    const empty = { hasFile: false, playing: false };
    expect(readinessOf(guest({ ...empty, failed: true }))).toEqual({
      ready: true,
      reason: 'failed',
    });
    expect(readinessOf(guest({ ...empty, unopenable: true }))).toEqual({
      ready: true,
      reason: 'unopenable',
    });
  });

  it('says nothing about the room once this viewer is watching something else', () => {
    // A failure that a viewer has answered by opening their own copy is over.
    // What the room needs from them now is a position, not an excuse.
    expect(reason({ failed: true })).toBe('');
    expect(reason({ unopenable: true })).toBe('');
  });
});

describe('what a torrent is waiting on', () => {
  const swarm = (over = {}) => ({ peers: 3, peersSeen: 10, downBps: 2e6, needBps: 1e6, ...over });

  it('names the swarm when the swarm is the reason', () => {
    const stalled = (s: object) => readinessOf(guest({ stalled: true, swarm: swarm(s) }));
    expect(stalled({ peers: 0, peersSeen: 0 })).toEqual({ ready: false, reason: 'no-peers' });
    expect(stalled({ peers: 0, peersSeen: 7 })).toEqual({ ready: false, reason: 'no-connect' });
    expect(stalled({ downBps: 4e5 })).toEqual({ ready: false, reason: 'slow' });
    // Fast enough, with peers: the wait is only the buffer filling.
    expect(stalled({})).toEqual({ ready: false, reason: 'buffering' });
    // An unknown length is no verdict on speed.
    expect(stalled({ downBps: 1, needBps: 0 })).toEqual({ ready: false, reason: 'buffering' });
  });

  it('says nothing about a swarm while the film plays', () => {
    expect(readinessOf(guest({ swarm: swarm({ peers: 0 }) }))).toEqual({ ready: true, reason: '' });
  });

  it('calls a resolve a resolve', () => {
    expect(readinessOf(guest({ opening: true, resolving: true }))).toEqual({ ready: false, reason: 'resolving' });
  });
});

describe('a viewer on another film', () => {
  it('is not waited for, and says where they are', () => {
    expect(readinessOf(guest({ elsewhere: true, playing: false }))).toEqual({ ready: true, reason: 'elsewhere' });
  });

  it('is still waited for while the room is being caught up with', () => {
    expect(readinessOf(guest({ elsewhere: true, opening: true }))).toEqual({ ready: false, reason: 'opening' });
  });
});

describe('progressOf', () => {
  it('counts bytes, the cache, or the steps of a resolve', () => {
    expect(progressOf({ resolvingMs: 0, bytes: 99, cachePct: 5 })).toBe(0);
    expect(progressOf({ resolvingMs: RESOLVE_STEP_MS * 2 + 1, bytes: null, cachePct: null })).toBe(2);
    expect(progressOf({ resolvingMs: null, bytes: 4096, cachePct: 5 })).toBe(4096);
    expect(progressOf({ resolvingMs: null, bytes: null, cachePct: 40 })).toBe(40);
    expect(progressOf({ resolvingMs: null, bytes: null, cachePct: null })).toBe(0);
  });
});
