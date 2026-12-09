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
  castServeTorrent: vi.fn(async () => 'http://127.0.0.9:1/stream'),
  dlnaLoadUrl: vi.fn(async () => 'video/x-matroska'),
}));

vi.mock('$host/torrents', async (orig) => ({
  ...(await orig<typeof import('$host/torrents')>()),
  torrentLocalPath: vi.fn(async () => null),
  torrentFolder: vi.fn(async () => null),
  torrentStatus: vi.fn(async () => ({ file_done: 100, file_size: 100 })),
}));

import * as hostCast from '$host/cast';
import * as hostTorrents from '$host/torrents';
import * as mpv from '$host/mpv';

import { setLocale, t } from '../i18n.svelte';
import { osd } from '../osd.svelte';
import { player, type Track } from '../player.svelte';
import { playlist } from '../playlist.svelte';
import { selectTrack } from '../tracks.svelte';
import { history } from '../history.svelte';
import { dlnaRefusal, dlnaRefused, refusedKey } from './devices';
import { lastCastSession } from './record';
import { castSeek, castTogglePause } from './controls';
import { endCast } from './handback';
import { acceptConversion, castCurrentFile, castFollow, restartConversion } from './session';
import { forgetConversions, loadAllowances, type ConvertSignature } from './convert-memory';
import { cast, castPrivacy, session, type TvDevice } from './state.svelte';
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

/// What made an offer necessary; these tests are about the session, not about remembering it.
const SIGNATURE = { why: 'codec', codec: 'mpeg4', container: '', target: 'hls', size: 'sd' } as const;

function track(id: number, label: string): Track {
  return { id, label, selected: false } as unknown as Track;
}

beforeEach(async () => {
  setLocale('en');
  props = { 'video-format': 'mpeg4', 'video-params/w': '704', 'video-params/h': '400', 'video-params/gamma': 'bt.1886', 'video-params/pixelformat': 'yuv420p' };
  host.convertStart.length = 0;
  player.audioTracks = [];
  player.pictureTracks = 1;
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
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    expect(host.convertStart).toHaveLength(1);
    // A second yes on the same device, while the first is still encoding its first segment.
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    expect(cast.transport).toBe('dlna');
    // The queue reached a file that only the Cast conversion takes.
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const second = acceptConversion();
    await settle();
    expect(hostCast.castConnect).toHaveBeenCalledTimes(1);
    host.convertStart[1].answer.resolve(info('hls'));
    expect(await second).toBe(true);
    expect(cast.transport).toBe('cast');
  });

  it('a start made while the last session is still being let go waits for it', async () => {
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    // The menu allows another start the moment the session is no longer active.
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    // The session paused mpv; the replacement must not read that as the viewer's pause.
    player.paused = true;
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const second = acceptConversion();
    await settle();
    host.convertStart[1].answer.resolve(info('hls'));
    expect(await second).toBe(true);
    expect(session.resumeUnpaused).toBe(true);
  });

  it('an offer is for the file it was made for, and a dropped one is said', async () => {
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    player.filePath = '/f/another.avi';
    expect(await acceptConversion()).toBe(false);
    expect(hostCast.castConvertStart).not.toHaveBeenCalled();
    expect(cast.offer).toBeNull();
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('an offer for another file is dropped before that file\'s dub is mentioned', async () => {
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    player.filePath = '/f/another.avi';
    player.audioTracks = [track(1, 'English'), { ...track(2, 'Dub'), external: true, selected: true } as unknown as Track];
    expect(await acceptConversion()).toBe(false);
    expect(cast.offer).toBeNull();
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('a file closed while an earlier session is still being let go is said too', async () => {
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    expect(await acceptConversion()).toBe(false);
    expect(player.filePath).toBe('/f/another.avi');
    expect(host.convertStart).toHaveLength(1);
    expect(hostCast.castConnect).not.toHaveBeenCalled();
    expect(osd()?.text).toBe('That file is no longer open, so nothing is converted');
  });

  it('a second poll does not start while the first still waits', async () => {
    vi.useFakeTimers();
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device, reason: 'no', target, path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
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
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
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
    expect(lastCastSession()?.ending).toBe(t('cast.err_unreachable'));
  });
});

describe('what reaches the television belongs to the file being cast', () => {
  afterEach(() => {
    history.prefs = { enabled: true, excluded: [] };
    player.mediaTitle = null;
    player.filename = null;
  });

  /// The player on `path`, called `title`, as mpv describes a file that has opened.
  function on(path: string, title: string) {
    player.filePath = path;
    player.filename = path.split('/').pop()!;
    player.mediaTitle = title;
    player.mediaTitleOf = path;
  }

  it('a title still mirrored from the private file before is not the next file\'s', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    on('/private/secret.avi', 'Secret');
    // mpv is on the public file; its own title has not arrived yet.
    player.filePath = '/f/film.avi';
    player.filename = 'film.avi';
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const started = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('hls'));
    await started;
    expect(JSON.stringify(vi.mocked(hostCast.castLoadConverted).mock.calls)).not.toContain('Secret');
    expect(hostCast.castLoadConverted).toHaveBeenCalledWith(expect.objectContaining({ title: 'film' }));
  });

  it('a private file the player reaches while a conversion is made does not lend it its title', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    on('/f/film.avi', 'The film');
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const started = acceptConversion();
    await settle();
    // A skip that was already on its way lands while the first segment is encoded.
    on('/private/secret.avi', 'Secret');
    host.convertStart[0].answer.resolve(info('hls'));
    await started;
    const sent = JSON.stringify(vi.mocked(hostCast.castLoadConverted).mock.calls);
    expect(sent).not.toContain('Secret');
    expect(hostCast.castLoadConverted).toHaveBeenCalledWith(expect.objectContaining({ title: 'The film', hidden: false }));
  });

  it('nor does it over DLNA, and a reload in the session says the title it began with', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    on('/f/film.avi', 'The film');
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const started = acceptConversion();
    await settle();
    on('/private/secret.avi', 'Secret');
    host.convertStart[0].answer.resolve(info('ts', 30));
    await started;
    expect(hostCast.dlnaLoadConverted).toHaveBeenCalledWith(expect.objectContaining({ title: 'The film' }));
    expect(session.castTitle).toBe('The film');
  });

  it('a private file sends no title at all', async () => {
    history.prefs = { enabled: true, excluded: ['/f'] };
    on('/f/film.avi', 'The film');
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const started = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('hls'));
    await started;
    expect(hostCast.castLoadConverted).toHaveBeenCalledWith(expect.objectContaining({ title: null, hidden: true }));
  });
});

