/**
 * The session around a conversion, against a host whose answers the test holds back and releases:
 * one attempt is in charge at a time (a start, a poll, a load or a failure that belongs to a
 * session already replaced does nothing), an offer belongs to the file it was made for, a DLNA
 * load the renderer refuses takes the way a failed start takes, the track controls of a
 * converted session restart the conversion rather than send the television the original, and the
 * queue onto a file that goes over the device's other transport connects that transport.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let props: Record<string, string> = {};

vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  getProperty: vi.fn(async (name: string) => props[name] ?? null),
  setProperty: vi.fn(async () => undefined),
}));

type Held<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };

const host = vi.hoisted(() => {
  /// A host call answered when the test says so.
  function held<T>(): Held<T> {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  return {
    held,
    convertStart: [] as { arg: { path: string; target: string; position: number; audioIndex: number }; answer: Held<unknown> }[],
  };
});

vi.mock('$host/cast', async (orig) => ({
  ...(await orig<typeof import('$host/cast')>()),
  castConnect: vi.fn(async () => undefined),
  dlnaConnect: vi.fn(async () => undefined),
  dlnaDisconnect: vi.fn(async () => 0),
  castConvertEncoder: vi.fn(async () => 'h264_videotoolbox'),
  castConvertStart: vi.fn((arg) => {
    const answer = host.held<unknown>();
    host.convertStart.push({ arg, answer });
    return answer.promise;
  }),
  castConvertStop: vi.fn(async () => undefined),
  castConvertStatus: vi.fn(async () => null),
  castLoadConverted: vi.fn(async () => undefined),
  dlnaLoadConverted: vi.fn(async () => 'video/mp2t'),
  dlnaLoad: vi.fn(async () => 'video/x-msvideo'),
  castLoad: vi.fn(async () => undefined),
  castPrepare: vi.fn(async () => '/c/prepared.mp4'),
  castPrepareCancel: vi.fn(async () => undefined),
  castForgetPrepared: vi.fn(async () => undefined),
  transportStatus: vi.fn(async () => ({ state: 'buffering', time: 0, duration: 0, volume: 1, muted: false, volume_known: true, volume_fixed: false, error: null, fetches: 1 })),
  transportControl: vi.fn(async () => undefined),
  transportDisconnect: vi.fn(async () => 0),
}));

import * as hostCast from '$host/cast';
import * as mpv from '$host/mpv';

import { setLocale, t } from '../i18n.svelte';
import { osd } from '../osd.svelte';
import { player, type Track } from '../player.svelte';
import { selectTrack } from '../tracks.svelte';
import { dlnaRefusal } from './devices';
import { lastCastSession } from './record';
import { castSeek, castTogglePause } from './controls';
import { endCast } from './handback';
import { acceptConversion, castCurrentFile } from './session';
import { cast, session, type TvDevice } from './state.svelte';
import { castSwitchAudio, castSwitchSub } from './tracks';

const info = (target: 'hls' | 'ts', start = 0) => ({
  path: '/c/.hls/conv-1/index.m3u8',
  encoder: 'h264_videotoolbox',
  target,
  start,
  duration: 600,
  width: 704,
  height: 400,
  bitrate: 2500,
  audio: 'aac',
});

const chromecast: TvDevice = { key: 'c', name: 'Living room', model: 'Chromecast', ip: '127.0.0.2', cast: { id: 'c', name: 'Living room', model: 'Chromecast', ip: '127.0.0.2', port: 8009 } };
const renderer: TvDevice = {
  key: 'd',
  name: 'Bedroom',
  model: 'TV',
  ip: '127.0.0.3',
  dlna: { id: 'd', name: 'Bedroom', model: 'TV', ip: '127.0.0.3', location: 'http://127.0.0.3/description.xml', control_url: 'http://127.0.0.3/ctl', rendering_url: null, mimes: ['video/x-msvideo'] },
};

const flush = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 20; i++) await flush();
}

function track(id: number, label: string): Track {
  return { id, label, selected: false } as unknown as Track;
}

beforeEach(async () => {
  setLocale('en');
  props = { 'video-format': 'mpeg4', 'video-params/w': '704', 'video-params/h': '400', 'video-params/gamma': 'bt.1886', 'video-params/pixelformat': 'yuv420p' };
  host.convertStart.length = 0;
  player.audioTracks = [];
  vi.clearAllMocks();
  player.filePath = '/f/film.avi';
  player.timePos = 30;
  player.duration = 600;
  if (cast.active) await endCast({ osd: '', resumeLocal: false });
  cast.offer = null;
});

afterEach(async () => {
  if (cast.active) await endCast({ osd: '', resumeLocal: false });
  vi.useRealTimers();
});

describe('one attempt in charge', () => {
  it('a conversion start that was superseded does not end the session that replaced it', async () => {
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    expect(host.convertStart).toHaveLength(1);
    // A second yes on the same device, while the first is still encoding its first segment.
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi' };
    const second = acceptConversion();
    await settle();
    expect(host.convertStart).toHaveLength(2);
    // The host ends the first ("canceled"): it says nothing and ends nothing.
    host.convertStart[0].answer.reject('canceled');
    expect(await first).toBe(false);
    expect(cast.active).toBe(true);
    expect(hostCast.transportDisconnect).not.toHaveBeenCalled();
    host.convertStart[1].answer.resolve(info('hls', 28));
    expect(await second).toBe(true);
    expect(hostCast.castLoadConverted).toHaveBeenCalledTimes(1);
    expect(session.conversion?.start).toBe(28);
  });

  it('a conversion made for a session that ended meanwhile is stopped, never loaded', async () => {
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi' };
    const started = acceptConversion();
    await settle();
    await endCast({ osd: 'stopped', resumeLocal: false });
    vi.mocked(hostCast.castConvertStop).mockClear();
    host.convertStart[0].answer.resolve(info('hls'));
    expect(await started).toBe(false);
    expect(hostCast.castLoadConverted).not.toHaveBeenCalled();
    expect(hostCast.castConvertStop).toHaveBeenCalled();
    expect(session.conversion).toBeNull();
  });

  it('a Cast conversion accepted inside a DLNA session connects over Cast', async () => {
    const both: TvDevice = { ...renderer, cast: chromecast.cast };
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    expect(cast.transport).toBe('dlna');
    // The queue reached a file that only the Cast conversion takes.
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi' };
    const second = acceptConversion();
    await settle();
    expect(hostCast.castConnect).toHaveBeenCalledTimes(1);
    host.convertStart[1].answer.resolve(info('hls'));
    expect(await second).toBe(true);
    expect(cast.transport).toBe('cast');
  });

  it('a start made while the last session is still being let go waits for it', async () => {
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    // The menu allows another start the moment the session is no longer active.
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const second = acceptConversion();
    await settle();
    expect(host.convertStart).toHaveLength(1);
    release();
    await ending;
    await settle();
    host.convertStart[1].answer.resolve(info('ts', 30));
    expect(await second).toBe(true);
    // Nothing of the end reached the new session.
    expect(hostCast.transportDisconnect).toHaveBeenCalledTimes(1);
    expect(cast.active && session.currentDevice === renderer && session.conversion !== null).toBe(true);
  });

  it('a file changed while an earlier session is still being let go is not converted', async () => {
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const second = acceptConversion();
    await settle();
    // The player moves on while the start waits for the end of the last session.
    player.filePath = '/f/another.avi';
    release();
    await ending;
    expect(await second).toBe(false);
    expect(host.convertStart).toHaveLength(1);
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('a conversion accepted in place of a live session hands back to what was before that one', async () => {
    const both: TvDevice = { ...renderer, cast: chromecast.cast };
    player.paused = false;
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    // The session paused mpv; the replacement must not read that as the viewer's pause.
    player.paused = true;
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi' };
    const second = acceptConversion();
    await settle();
    host.convertStart[1].answer.resolve(info('hls'));
    expect(await second).toBe(true);
    expect(session.resumeUnpaused).toBe(true);
  });

  it('an offer is for the file it was made for, and a dropped one is said', async () => {
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi' };
    player.filePath = '/f/another.avi';
    expect(await acceptConversion()).toBe(false);
    expect(hostCast.castConvertStart).not.toHaveBeenCalled();
    expect(cast.offer).toBeNull();
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('an offer for another file is dropped before that file\'s dub is mentioned', async () => {
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi' };
    player.filePath = '/f/another.avi';
    player.audioTracks = [track(1, 'English'), { ...track(2, 'Dub'), external: true, selected: true } as unknown as Track];
    expect(await acceptConversion()).toBe(false);
    expect(cast.offer).toBeNull();
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('a file closed while an earlier session is still being let go is said too', async () => {
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const second = acceptConversion();
    await settle();
    player.filePath = null;
    release();
    await ending;
    expect(await second).toBe(false);
    expect(host.convertStart).toHaveLength(1);
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('a file changed while the session it replaces ends is not converted either', async () => {
    const both: TvDevice = { ...renderer, cast: chromecast.cast };
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    // The Cast conversion ends the DLNA session first; the player moves on while it ends.
    const moveOn = async () => {
      player.filePath = '/f/another.avi';
      return 0;
    };
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(moveOn);
    vi.mocked(hostCast.dlnaDisconnect).mockImplementationOnce(moveOn);
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi' };
    expect(await acceptConversion()).toBe(false);
    expect(player.filePath).toBe('/f/another.avi');
    expect(host.convertStart).toHaveLength(1);
    expect(hostCast.castConnect).not.toHaveBeenCalled();
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('a second poll does not start while the first still waits', async () => {
    vi.useFakeTimers();
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi' };
    const started = acceptConversion();
    await vi.advanceTimersByTimeAsync(0);
    host.convertStart[0].answer.resolve(info('hls'));
    await vi.advanceTimersByTimeAsync(0);
    expect(await started).toBe(true);
    const status = host.held<null>();
    vi.mocked(hostCast.transportStatus).mockClear();
    vi.mocked(hostCast.transportStatus).mockReturnValue(status.promise as never);
    await vi.advanceTimersByTimeAsync(2000);
    expect(hostCast.transportStatus).toHaveBeenCalledTimes(1);
    status.resolve(null);
  });
});

describe('a DLNA load the renderer refuses', () => {
  it('is told from a failure of our own by its form', () => {
    expect(dlnaRefusal('refused:set_uri:video/mp4:UPnP 714')).toEqual({ phase: 'set_uri', mime: 'video/mp4' });
    expect(dlnaRefusal('refused:play:video/mp2t:')).toEqual({ phase: 'play', mime: 'video/mp2t' });
    expect(dlnaRefusal('refused:other:video/mp4:x')).toBeNull();
    expect(dlnaRefusal('connection refused: timed out')).toBeNull();
  });

  it('takes the way of a failed start: the real reason, then the offer', async () => {
    vi.mocked(hostCast.dlnaLoad).mockRejectedValueOnce('refused:set_uri:video/x-msvideo:UPnP 714 Illegal MIME-type');
    expect(await castCurrentFile(renderer)).toBe(false);
    await settle();
    expect(cast.active).toBe(false);
    const record = lastCastSession();
    expect(record?.mime).toBe('video/x-msvideo');
    expect(record?.error).toBe('refused at set_uri');
    expect(record?.ending).toMatch(/could not open this file \(MPEG-4 in AVI\)/);
    expect(cast.offer).toMatchObject({ target: 'ts', path: '/f/film.avi' });
  });

  it('a subtitle reload the renderer refuses is written with the MIME that reload offered', async () => {
    expect(await castCurrentFile(renderer)).toBe(true);
    cast.state = 'playing';
    expect(lastCastSession()?.mime).toBe('video/x-msvideo');
    vi.mocked(hostCast.dlnaLoad).mockRejectedValueOnce('refused:play:video/avi:');
    await castSwitchSub({ ...track(3, 'English'), external: true, path: '/f/film.srt', codec: 'subrip' } as unknown as Track);
    await settle();
    expect(cast.active).toBe(false);
    const record = lastCastSession();
    expect(record?.mime).toBe('video/avi');
    expect(record?.error).toBe('refused at play');
  });

  it('a failure of our own is not a refusal and offers nothing', async () => {
    vi.mocked(hostCast.dlnaLoad).mockRejectedValueOnce('not connected');
    expect(await castCurrentFile(renderer)).toBe(false);
    await settle();
    expect(cast.active).toBe(false);
    expect(cast.offer).toBeNull();
  });
});

describe('tracks while the picture is converted', () => {
  async function converting(device: TvDevice, target: 'hls' | 'ts') {
    cast.offer = { device, reason: 'no', target, path: '/f/film.avi' };
    const started = acceptConversion();
    await settle();
    host.convertStart.at(-1)!.answer.resolve(info(target, target === 'ts' ? 30 : 28));
    expect(await started).toBe(true);
    cast.state = 'playing';
  }

  it('another sound track begins the conversion again with it, never a prepare of the original', async () => {
    await converting(chromecast, 'hls');
    session.castSrcPath = '/f/film.avi';
    player.audioTracks = [track(1, 'English'), track(2, 'Russian')];
    cast.time = 95;
    const switched = castSwitchAudio(player.audioTracks[1]);
    await settle();
    expect(hostCast.castPrepare).not.toHaveBeenCalled();
    expect(host.convertStart.at(-1)!.arg).toMatchObject({ target: 'hls', position: 95, audioIndex: 1 });
    host.convertStart.at(-1)!.answer.resolve(info('hls', 92));
    await switched;
    expect(cast.active).toBe(true);
  });

  it('a subtitle is not sent: the original file does not go to the television again', async () => {
    await converting(renderer, 'ts');
    await castSwitchSub({ ...track(3, 'English'), external: true, path: '/f/film.srt', codec: 'subrip' } as unknown as Track);
    expect(hostCast.dlnaLoad).not.toHaveBeenCalled();
  });

  it('a seek while a DLNA restart is still starting begins another, never a raw seek', async () => {
    await converting(renderer, 'ts');
    castSeek(200);
    await settle();
    castSeek(300);
    await settle();
    expect(hostCast.transportControl).not.toHaveBeenCalled();
    expect(host.convertStart.slice(-2).map((c) => c.arg.position)).toEqual([200, 300]);
  });

  it('a seek while the television is paused leaves it paused, through a second seek as well', async () => {
    await converting(renderer, 'ts');
    cast.state = 'paused';
    castSeek(200);
    await settle();
    // A second seek while the first restart still starts: it is still the viewer's pause.
    castSeek(300);
    await settle();
    host.convertStart.at(-1)!.answer.resolve(info('ts', 300));
    await settle();
    expect(hostCast.transportControl).toHaveBeenCalledWith('dlna', { action: 'pause', value: null });
    expect(cast.state).toBe('paused');
  });

  it('a pause pressed while a restart is being made is what the television does once it plays', async () => {
    await converting(renderer, 'ts');
    castSeek(200);
    await settle();
    // Nothing on the television to pause yet: the choice waits for the load.
    castTogglePause();
    expect(hostCast.transportControl).not.toHaveBeenCalled();
    host.convertStart.at(-1)!.answer.resolve(info('ts', 200));
    await settle();
    expect(hostCast.transportControl).toHaveBeenCalledWith('dlna', { action: 'pause', value: null });
    expect(cast.state).toBe('paused');
  });

  it('a dub from a separate file is refused at the start, and the offer stays', async () => {
    player.audioTracks = [track(1, 'English'), { ...track(2, 'Dub'), external: true, selected: true } as unknown as Track];
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    expect(await acceptConversion()).toBe(false);
    await settle();
    expect(host.convertStart).toHaveLength(0);
    expect(cast.offer).not.toBeNull();
    expect(cast.active).toBe(false);
  });

  it('a stop while the previous session is let go for the conversion is not overridden by it', async () => {
    await converting(chromecast, 'hls');
    // The conversion is accepted for the renderer: the Cast session ends first, slowly.
    const stopped = host.held<undefined>();
    vi.mocked(hostCast.castConvertStop).mockImplementationOnce(() => stopped.promise);
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi' };
    const accepted = acceptConversion();
    await settle();
    const starts = host.convertStart.length;
    // The viewer stops while it is being let go: that is the last word.
    const stop = endCast({ osd: '', resumeLocal: false });
    stopped.resolve(undefined);
    expect(await accepted).toBe(false);
    await stop;
    await settle();
    expect(host.convertStart).toHaveLength(starts);
    expect(cast.active).toBe(false);
  });

  it('a dub the conversion refused is not what a seek begins it again with', async () => {
    await converting(renderer, 'ts');
    // The dub is picked locally; the television keeps the film's own track.
    player.audioTracks = [track(1, 'English'), { ...track(2, 'Dub'), external: true, selected: true } as unknown as Track];
    castSeek(200);
    await settle();
    expect(host.convertStart.at(-1)!.arg).toMatchObject({ position: 200, audioIndex: 0 });
  });

  it('a dub picked from the menu is switched to locally, and the refusal is what stays on screen', async () => {
    await converting(renderer, 'ts');
    session.castSrcPath = '/f/film.avi';
    const dub = { ...track(2, 'Dub'), external: true } as unknown as Track;
    player.audioTracks = [track(1, 'English'), dub];
    selectTrack('audio', dub);
    await settle();
    expect(mpv.command).toHaveBeenCalledWith('set', ['aid', '2']);
    expect(osd()?.text).toBe(t('cast.convert_external_audio'));
    expect(host.convertStart).toHaveLength(1);
  });

  it('a pause pressed again while the first is on its way leaves it playing', async () => {
    await converting(renderer, 'ts');
    castSeek(200);
    await settle();
    castTogglePause();
    const pause = host.held<undefined>();
    vi.mocked(hostCast.transportControl).mockImplementationOnce(() => pause.promise);
    host.convertStart.at(-1)!.answer.resolve(info('ts', 200));
    await settle();
    // Pressed again before the television answered the pause.
    castTogglePause();
    pause.resolve(undefined);
    await settle();
    expect(hostCast.transportControl).toHaveBeenLastCalledWith('dlna', { action: 'play', value: null });
    expect(cast.state).not.toBe('paused');
  });

  it('a seek while it plays does not pause it', async () => {
    await converting(renderer, 'ts');
    castSeek(200);
    await settle();
    host.convertStart.at(-1)!.answer.resolve(info('ts', 200));
    await settle();
    expect(hostCast.transportControl).not.toHaveBeenCalled();
  });
});

describe('the queue onto the other transport of the same device', () => {
  // A key of its own: an earlier test leaves AVI refused by the renderer `d` for the run.
  const both: TvDevice = { ...renderer, key: 'b', cast: chromecast.cast };

  /// mpv on the next entry, paused by the session, as `castFollow` leaves it before the hand-over.
  function next(path: string, video: string) {
    player.filePath = path;
    player.timePos = 0;
    player.paused = true;
    props['video-format'] = video;
    vi.clearAllMocks();
  }

  it('from DLNA to a file that goes over Cast: the renderer is let go and Cast is connected', async () => {
    player.paused = false;
    expect(await castCurrentFile(both)).toBe(true);
    expect(cast.transport).toBe('dlna');
    next('/f/next.mp4', 'h264');
    expect(await castCurrentFile(both, { keepSession: true })).toBe(true);
    expect(hostCast.transportDisconnect).toHaveBeenCalledWith('dlna');
    expect(hostCast.castConnect).toHaveBeenCalledWith({ device: both.cast });
    expect(vi.mocked(hostCast.transportDisconnect).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(hostCast.castConnect).mock.invocationCallOrder[0],
    );
    expect(hostCast.castLoad).toHaveBeenCalledWith(expect.objectContaining({ path: '/f/next.mp4' }));
    expect(hostCast.dlnaLoad).not.toHaveBeenCalled();
    expect(cast.transport).toBe('cast');
    expect(cast.active).toBe(true);
    // What the end of the session resumes to was read when it began, not off the paused advance.
    expect(session.resumeUnpaused).toBe(true);
  });

  it('from Cast to a file that goes over DLNA: the receiver is let go and the renderer connected', async () => {
    player.filePath = '/f/film.mp4';
    props['video-format'] = 'h264';
    player.paused = false;
    expect(await castCurrentFile(both)).toBe(true);
    expect(cast.transport).toBe('cast');
    next('/f/next.avi', 'mpeg4');
    expect(await castCurrentFile(both, { keepSession: true })).toBe(true);
    expect(hostCast.transportDisconnect).toHaveBeenCalledWith('cast');
    expect(hostCast.dlnaConnect).toHaveBeenCalledWith({ device: both.dlna });
    expect(hostCast.dlnaLoad).toHaveBeenCalledWith(expect.objectContaining({ path: '/f/next.avi' }));
    expect(hostCast.castLoad).not.toHaveBeenCalled();
    expect(cast.transport).toBe('dlna');
    expect(session.resumeUnpaused).toBe(true);
  });

  it('a renderer without Cast keeps the file on the connection it has', async () => {
    expect(await castCurrentFile(renderer)).toBe(true);
    next('/f/next.mp4', 'h264');
    expect(await castCurrentFile(renderer, { keepSession: true })).toBe(true);
    expect(hostCast.transportDisconnect).not.toHaveBeenCalled();
    expect(hostCast.dlnaConnect).not.toHaveBeenCalled();
    expect(hostCast.castConnect).not.toHaveBeenCalled();
    expect(hostCast.dlnaLoad).toHaveBeenCalledWith(expect.objectContaining({ path: '/f/next.mp4' }));
    expect(cast.transport).toBe('dlna');
  });

  it('a Cast connect that fails on the way ends the session with its reason', async () => {
    expect(await castCurrentFile(both)).toBe(true);
    next('/f/next.mp4', 'h264');
    vi.mocked(hostCast.castConnect).mockRejectedValueOnce('timed out');
    expect(await castCurrentFile(both, { keepSession: true })).toBe(false);
    expect(cast.active).toBe(false);
    expect(hostCast.castLoad).not.toHaveBeenCalled();
    expect(lastCastSession()?.ending).toMatch(/./);
  });
});
