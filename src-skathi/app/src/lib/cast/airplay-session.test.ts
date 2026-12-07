/**
 * An AirPlay start against a host whose loads the test holds back: a load that belongs to a
 * session already replaced neither ends the newer one when it fails nor starts a poll of its own
 * when it succeeds. A file of its own because the start runs only on a Mac.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$host/platform', () => ({ platform: 'darwin', IS_MAC: true, IS_WINDOWS: false }));

let props: Record<string, string> = {};

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async () => undefined),
}));

type Held = { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void };

const host = vi.hoisted(() => ({ opens: [] as Held[] }));

vi.mock('$host/cast', async (orig) => ({
  ...(await orig<typeof import('$host/cast')>()),
  airplayOpen: vi.fn(() => {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    host.opens.push({ promise, resolve, reject });
    return promise;
  }),
  airplayReplace: vi.fn(async () => undefined),
  airplaySelect: vi.fn(async () => undefined),
  castPrepareCancel: vi.fn(async () => undefined),
  castConvertStop: vi.fn(async () => undefined),
  castForgetPrepared: vi.fn(async () => undefined),
  transportStatus: vi.fn(async () => null),
  transportControl: vi.fn(async () => undefined),
  transportDisconnect: vi.fn(async () => 0),
}));

import * as hostCast from '$host/cast';

import { setLocale } from '../i18n.svelte';
import { player } from '../player.svelte';
import { endCast } from './handback';
import { castOverAirPlay } from './session';
import { cast, session } from './state.svelte';

const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 20; i++) await flush();
}

beforeEach(async () => {
  setLocale('en');
  props = { 'video-format': 'h264', 'audio-codec-name': 'aac' };
  host.opens.length = 0;
  player.audioTracks = [];
  player.subTracks = [];
  player.filePath = '/f/film.mp4';
  player.timePos = 30;
  player.duration = 600;
  if (cast.active) await endCast({ osd: '', resumeLocal: false });
  vi.clearAllMocks();
});

afterEach(async () => {
  if (cast.active) await endCast({ osd: '', resumeLocal: false });
});

/// Two starts, the second while the first one's load is still held; the second's load is answered.
async function replaced(): Promise<{ first: Promise<boolean>; second: Promise<boolean> }> {
  const first = castOverAirPlay(null);
  await settle();
  expect(host.opens).toHaveLength(1);
  const second = castOverAirPlay(null);
  await settle();
  expect(host.opens).toHaveLength(2);
  host.opens[1].resolve();
  expect(await second).toBe(true);
  return { first, second };
}

describe('an AirPlay load that was superseded', () => {
  it('fails without ending the session that replaced it', async () => {
    const { first } = await replaced();
    const attempt = session.attempt;
    host.opens[0].reject('timed out');
    expect(await first).toBe(false);
    expect(cast.active).toBe(true);
    expect(cast.transport).toBe('airplay');
    expect(session.attempt).toBe(attempt);
    expect(hostCast.transportDisconnect).not.toHaveBeenCalled();
  });

  it('succeeds without taking over the session that replaced it', async () => {
    const { first } = await replaced();
    const poll = session.pollTimer;
    host.opens[0].resolve();
    expect(await first).toBe(false);
    expect(cast.active).toBe(true);
    // The poll is still the replacement's: the old start did not stop it and start one of its own.
    expect(session.pollTimer).toBe(poll);
  });
});
