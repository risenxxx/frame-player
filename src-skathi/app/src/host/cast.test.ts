// The calls of `host/cast.ts` that the host answers with an event: the pairing of a started job
// with its `done`, and what a host without the module answers. The module here is a stand-in with
// the shape of `native:cast`; the real one is tested in Rust, against receivers of its own.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (payload: never) => void;
const handlers: Record<string, Handler> = {};
const started: { name: string; job: number; args: unknown[] }[] = [];
const start =
  (name: string) =>
  (job: number, ...args: unknown[]) => {
    started.push({ name, job, args });
  };
const module = {
  on: (event: string, handler: Handler) => {
    handlers[event] = handler;
    return () => {};
  },
  castLoad: start('castLoad'),
  castPrepare: start('castPrepare'),
  castDiagnose: start('castDiagnose'),
  dlnaControl: start('dlnaControl'),
  dlnaDisconnect: start('dlnaDisconnect'),
  airplayOpen: start('airplayOpen'),
  airplayStatus: start('airplayStatus'),
  airplayControl: start('airplayControl'),
  airplayDisconnect: start('airplayDisconnect'),
  airplaySelect: start('airplaySelect'),
  airplayRoutes: start('airplayRoutes'),
  airplayHlsPrepare: start('airplayHlsPrepare'),
  castServeTorrent: start('castServeTorrent'),
  castControl: vi.fn(),
  castStatus: () => ({ state: 'playing' }),
  dlnaStatus: () => ({ state: 'paused' }),
  castDisconnect: () => 42,
  castConnect: vi.fn(() => {
    throw new Error('device: missing field `ip`');
  }),
};
let present = true;
vi.mock('./native', () => ({
  get cast() {
    return present ? module : null;
  },
}));