describe('a sound track switched while the television plays a prepared copy', () => {
  it('a session replaced while the copy is made gets nothing of it, nor its title', async () => {
    history.prefs = { enabled: true, excluded: [] };
    player.filePath = '/f/film.mkv';
    player.filename = 'film.mkv';
    player.mediaTitle = 'The film';
    player.mediaTitleOf = '/f/film.mkv';
    props['video-format'] = 'h264';
    expect(await castCurrentFile(chromecast)).toBe(true);
    expect(session.castTitle).toBe('The film');
    session.castSrcPath = '/f/film.mkv';
    player.audioTracks = [track(1, 'English'), track(2, 'Russian')];
    let made!: (path: string) => void;
    vi.mocked(hostCast.castPrepare).mockImplementationOnce(() => new Promise((r) => (made = r)));
    const switched = castSwitchAudio(player.audioTracks[1]);
    await settle();
    // Another film is cast while the copy of the first is still being made.
    await endCast({ osd: '', resumeLocal: false });
    player.filePath = '/f/other.mp4';
    player.mediaTitle = 'Another film';
    props['video-format'] = 'h264';
    expect(await castCurrentFile(chromecast)).toBe(true);
    vi.mocked(hostCast.castLoad).mockClear();
    made('/c/film-russian.mp4');
    await switched;
    expect(hostCast.castLoad).not.toHaveBeenCalled();
    player.mediaTitle = null;
    player.filename = null;
  });

  it('a private MP4 copy finished for a session that already ended is let go', async () => {
    history.prefs = { enabled: true, excluded: ['/f'] };
    player.filePath = '/f/film.mkv';
    player.filename = 'film.mkv';
    props['video-format'] = 'h264';
    expect(await castCurrentFile(chromecast)).toBe(true);
    session.castSrcPath = '/f/film.mkv';
    session.sessionHls = null;
    player.audioTracks = [track(1, 'English'), track(2, 'Russian')];
    let made!: (path: string) => void;
    vi.mocked(hostCast.castPrepare).mockImplementationOnce(() => new Promise((r) => (made = r)));
    vi.mocked(hostCast.castForgetPrepared).mockClear();
    const switched = castSwitchAudio(player.audioTracks[1]);
    await settle();
    await endCast({ osd: '', resumeLocal: false });
    made('/c/film-russian.mp4');
    await switched;
    expect(hostCast.castForgetPrepared).toHaveBeenCalledWith({ path: '/c/film-russian.mp4' });
    player.filename = null;
  });

  it('a private MP4 copy is let go when an HLS session replaces this one during its load', async () => {
    history.prefs = { enabled: true, excluded: ['/f'] };
    player.filePath = '/f/film.mkv';
    player.filename = 'film.mkv';
    props['video-format'] = 'h264';
    expect(await castCurrentFile(chromecast)).toBe(true);
    session.castSrcPath = '/f/film.mkv';
    session.sessionHls = null;
    player.audioTracks = [track(1, 'English'), track(2, 'Russian')];
    vi.mocked(hostCast.castPrepare).mockResolvedValueOnce('/c/film-russian.mp4');
    let loaded!: () => void;
    vi.mocked(hostCast.castLoad).mockImplementationOnce(() => new Promise<void>((r) => (loaded = () => r())));
    vi.mocked(hostCast.castForgetPrepared).mockClear();
    const switched = castSwitchAudio(player.audioTracks[1]);
    await settle();
    // The replacing session streams HLS.
    session.attempt += 1;
    session.sessionHls = 'ts';
    loaded();
    await switched;
    expect(hostCast.castForgetPrepared).toHaveBeenCalledWith({ path: '/c/film-russian.mp4' });
    session.sessionHls = null;
    player.filename = null;
  });
});

