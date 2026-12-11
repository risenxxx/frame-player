import { beforeEach, describe, expect, it } from 'vitest';

import { MIRRORS, REMEMBER_MS, noteFailed, noteWorked, preferred, resetMirrors, routes, viaMirror } from './mirror';
import { DEFAULT_TMDB, networkFailure } from './catalog.svelte';
import { DEFAULT_RELAY, openTimeoutMs, socketUrl } from './sync/wire.svelte';
import { inviteLink } from './sync/panel';
import { redact } from './redact';

const TMDB_MIRROR = `https://${MIRRORS['tmdb.frameplayer.app']}`;

beforeEach(() => resetMirrors());

describe('which name a built-in service is tried by', () => {
  it('both built-in defaults have a mirror', () => {
    expect(routes(DEFAULT_TMDB)).toEqual([DEFAULT_TMDB, TMDB_MIRROR]);
    const ws = socketUrl(DEFAULT_RELAY)!;
    expect(routes(ws)).toEqual([ws, `wss://${MIRRORS[DEFAULT_RELAY]}/ws`]);
  });

  it('an address the viewer chose is used as it is', () => {
    expect(routes('https://tmdb.example.org')).toEqual(['https://tmdb.example.org']);
    expect(routes('wss://relay.example/ws')).toEqual(['wss://relay.example/ws']);
    // The mirror written out by hand is an address like any other.
    expect(routes(TMDB_MIRROR)).toEqual([TMDB_MIRROR]);
    // A host that merely contains ours is not ours.
    expect(routes('https://tmdb.frameplayer.app.example')).toEqual(['https://tmdb.frameplayer.app.example']);
  });

  it('our host with a port or a path of its own is the viewer\'s endpoint, not the service', () => {
    for (const custom of [
      'https://tmdb.frameplayer.app:8443',
      'https://tmdb.frameplayer.app/proxy',
      'https://tmdb.frameplayer.app/?k=1',
      'http://tmdb.frameplayer.app',
      'wss://relay.frameplayer.app:8443/ws',
      'wss://relay.frameplayer.app/staging/ws',
      socketUrl('relay.frameplayer.app/staging')!,
    ]) {
      expect(routes(custom)).toEqual([custom]);
    }
    // …and its failures say nothing about the built-in one.
    noteFailed('wss://relay.frameplayer.app:8443/ws', 0);
    noteFailed('https://tmdb.frameplayer.app/proxy', 0);
    const ws = socketUrl(DEFAULT_RELAY)!;
    expect(preferred(ws, 1)).toBe(ws);
    expect(preferred(DEFAULT_TMDB, 1)).toBe(DEFAULT_TMDB);
    // The built-in one written out in full is still the service.
    expect(routes('https://tmdb.frameplayer.app:443')).toHaveLength(2);
    expect(routes(socketUrl(`https://${DEFAULT_RELAY}/`)!)).toHaveLength(2);
  });

  it('a failure puts the other name first, and a success keeps the one that answered', () => {
    noteFailed(DEFAULT_TMDB, 0);
    expect(routes(DEFAULT_TMDB, 1)).toEqual([TMDB_MIRROR, DEFAULT_TMDB]);
    noteWorked(TMDB_MIRROR, 2);
    expect(preferred(DEFAULT_TMDB, 3)).toBe(TMDB_MIRROR);
    // The mirror failing in turn sends it back to the primary.
    noteFailed(TMDB_MIRROR, 4);
    expect(preferred(DEFAULT_TMDB, 5)).toBe(DEFAULT_TMDB);
  });

  it('the verdict runs out, and the primary is tried first again', () => {
    noteFailed(DEFAULT_TMDB, 0);
    expect(preferred(DEFAULT_TMDB, REMEMBER_MS - 1)).toBe(TMDB_MIRROR);
    expect(preferred(DEFAULT_TMDB, REMEMBER_MS + 1)).toBe(DEFAULT_TMDB);
  });

  it('the relay and the metadata service are remembered apart', () => {
    noteFailed(DEFAULT_TMDB, 0);
    const ws = socketUrl(DEFAULT_RELAY)!;
    expect(preferred(ws, 1)).toBe(ws);
  });
});

describe('a call through both names', () => {
  it('goes to the mirror when the primary fails, and starts there next time', async () => {
    const asked: string[] = [];
    const call = async (base: string) => {
      asked.push(base);
      if (base === DEFAULT_TMDB) throw new Error('error sending request');
      return 'ok';
    };
    expect(await viaMirror(DEFAULT_TMDB, call)).toBe('ok');
    expect(await viaMirror(DEFAULT_TMDB, call)).toBe('ok');
    // The second call did not pay for the primary again.
    expect(asked).toEqual([DEFAULT_TMDB, TMDB_MIRROR, TMDB_MIRROR]);
  });

  it("does not repeat the service's own answer through the other name", async () => {
    const asked: string[] = [];
    const call = async (base: string) => {
      asked.push(base);
      throw new Error('http_404');
    };
    await expect(viaMirror(DEFAULT_TMDB, call, networkFailure)).rejects.toThrow('http_404');
    expect(asked).toEqual([DEFAULT_TMDB]);
  });

  it('gives the last failure when both fail, and a chosen address is asked once', async () => {
    let n = 0;
    const call = async () => {
      n++;
      throw new Error(`fail ${n}`);
    };
    await expect(viaMirror(DEFAULT_TMDB, call)).rejects.toThrow('fail 2');
    n = 0;
    await expect(viaMirror('https://tmdb.example.org', call)).rejects.toThrow('fail 1');
  });

  it('tells the network from the proxy', () => {
    expect(networkFailure(new Error('error sending request for url'))).toBe(true);
    expect(networkFailure('error decoding response body')).toBe(true);
    expect(networkFailure('http_502')).toBe(true);
    expect(networkFailure('http_404')).toBe(false);
    expect(networkFailure('bad_proxy')).toBe(false);
  });
});

describe('the relay', () => {
  it('gives a slow network longer on every second attempt, to a limit', () => {
    expect(openTimeoutMs(0)).toBe(3000);
    expect(openTimeoutMs(1)).toBe(3000);
    expect(openTimeoutMs(2)).toBe(6000);
    expect(openTimeoutMs(40)).toBe(15_000);
  });

  it('an invitation names the address the socket reached, which is one relay either way', () => {
    const via = `wss://${MIRRORS[DEFAULT_RELAY]}/ws`.replace(/^ws/i, 'http').replace(/\/ws$/, '');
    expect(inviteLink(via, 'ABC123')).toBe(`https://${MIRRORS[DEFAULT_RELAY]}/j/ABC123?v=2`);
  });
});

describe('a report', () => {
  it('keeps the mirrors’ names, as it keeps the primaries’', () => {
    for (const host of Object.values(MIRRORS)) {
      expect(redact(`GET https://${host}/health failed`).text).toContain(host);
    }
  });
});