const cast = await import('./cast');
const done = (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => (handlers.done as (a: typeof answer) => void)(answer);

beforeEach(() => {
  started.length = 0;
  present = true;
});

describe('a call the host answers later', () => {
  it('resolves with the answer that carries its number, whatever the order', async () => {
    const load = cast.castLoad({ path: '/a.mp4', position: 3, title: null, hidden: true, hls: null });
    const prepare = cast.castPrepare({ path: '/a.mkv', audioIndex: 1, transcodeAudio: true, channels: 6, hevcTag: false, duration: 60, capBytes: 5 });
    await Promise.resolve();
    expect(started.map((s) => s.name)).toEqual(['castLoad', 'castPrepare']);
    expect(started[0].args).toEqual(['/a.mp4', 3, null, true, null]);
    // The host's own field names: what `PrepareArgs` reads.
    expect(started[1].args).toEqual([{ path: '/a.mkv', audio_index: 1, transcode_audio: true, channels: 6, hevc_tag: false, duration: 60, cap_bytes: 5 }]);
    done({ id: started[1].job, ok: true, value: '/cache/x.mp4' });
    done({ id: started[0].job, ok: true });
    await expect(prepare).resolves.toBe('/cache/x.mp4');
    await expect(load).resolves.toBeNull();
  });

  it('rejects with the message, and an answer nobody waits for is nothing', async () => {
    const control = cast.transportControl('dlna', { action: 'seek', value: 10 });
    await Promise.resolve();
    expect(started[0]).toMatchObject({ name: 'dlnaControl', args: ['seek', 10] });
    done({ id: 9999, ok: true });
    done({ id: started[0].job, ok: false, error: 'Seek: HTTP 500, UPnP error 501 Action Failed' });
    await expect(control).rejects.toBe('Seek: HTTP 500, UPnP error 501 Action Failed');
    // Answered once: a second answer with the same number finds nobody.
    done({ id: started[0].job, ok: true });
  });

  it('hears the progress of a prepare until it lets go', () => {
    const seen: number[] = [];
    const off = cast.onCastPrepareProgress((f) => seen.push(f));
    (handlers.prepare as (f: number) => void)(0.25);
    off();
    (handlers.prepare as (f: number) => void)(0.5);
    expect(seen).toEqual([0.25]);
  });
});

describe('the session', () => {
  it('asks the transport that carries it', async () => {
    expect(await cast.transportStatus('cast')).toEqual({ state: 'playing' });
    expect(await cast.transportStatus('dlna')).toEqual({ state: 'paused' });
    expect(await cast.transportDisconnect('cast')).toBe(42);
    await cast.transportControl('cast', { action: 'pause', value: null });
    expect(module.castControl).toHaveBeenCalledWith('pause', null);
    const gone = cast.transportDisconnect('dlna');
    await Promise.resolve();
    done({ id: started[0].job, ok: true, value: 17.5 });
    await expect(gone).resolves.toBe(17.5);
  });

  it('gives a refusal as its message', async () => {
    await expect(cast.castConnect({ device: {} })).rejects.toBe('device: missing field `ip`');
  });

  it('serves a torrent still downloading through the torrent session, and answers its URL', async () => {
    const url = cast.castServeTorrent({ infoHash: 'abc', index: 5, name: 'a.mkv', deviceIp: '192.0.2.1', hidden: true });
    await Promise.resolve();
    expect(started[0]).toMatchObject({ name: 'castServeTorrent', args: ['abc', 5, 'a.mkv', '192.0.2.1', true] });
    done({ id: started[0].job, ok: true, value: 'http://192.0.2.2:5000/c/t/t.mkv' });
    await expect(url).resolves.toBe('http://192.0.2.2:5000/c/t/t.mkv');
  });
});

describe('AirPlay', () => {
  it('starts every call and takes its answer from the event', async () => {
    const anchor = { x: 700, y: 520, w: 36, h: 36 };
    const opened = cast.airplayOpen({ path: '/a.mp4', position: 12, hidden: true, anchor });
    const status = cast.transportStatus('airplay');
    const control = cast.transportControl('airplay', { action: 'seek', value: 30 });
    const select = cast.airplaySelect({ audio: 1, sub: -1 });
    const routes = cast.airplayRoutes();
    const gone = cast.transportDisconnect('airplay');
    await Promise.resolve();
    expect(started.map((s) => [s.name, ...s.args])).toEqual([
      ['airplayOpen', '/a.mp4', 12, true, anchor],
      ['airplayStatus'],
      ['airplayControl', 'seek', 30],
      ['airplaySelect', 1, -1],
      ['airplayRoutes'],
      ['airplayDisconnect'],
    ]);
    done({ id: started[0].job, ok: false, error: 'picker_unavailable' });
    done({ id: started[1].job, ok: true, value: { state: 'connecting', peer: null } });
    done({ id: started[2].job, ok: false, error: 'not connected' });
    done({ id: started[3].job, ok: true });
    done({ id: started[4].job, ok: true, value: true });
    done({ id: started[5].job, ok: true, value: 31.5 });
    await expect(opened).rejects.toBe('picker_unavailable');
    await expect(status).resolves.toEqual({ state: 'connecting', peer: null });
    await expect(control).rejects.toBe('not connected');
    await expect(select).resolves.toBeNull();
    await expect(routes).resolves.toBe(true);
    await expect(gone).resolves.toBe(31.5);
  });

  it('hands the plan to the host as the page wrote it', async () => {
    const plan = { audio: [], subs: [], hevcTag: true, width: 3840, height: 2160, frameRate: 23.976, range: 'PQ', hidden: false };
    const prepared = cast.airplayHlsPrepare({ path: '/a.mkv', plan, duration: 60 });
    await Promise.resolve();
    expect(started[0].args).toEqual(['/a.mkv', plan, 60]);
    done({ id: started[0].job, ok: true, value: '/cache/cast/.hls/ap-1' });
    await expect(prepared).resolves.toBe('/cache/cast/.hls/ap-1');
  });
});

describe('a host without the module', () => {
  it('answers what the page was always given, and starts nothing', async () => {
    present = false;
    expect(await cast.castDevices()).toEqual([]);
    expect(await cast.castDiagnose({ ip: '192.0.2.1', castPort: null, dlnaLocation: null })).toEqual([]);
    expect(await cast.castLoad({ path: '/a.mp4', position: 0, title: null, hidden: false, hls: null })).toBeNull();
    expect(await cast.castCacheSize()).toBe(0);
    expect(await cast.transportStatus('cast')).toBeNull();
    expect(await cast.transportDisconnect('dlna')).toBe(0);
    // AirPlay too: no routes, so no row, and nothing to end.
    expect(await cast.airplayRoutes()).toBe(false);
    expect(await cast.transportStatus('airplay')).toBeNull();
    expect(await cast.transportDisconnect('airplay')).toBe(0);
    expect(await cast.castServeTorrent({ infoHash: 'x', index: 0, name: 'a.mkv', deviceIp: '192.0.2.1', hidden: false })).toBeNull();
    expect(started).toEqual([]);
  });
});