describe('the queue handing the next file to a live session', () => {
  const entry = { index: 1, path: '/f/next.avi', title: 'Next' } as unknown as Parameters<typeof castFollow>[0];

  async function casting() {
    expect(await castCurrentFile(renderer)).toBe(true);
    vi.clearAllMocks();
  }

  it('a disconnect while mpv opens the next file does not start the television again', async () => {
    await casting();
    const following = castFollow(entry);
    await settle();
    await endCast({ osd: t('cast.stopped'), resumeLocal: false });
    // mpv lands on the next file only now.
    player.filePath = '/f/next.avi';
    player.tracksOf = '/f/next.avi';
    expect(await following).toBe(false);
    expect(hostCast.dlnaLoad).not.toHaveBeenCalled();
    expect(hostCast.dlnaConnect).not.toHaveBeenCalled();
    expect(cast.active).toBe(false);
  });

  it('counts overlapping moves, so the first one ending does not end what Now Playing waits for', async () => {
    await casting();
    const other = { index: 2, path: '/f/third.avi', title: 'Third' } as unknown as Parameters<typeof castFollow>[0];
    // mpv takes its time switching to the second entry: that move is still opening it when the
    // first one has finished.
    const opening = host.held<void>();
    vi.mocked(mpv.command).mockImplementation(async (name, args) =>
      name === 'playlist-play-index' && String(args?.[0]) === '2' ? opening.promise : undefined,
    );
    try {
      vi.useFakeTimers();
      const first = castFollow(entry);
      await vi.advanceTimersByTimeAsync(100);
      const second = castFollow(other);
      await vi.advanceTimersByTimeAsync(100);
      expect(cast.following).toBe(2);
      // The first one's file arrives and is handed to the television; the second is still opening.
      player.filePath = '/f/next.avi';
      player.tracksOf = '/f/next.avi';
      await vi.advanceTimersByTimeAsync(200);
      expect(await first).toBe(true);
      expect(cast.following).toBe(1);
      expect(castPrivacy().unknown).toBe(true);
      // The second gets its file opened — by then superseded by the first's start, it ends.
      opening.resolve(undefined);
      await second;
      expect(cast.following).toBe(0);
      expect(castPrivacy().unknown).toBe(false);
    } finally {
      vi.mocked(mpv.command).mockImplementation(async () => undefined);
    }
  });

  it('a next file whose tracks never arrive is not handed over with the previous one\'s', async () => {
    await casting();
    vi.useFakeTimers();
    const following = castFollow(entry);
    await vi.advanceTimersByTimeAsync(100);
    // Path and duration arrive; the track list still describes the previous file.
    player.filePath = '/f/next.avi';
    player.tracksOf = '/f/film.avi';
    await vi.advanceTimersByTimeAsync(9000);
    expect(await following).toBe(false);
    expect(hostCast.dlnaLoad).not.toHaveBeenCalled();
    expect(cast.active).toBe(false);
    expect(lastCastSession()?.ending).toBe(t('cast.follow_timeout'));
  });
});

