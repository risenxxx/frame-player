import { beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_RELAY,
  missedInARow,
  movesRoom,
  refusalIsTransient,
  relayUrl,
  setRelayUrl,
  socketUrl,
} from './wire.svelte';
import type { Timeline } from './protocol';

// `socketUrl` turns a setting a person typed into the address a socket opens,
// and it is worth a test for the reason the rest of this suite exists: both ways
// of being wrong are silent. Too strict and the relay is simply unreachable with
// nothing on screen explaining why; too lax and the room's contents — a code, a
// name, the title of what everybody is watching — cross the internet in the
// clear.

describe('the room server setting', () => {
  beforeEach(() => localStorage.removeItem('frameplayer.relay'));

  it('is the shipped default until somebody changes it', () => {
    expect(relayUrl()).toBe(DEFAULT_RELAY);
    expect(socketUrl(relayUrl())).toBe(`wss://${DEFAULT_RELAY}/ws`);
  });

  it('remembers one that was set, tidied', () => {
    setRelayUrl('  https://relay.example/  ');
    expect(relayUrl()).toBe('https://relay.example');
  });

  it('falls back to the default when cleared, rather than turning the feature off', () => {
    // The whole reason `setRelayUrl` removes the key instead of storing a blank:
    // the settings field is pre-filled, so "clear it" is the obvious gesture for
    // "go back to normal" — and storing '' would instead leave the player with
    // no relay at all and a dialog refusing to open a room.
    setRelayUrl('https://relay.example');
    setRelayUrl('');
    expect(relayUrl()).toBe(DEFAULT_RELAY);
    setRelayUrl('   ');
    expect(relayUrl()).toBe(DEFAULT_RELAY);
  });
});

describe('socketUrl', () => {
  it('assumes TLS for a bare host, which is what people type', () => {
    expect(socketUrl('relay.frameplayer.app')).toBe('wss://relay.frameplayer.app/ws');
    expect(socketUrl('  relay.frameplayer.app/  ')).toBe('wss://relay.frameplayer.app/ws');
    expect(socketUrl('relay.example:8443')).toBe('wss://relay.example:8443/ws');
  });

  it('accepts either spelling of a secure address', () => {
    expect(socketUrl('https://relay.example')).toBe('wss://relay.example/ws');
    expect(socketUrl('wss://relay.example')).toBe('wss://relay.example/ws');
  });

  it('keeps a path, so a relay behind a prefix works', () => {
    // A reverse proxy putting it under /sync is an ordinary deployment, and
    // silently dropping the prefix would produce a 404 that reads as the relay
    // being down.
    expect(socketUrl('https://example.invalid/sync')).toBe('wss://example.invalid/sync/ws');
    expect(socketUrl('https://example.invalid/sync/')).toBe('wss://example.invalid/sync/ws');
  });

  it('refuses cleartext to anywhere but this machine', () => {
    // The relay carries what everybody in the room is watching. Over `ws://`
    // that is handed to every network between here and there — and the failure
    // would be invisible, because it works.
    expect(socketUrl('http://relay.example')).toBeNull();
    expect(socketUrl('ws://relay.example')).toBeNull();
    expect(socketUrl('http://192.168.1.10:8080')).toBeNull();
  });

  it('allows cleartext on loopback, which is the development case', () => {
    // It never leaves the machine, and requiring a certificate to run
    // `go run ./server` would mean the local case is the awkward one.
    expect(socketUrl('http://127.0.0.1:8080')).toBe('ws://127.0.0.1:8080/ws');
    expect(socketUrl('http://localhost:8080')).toBe('ws://localhost:8080/ws');
    expect(socketUrl('ws://127.0.0.1:8080')).toBe('ws://127.0.0.1:8080/ws');
  });

  it('refuses anything that is not an address at all', () => {
    expect(socketUrl('')).toBeNull();
    expect(socketUrl('   ')).toBeNull();
    expect(socketUrl('file:///etc/passwd')).toBeNull();
    expect(socketUrl('javascript:alert(1)')).toBeNull();
    expect(socketUrl('http://')).toBeNull();
  });
});

describe('the watchdog', () => {
  // A socket whose network went away says nothing until TCP gives up, minutes
  // later; the pings the clock loop sends are what notices. Three missed in a
  // row close it and open another.
  const ping = (c: number, answered = false) => ({ c, answered });

  it('counts only the pings that have had their chance', () => {
    // Sent 200 ms ago: not missed yet, whatever it turns out to be.
    expect(missedInARow([ping(10_000)], 10_200)).toBe(0);
    expect(missedInARow([ping(10_000)], 12_000)).toBe(1);
  });

  it('counts in a row, and an answer ends the run', () => {
    const log = [ping(0, true), ping(10_000), ping(12_000), ping(14_000)];
    expect(missedInARow(log, 16_000)).toBe(3);
    expect(missedInARow([ping(0), ping(10_000, true), ping(12_000)], 16_000)).toBe(1);
  });

  it('skips the youngest ping rather than letting it end the run', () => {
    expect(missedInARow([ping(0), ping(2_000), ping(4_000), ping(5_900)], 6_000)).toBe(3);
  });
});

describe('another member moving the room', () => {
  // What cancels a frame step waiting to be published (`stepFrame`): a seek,
  // Play or Pause, a speed, another film — and not a restatement, which
  // re-sends a playing room's position projected to its own moment.
  const tl = (over: Partial<Timeline> = {}): Timeline => ({
    content: { kind: 'url', url: 'a', title: 'a', duration: 100 },
    tracks: null,
    paused: false,
    position: 30,
    speed: 1,
    at: 1_000_000,
    rev: 1,
    by: 'm2',
    ...over,
  });

  it('is not a track change in a playing room, whose position only advanced', () => {
    const tracks = { audio: 'no' as const, sub: null };
    expect(movesRoom(tl(), tl({ position: 30.2, at: 1_000_200, tracks, rev: 2 }))).toBe(false);
  });

  it('is a seek, a pause, a speed or another film', () => {
    expect(movesRoom(tl(), tl({ position: 75, at: 1_000_200 }))).toBe(true);
    // Projected 30.2: a seek to 30.4 is inside the restatement's slack, but
    // nothing else changed.
    expect(movesRoom(tl(), tl({ position: 30.4, at: 1_000_200, rev: 2 }))).toBe(true);
    expect(movesRoom(tl(), tl({ paused: true, position: 30.2, at: 1_000_200 }))).toBe(true);
    expect(movesRoom(tl(), tl({ speed: 1.5, position: 30.2, at: 1_000_200 }))).toBe(true);
    expect(movesRoom(tl(), tl({ content: { kind: 'url', url: 'b', title: 'b', duration: 100 } }))).toBe(true);
  });

  it('in a paused room, is any change of position', () => {
    expect(movesRoom(tl({ paused: true }), tl({ paused: true, at: 1_000_500 }))).toBe(false);
    expect(movesRoom(tl({ paused: true }), tl({ paused: true, position: 30.04 }))).toBe(true);
  });
});

describe('a refusal on the way back into a room', () => {
  it('is only the attempt when the relay asks to slow down', () => {
    expect(refusalIsTransient('rate_limited', true)).toBe(true);
  });

  it('ends a first join, whatever it says', () => {
    expect(refusalIsTransient('rate_limited', false)).toBe(false);
  });

  it('ends the return for any other answer', () => {
    expect(refusalIsTransient('room_full', true)).toBe(false);
    expect(refusalIsTransient('no_room', true)).toBe(false);
  });
});