describe('the end of a converted episode', () => {
  afterEach(() => {
    playlist.entries = [];
    player.playlistPos = 0;
  });

  it('a next episode the conversion refuses ends the session once, with its own reason', async () => {
    const film = { index: 0, path: '/f/film.avi', title: 'Film' };
    const next = { index: 1, path: '/f/next.avi', title: 'Next' };
    playlist.entries = [film, next] as unknown as typeof playlist.entries;
    player.playlistPos = 0;
    playlist.autoAdvance = true;
    vi.useFakeTimers();
    cast.offer = { device: chromecast, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    const started = acceptConversion();
    await vi.advanceTimersByTimeAsync(10);
    host.convertStart[0].answer.resolve(info('hls'));
    expect(await started).toBe(true);
    vi.mocked(hostCast.transportStatus).mockResolvedValue({ state: 'ended', time: 600, duration: 600, volume: 1, muted: false, volume_known: true, volume_fixed: false, error: null, fetches: 3 });
    await vi.advanceTimersByTimeAsync(600);
    // mpv opens the next episode, with a dub from a separate file selected.
    player.filePath = '/f/next.avi';
    player.playlistPos = 1;
    player.audioTracks = [track(1, 'English'), { ...track(2, 'Dub'), external: true, selected: true } as unknown as Track];
    player.tracksOf = '/f/next.avi';
    await vi.advanceTimersByTimeAsync(2000);
    vi.mocked(hostCast.transportStatus).mockReset();
    expect(cast.active).toBe(false);
    expect(lastCastSession()?.ending).toBe(t('cast.convert_external_audio'));
  });
});

describe('the end of a session and the file open meanwhile', () => {
  it('a file opened while the session ends is not sought to its place nor unpaused', async () => {
    player.paused = false;
    expect(await castCurrentFile(renderer)).toBe(true);
    player.filename = 'film.avi';
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(120))));
    vi.mocked(mpv.command).mockClear();
    vi.mocked(mpv.setProperty).mockClear();
    const ending = endCast({ osd: '', resumeLocal: true });
    await settle();
    // Another file is opened while the renderer is let go.
    player.filePath = '/f/another.mp4';
    release();
    await ending;
    player.filename = null;
    expect(mpv.command).not.toHaveBeenCalledWith('seek', expect.anything());
    expect(mpv.setProperty).not.toHaveBeenCalledWith('pause', false);
  });
});

describe('the queue onto a file of another kind', () => {
  it('a file to be converted, reached from a direct session, ends that session before the offer', async () => {
    const tv: TvDevice = { ...chromecast, key: 'q' };
    player.filePath = '/f/film.mp4';
    props['video-format'] = 'h264';
    expect(await castCurrentFile(tv)).toBe(true);
    player.filePath = '/f/next.avi';
    player.paused = true;
    props['video-format'] = 'mpeg4';
    vi.mocked(mpv.command).mockClear();
    expect(await castCurrentFile(tv, { keepSession: true })).toBe(false);
    expect(cast.active).toBe(false);
    expect(hostCast.transportDisconnect).toHaveBeenCalled();
    expect(cast.offer?.path).toBe('/f/next.avi');
    // The file open here stays where it is: not sought to the previous one's place.
    expect(mpv.command).not.toHaveBeenCalledWith('seek', expect.anything());
  });

  it('repeat-all on one entry hands the same file over again', async () => {
    expect(await castCurrentFile(renderer)).toBe(true);
    player.tracksOf = '/f/film.avi';
    vi.mocked(hostCast.dlnaLoad).mockClear();
    const again = { index: 0, path: '/f/film.avi', title: 'Film' } as unknown as Parameters<typeof castFollow>[0];
    expect(await castFollow(again)).toBe(true);
    expect(hostCast.dlnaLoad).toHaveBeenCalledWith(expect.objectContaining({ path: '/f/film.avi' }));
  });
});

describe('a conversion begun in place of something else', () => {
  it('a connect that fails after a live session was ended for it hands the film back playing', async () => {
    const both: TvDevice = { ...renderer, key: 'h', cast: chromecast.cast };
    player.paused = false;
    cast.offer = { device: both, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 30));
    expect(await first).toBe(true);
    player.paused = true;
    vi.mocked(mpv.setProperty).mockClear();
    vi.mocked(hostCast.castConnect).mockRejectedValueOnce('timed out');
    cast.offer = { device: both, reason: 'no', target: 'hls', path: '/f/film.avi', signature: SIGNATURE };
    expect(await acceptConversion()).toBe(false);
    expect(cast.active).toBe(false);
    expect(mpv.setProperty).toHaveBeenCalledWith('pause', false);
  });

  it('an end while a DLNA restart is loaded hands back on the clock of the stream still playing', async () => {
    cast.offer = { device: renderer, reason: 'no', target: 'ts', path: '/f/film.avi', signature: SIGNATURE };
    const first = acceptConversion();
    await settle();
    host.convertStart[0].answer.resolve(info('ts', 100));
    expect(await first).toBe(true);
    let load!: (mime: string) => void;
    vi.mocked(hostCast.dlnaLoadConverted).mockImplementationOnce(() => new Promise((r) => (load = r)));
    const restarted = restartConversion(300);
    await settle();
    host.convertStart[1].answer.resolve(info('ts', 300));
    await settle();
    // The renderer has not taken the new stream: it reports 20 s into the one that began at 100.
    vi.mocked(hostCast.transportDisconnect).mockResolvedValueOnce(20);
    vi.mocked(mpv.command).mockClear();
    player.filename = 'film.avi';
    await endCast({ osd: '', resumeLocal: true });
    player.filename = null;
    load('video/mp2t');
    expect(await restarted).toBe(false);
    expect(mpv.command).toHaveBeenCalledWith('seek', [120, 'absolute']);
  });
});

describe('a torrent still downloading, cast as a stream', () => {
  const hash = 'a'.repeat(40);
  const tv: TvDevice = { ...renderer, key: 's', dlna: { ...renderer.dlna!, mimes: ['video/x-matroska'] } };

  afterEach(() => {
    history.prefs = { enabled: true, excluded: [] };
  });

  it('is private by the folder its download lies in, which the URL mpv holds does not name', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    player.filePath = `http://127.0.0.1:3030/t/${hash}/0/film.mkv`;
    vi.mocked(hostTorrents.torrentLocalPath).mockResolvedValueOnce({ path: '/private/dl/film.mkv', complete: false });
    expect(await castCurrentFile(tv)).toBe(true);
    // Served through the torrent server, never from the file the pieces are still written to.
    expect(hostCast.castServeTorrent).toHaveBeenCalledWith(expect.objectContaining({ infoHash: hash, hidden: true }));
    expect(hostCast.dlnaLoadUrl).toHaveBeenCalledWith(expect.objectContaining({ title: null }));
    expect(session.castSrcPath).toBeNull();
    expect(session.castDiskPath).toBe('/private/dl/film.mkv');
    await endCast({ osd: '', resumeLocal: false });
    expect(session.castDiskPath).toBeNull();
  });

  it('a public download keeps its title', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    player.filePath = `http://127.0.0.1:3030/t/${hash}/0/film.mkv`;
    vi.mocked(hostTorrents.torrentLocalPath).mockResolvedValueOnce({ path: '/dl/film.mkv', complete: false });
    expect(await castCurrentFile(tv)).toBe(true);
    expect(hostCast.castServeTorrent).toHaveBeenCalledWith(expect.objectContaining({ hidden: false }));
  });

  // The file is not on disk yet (`torrentLocalPath` answers null), but where it will be written is
  // known: the torrent's folder decides.
  it('a file not on disk yet, in an excluded folder, is private', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    player.filePath = `http://127.0.0.1:3030/t/${hash}/0/film.mkv`;
    vi.mocked(hostTorrents.torrentFolder).mockResolvedValueOnce(`/private/dl/${hash}`);
    expect(await castCurrentFile(tv)).toBe(true);
    expect(hostTorrents.torrentFolder).toHaveBeenCalledWith({ infoHash: hash });
    expect(hostCast.castServeTorrent).toHaveBeenCalledWith(expect.objectContaining({ hidden: true }));
    expect(hostCast.dlnaLoadUrl).toHaveBeenCalledWith(expect.objectContaining({ title: null }));
    expect(session.castTitle).toBeNull();
    expect(castPrivacy().paths).toContain(`/private/dl/${hash}`);
  });

  it('a file not on disk yet, in a public folder, keeps its title', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    player.filePath = `http://127.0.0.1:3030/t/${hash}/0/film.mkv`;
    vi.mocked(hostTorrents.torrentFolder).mockResolvedValueOnce(`/dl/${hash}`);
    expect(await castCurrentFile(tv)).toBe(true);
    expect(hostCast.castServeTorrent).toHaveBeenCalledWith(expect.objectContaining({ hidden: false }));
    expect(hostCast.dlnaLoadUrl).toHaveBeenCalledWith(expect.objectContaining({ title: expect.any(String) }));
    expect(castPrivacy().unknown).toBe(false);
  });

  it('a folder with an excluded folder inside it is not known to be public, and is private', async () => {
    history.prefs = { enabled: true, excluded: [`/dl/${hash}/private`] };
    player.filePath = `http://127.0.0.1:3030/t/${hash}/0/film.mkv`;
    vi.mocked(hostTorrents.torrentFolder).mockResolvedValueOnce(`/dl/${hash}`);
    expect(await castCurrentFile(tv)).toBe(true);
    expect(hostCast.castServeTorrent).toHaveBeenCalledWith(expect.objectContaining({ hidden: true }));
    expect(hostCast.dlnaLoadUrl).toHaveBeenCalledWith(expect.objectContaining({ title: null }));
    expect(castPrivacy().unknown).toBe(true);
    await endCast({ osd: '', resumeLocal: false });
  });

  it('a folder that cannot be learned at all is private, and Now Playing names nothing', async () => {
    history.prefs = { enabled: true, excluded: ['/private'] };
    player.filePath = `http://127.0.0.1:3030/t/${hash}/0/film.mkv`;
    vi.mocked(hostTorrents.torrentLocalPath).mockRejectedValueOnce('session gone');
    vi.mocked(hostTorrents.torrentFolder).mockRejectedValueOnce('cannot read the roots');
    expect(await castCurrentFile(tv)).toBe(true);
    expect(hostCast.castServeTorrent).toHaveBeenCalledWith(expect.objectContaining({ hidden: true }));
    expect(hostCast.dlnaLoadUrl).toHaveBeenCalledWith(expect.objectContaining({ title: null }));
    expect(castPrivacy().unknown).toBe(true);
    await endCast({ osd: '', resumeLocal: false });
    expect(castPrivacy().unknown).toBe(false);
  });
});

describe('the end of a session and the television still attached', () => {
  it('stays closing until the transport is let go, after the window stops being a remote', async () => {
    expect(await castCurrentFile(renderer)).toBe(true);
    let release!: () => void;
    vi.mocked(hostCast.transportDisconnect).mockImplementationOnce(() => new Promise((r) => (release = () => r(0))));
    const ending = endCast({ osd: '', resumeLocal: false });
    await settle();
    expect(cast.active).toBe(false);
    expect(cast.closing).toBe(1);
    // What the session resolved is still there for the veil to ask.
    expect(session.castSrcPath).toBe('/f/film.avi');
    release();
    await ending;
    expect(cast.closing).toBe(0);
    expect(session.castSrcPath).toBeNull();
  });

  it('is lowered even when the disconnect fails', async () => {
    expect(await castCurrentFile(renderer)).toBe(true);
    vi.mocked(hostCast.transportDisconnect).mockRejectedValueOnce(new Error('gone'));
    await endCast({ osd: '', resumeLocal: false });
    expect(cast.closing).toBe(0);
  });
});

describe('a remembered "convert without asking"', () => {
  beforeEach(() => forgetConversions());
  afterEach(() => forgetConversions());

  it('asks at the first episode, remembers a yes given with the switch, and converts the next one without asking', async () => {
    player.filePath = '/f/show-e01.avi';
    expect(await castCurrentFile(chromecast)).toBe(false);
    expect(cast.offer?.signature).toEqual({ why: 'codec', codec: 'mpeg4', container: '', target: 'hls', size: 'sd' });
    void acceptConversion('kind');
    await settle();
    expect(host.convertStart).toHaveLength(1);
    // Nothing about the file is kept.
    expect(JSON.stringify(loadAllowances())).not.toContain('show');
    await endCast({ osd: '', resumeLocal: false });

    player.filePath = '/f/show-e02.avi';
    void castCurrentFile(chromecast);
    await settle();
    expect(cast.offer).toBeNull();
    expect(host.convertStart).toHaveLength(2);
    expect(host.convertStart[1].arg.path).toBe('/f/show-e02.avi');
    expect(osd()?.text).toBe(t('cast.converting_remembered'));
  });

  it('a yes without the switch, and a no, are not remembered', async () => {
    expect(await castCurrentFile(chromecast)).toBe(false);
    void acceptConversion(null);
    await settle();
    expect(loadAllowances()).toEqual([]);
    await endCast({ osd: '', resumeLocal: false });
    expect(await castCurrentFile(chromecast)).toBe(false);
    expect(cast.offer).not.toBeNull();
  });

  it('a yes for every file on the television converts a larger picture and another codec without asking', async () => {
    expect(await castCurrentFile(chromecast)).toBe(false);
    void acceptConversion('device');
    await settle();
    await endCast({ osd: '', resumeLocal: false });
    props['video-params/w'] = '1920';
    props['video-params/h'] = '1080';
    void castCurrentFile(chromecast);
    await settle();
    expect(cast.offer).toBeNull();
    expect(host.convertStart).toHaveLength(2);
    expect(osd()?.text).toBe(t('cast.converting_remembered'));
  });

  it('asks again for a larger picture', async () => {
    expect(await castCurrentFile(chromecast)).toBe(false);
    void acceptConversion('kind');
    await settle();
    await endCast({ osd: '', resumeLocal: false });
    props['video-params/w'] = '1920';
    props['video-params/h'] = '1080';
    expect(await castCurrentFile(chromecast)).toBe(false);
    expect(cast.offer?.signature.size).toBe('fhd');
    expect(host.convertStart).toHaveLength(1);
  });

  /// A session converting the first episode, begun from a yes in the dialog or, when `remembered`,
  /// from one given before with "don't ask again" and no question now; then the next episode, open.
  async function converting(tv: TvDevice, opts: { remembered: boolean; why?: 'codec' | 'refused' }) {
    player.filePath = '/f/show-e01.avi';
    const target = convertTargetOf(tv);
    const why = opts.why ?? (target === 'hls' ? 'codec' : 'refused');
    const signature: ConvertSignature = why === 'codec' ? { ...SIGNATURE, target } : { why: 'refused', codec: 'mpeg4', container: 'avi', target, size: 'sd' };
    if (opts.remembered) {
      cast.offer = { device: tv, reason: 'no', target, path: '/f/show-e01.avi', signature };
      void acceptConversion('kind');
      await settle();
      host.convertStart[0].answer.resolve(info(convertTargetOf(tv)));
      await settle();
      await endCast({ osd: '', resumeLocal: false });
      host.convertStart.length = 0;
      expect(castCurrentFile(tv)).toBeInstanceOf(Promise);
    } else {
      cast.offer = { device: tv, reason: 'no', target, path: '/f/show-e01.avi', signature };
      expect(acceptConversion(null)).toBeInstanceOf(Promise);
    }
    await settle();
    expect(cast.offer).toBeNull();
    host.convertStart[0].answer.resolve(info(convertTargetOf(tv)));
    await settle();
    expect(session.conversion).not.toBeNull();
    expect(session.convertRemembered).toBe(opts.remembered);
    player.filePath = '/f/show-e02.avi';
    player.paused = true;
  }
  const convertTargetOf = (tv: TvDevice): 'hls' | 'ts' => (tv.cast ? 'hls' : 'ts');
  const larger = () => {
    props['video-params/w'] = '1920';
    props['video-params/h'] = '1080';
  };

  it('a session begun from a remembered answer carries on to the next file of the same kind', async () => {
    await converting(chromecast, { remembered: true });
    void castCurrentFile(chromecast, { keepSession: true });
    await settle();
    expect(cast.offer).toBeNull();
    expect(host.convertStart).toHaveLength(2);
    expect(host.convertStart[1].arg.path).toBe('/f/show-e02.avi');
  });

  it('a session begun from a remembered answer asks again for a larger next file', async () => {
    await converting(chromecast, { remembered: true });
    larger();
    expect(await castCurrentFile(chromecast, { keepSession: true })).toBe(false);
    expect(host.convertStart).toHaveLength(1);
    expect(cast.active).toBe(false);
    expect(cast.offer).toMatchObject({ path: '/f/show-e02.avi', signature: { size: 'fhd' } });
  });

  it('…and for another codec', async () => {
    await converting(chromecast, { remembered: true });
    props['video-format'] = 'vc1';
    expect(await castCurrentFile(chromecast, { keepSession: true })).toBe(false);
    expect(host.convertStart).toHaveLength(1);
    expect(cast.offer?.signature.codec).toBe('vc1');
  });

  it('a DLNA session begun from a remembered answer asks again for a larger next file', async () => {
    const tv: TvDevice = { ...renderer, key: 'rm' };
    dlnaRefused.add(refusedKey(tv, 'avi'));
    await converting(tv, { remembered: true });
    larger();
    expect(await castCurrentFile(tv, { keepSession: true })).toBe(false);
    expect(host.convertStart).toHaveLength(1);
    expect(cast.active).toBe(false);
    expect(cast.offer).toMatchObject({ target: 'ts', path: '/f/show-e02.avi', signature: { why: 'refused', size: 'fhd' } });
  });

  it('a television with both transports honours a yes for its renderer’s refusal over Cast, start and queue', async () => {
    const tv: TvDevice = { ...renderer, key: 'bf', cast: chromecast.cast };
    dlnaRefused.add(refusedKey(tv, 'avi'));
    // The start inside `converting` goes over Cast (the renderer refused AVI) under the `refused` yes.
    await converting(tv, { remembered: true, why: 'refused' });
    void castCurrentFile(tv, { keepSession: true });
    await settle();
    expect(cast.offer).toBeNull();
    expect(host.convertStart).toHaveLength(2);
    expect(host.convertStart[1].arg.path).toBe('/f/show-e02.avi');
  });

  it('…and that yes still names its container: the same codec in another one asks', async () => {
    const tv: TvDevice = { ...renderer, key: 'bg', cast: chromecast.cast };
    dlnaRefused.add(refusedKey(tv, 'avi'));
    await converting(tv, { remembered: true, why: 'refused' });
    player.filePath = '/f/show-e02.mkv';
    expect(await castCurrentFile(tv, { keepSession: true })).toBe(false);
    expect(host.convertStart).toHaveLength(1);
    expect(cast.offer).toMatchObject({ path: '/f/show-e02.mkv', signature: { why: 'codec' } });
  });

  it('a file whose size mpv does not give is asked about, under any remembered yes, and not remembered', async () => {
    expect(await castCurrentFile(chromecast)).toBe(false);
    void acceptConversion('kind');
    await settle();
    await endCast({ osd: '', resumeLocal: false });
    delete props['video-params/w'];
    delete props['video-params/h'];
    expect(await castCurrentFile(chromecast)).toBe(false);
    expect(cast.offer?.signature.size).toBeNull();
    expect(host.convertStart).toHaveLength(1);
    forgetConversions();
    void acceptConversion('kind');
    await settle();
    expect(host.convertStart).toHaveLength(2);
    expect(loadAllowances()).toEqual([]);
  });

  it('a seek before a remembered DLNA conversion has started keeps what began it', async () => {
    const tv: TvDevice = { ...renderer, key: 'rs' };
    cast.offer = { device: tv, reason: 'no', target: 'ts', path: '/f/film.avi', signature: { why: 'refused', codec: 'mpeg4', container: 'avi', target: 'ts', size: 'sd' } };
    void acceptConversion(null, true);
    await settle();
    expect(host.convertStart).toHaveLength(1);
    // The encoder has not answered, and the seek is already exposed: the origin is set by now.
    expect(session.convertSeek).not.toBeNull();
    expect(session.convertRemembered).toBe(true);
    session.convertSeek?.(100);
    await settle();
    expect(host.convertStart).toHaveLength(2);
    host.convertStart[1].answer.resolve(info('ts', 100));
    await settle();
    expect(session.conversion).not.toBeNull();
    expect(session.convertRemembered).toBe(true);
  });

  it('a seek that lands once mpv is on the next queue item begins nothing: the queue decides that file', async () => {
    const tv: TvDevice = { ...renderer, key: 'nx' };
    dlnaRefused.add(refusedKey(tv, 'avi'));
    await converting(tv, { remembered: true });
    expect(session.convertSeek).not.toBeNull();
    // mpv opened the next episode (`converting` leaves it there); the queue has not checked it yet.
    expect(player.filePath).toBe('/f/show-e02.avi');
    session.convertSeek?.(100);
    expect(await restartConversion(100)).toBe(false);
    await settle();
    expect(host.convertStart).toHaveLength(1);
    expect(session.convertRemembered).toBe(true);
  });

  it('…nor while the queue is moving the session, even on the same file', async () => {
    const tv: TvDevice = { ...renderer, key: 'ny' };
    dlnaRefused.add(refusedKey(tv, 'avi'));
    await converting(tv, { remembered: false });
    player.filePath = '/f/show-e01.avi';
    session.advancing = true;
    try {
      session.convertSeek?.(100);
      expect(await restartConversion(100)).toBe(false);
      await settle();
      expect(host.convertStart).toHaveLength(1);
    } finally {
      session.advancing = false;
    }
    // Back on its own file with the queue still: a seek begins the conversion again there.
    session.convertSeek?.(100);
    await settle();
    expect(host.convertStart).toHaveLength(2);
    expect(host.convertStart[1].arg).toMatchObject({ path: '/f/show-e01.avi', position: 100 });
  });

  it('a file with several pictures is asked about under any remembered yes, and not remembered', async () => {
    const tv: TvDevice = { ...renderer, key: 'mv' };
    dlnaRefused.add(refusedKey(tv, 'avi'));
    await converting(tv, { remembered: true });
    // The next episode carries two video tracks: the encode may take the other, larger one.
    player.tracksOf = player.filePath;
    player.pictureTracks = 2;
    try {
      expect(await castCurrentFile(tv, { keepSession: true })).toBe(false);
      expect(host.convertStart).toHaveLength(1);
      expect(cast.offer?.signature.size).toBeNull();
    } finally {
      player.tracksOf = null;
    }
  });

  it('a yes given in the dialog covers the rest of its cast, a larger file included, as before', async () => {
    await converting(chromecast, { remembered: false });
    larger();
    void castCurrentFile(chromecast, { keepSession: true });
    await settle();
    expect(cast.offer).toBeNull();
    expect(host.convertStart).toHaveLength(2);
    expect(loadAllowances()).toEqual([]);
  });
});
