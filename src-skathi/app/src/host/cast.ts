// Casting to a television: Google Cast and DLNA, as version 1 has them, in the host's `native:cast`
// (`src-skathi/src/cast_module.rs`), and AirPlay on a Mac; a torrent that is still downloading is
// served through the torrent session (`native:torrents`).
//
// How a call that waits is answered. A function of a Skathi module holds the page's thread while
// it runs, so the host only *starts* whatever waits on a television or on ffmpeg (a load, a DLNA
// control, the device check, a prepare): the function takes a number and returns at once, and the
// answer comes as the module's `done` event, `{id, ok, value | error}`. `job` below is that pair as
// a promise. A prepare's progress is the `prepare` event. Reading state and sending a command to a
// session that is already open are plain calls; the cache's disk work is the host's task (a promise).
import { call } from './calls';
import { signal } from './events';
import { cast } from './native';

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  port: number;
  /** The announcement's capability bit for video out; null when the device was found by the unicast sweep. */
  video?: boolean | null;
}

export interface DlnaDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  /** The SSDP `LOCATION`: the device description this row was read from. */
  location: string;
  control_url: string;
  rendering_url: string | null;
  /** What the renderer said it accepts. */
  mimes: string[];
}

export type Transport = 'cast' | 'dlna' | 'airplay';

/** The session's state as both transports report it (cast/mod.rs `CastStatus`, dlna/mod.rs `DlnaStatus`). */
export interface TransportStatus {
  state: string;
  error: string | null;
  time: number;
  duration: number;
  volume: number;
  muted: boolean;
  volume_known: boolean;
  volume_fixed: boolean;
  /** Requests the LAN server has answered for the current file. */
  fetches: number;
  device: string | null;
  /** AirPlay only: the address fetching the file, which is the receiver chosen. */
  peer?: string | null;
  /** AirPlay only: that receiver's model, from its own announcement. */
  model?: string | null;
}

/** One line of the device check: an id the page has words for, and what only the host knows. */
export interface CheckLine {
  id: string;
  state: 'ok' | 'warn' | 'fail' | 'info' | 'timeout';
  detail: string;
}

// ---- Calls answered by an event.

const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (message: string) => void }>();
const prepareProgress = signal<number>();
let nextJob = 0;
let listening = false;

function listen(): void {
  if (listening || !cast) return;
  listening = true;
  cast.on('done', (answer) => {
    const asked = waiting.get(answer.id);
    if (!asked) return;
    waiting.delete(answer.id);
    if (answer.ok) asked.resolve(answer.value ?? null);
    else asked.reject(String(answer.error ?? 'failed'));
  });
  cast.on('prepare', (fraction) => prepareProgress.emit(Number(fraction)));
}

/**
 * A call the host answers later. `neutral` is what a host without the module answers (a stock
 * workload): there no device can have been picked, so nothing can be waiting on it.
 */
function job<R>(id: string, start: (module: NonNullable<typeof cast>, job: number) => void, neutral: unknown = null): Promise<R> {
  return call(id, () => {
    const module = cast;
    if (!module) return neutral as R;
    listen();
    const n = ++nextJob;
    return new Promise<R>((resolve, reject) => {
      waiting.set(n, { resolve: resolve as (value: unknown) => void, reject });
      try {
        start(module, n);
      } catch (e) {
        waiting.delete(n);
        reject(e instanceof Error ? e.message : String(e));
      }
    });
  });
}

/** A string the host takes as optional: null for anything that is not one. */
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const number = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/** The search started, also at these hosts (addresses the viewer's televisions answered at before). */
export function castDiscoverStart(arg: { hints: string[] }): Promise<void> {
  return call('cast.discoverStart', () => cast?.castDiscoverStart((arg.hints ?? []).map(String)));
}
export function castDiscoverStop(): Promise<void> {
  return call('cast.discoverStop', () => cast?.castDiscoverStop());
}
export function castDevices(): Promise<CastDevice[]> {
  return call('cast.devices', () => (cast?.castDevices() ?? []) as CastDevice[]);
}
export function dlnaDiscoverStart(arg: { hints: string[] }): Promise<void> {
  return call('cast.dlnaDiscoverStart', () => cast?.dlnaDiscoverStart((arg.hints ?? []).map(String)));
}
export function dlnaDiscoverStop(): Promise<void> {
  return call('cast.dlnaDiscoverStop', () => cast?.dlnaDiscoverStop());
}
export function dlnaDevices(): Promise<DlnaDevice[]> {
  return call('cast.dlnaDevices', () => (cast?.dlnaDevices() ?? []) as DlnaDevice[]);
}

// ---- The session. A device in an argument is the page's own copy of a row of the lists above.

/** Opens the session: the answer says only that it began; `transportStatus` says how it went. */
export function castConnect(arg: { device: unknown }): Promise<void> {
  return call('cast.connect', () => cast?.castConnect(arg.device as CastDevice));
}
export function dlnaConnect(arg: { device: unknown }): Promise<void> {
  return call('cast.dlnaConnect', () => cast?.dlnaConnect(arg.device as DlnaDevice));
}
/**
 * The file registered with the LAN server and the receiver told to open it. `hidden`: the URL
 * carries the token in place of the name and the receiver is given no title. `hls`: `path` is a
 * rendition's playlist and this its segment format (`ts` or `fmp4`).
 */
export function castLoad(arg: { path: string; position: number; title: string | null; hidden: boolean; hls: string | null }): Promise<void> {
  return job('cast.load', (m, n) => m.castLoad(n, String(arg.path), number(arg.position), text(arg.title), !!arg.hidden, text(arg.hls)));
}
/** A URL the receiver can fetch by itself, which this player does not serve. */
export function castLoadUrl(arg: { url: string; name: string; position: number; title: string | null }): Promise<void> {
  return call('cast.loadUrl', () => cast?.castLoadUrl(String(arg.url), String(arg.name), number(arg.position), text(arg.title)));
}
/** Answers the MIME type the file was sent as (the renderer's own spelling where it lists one). */
export function dlnaLoad(arg: { path: string; position: number; title: string | null; hidden: boolean; subtitle: string | null }): Promise<string | null> {
  return job('cast.dlnaLoad', (m, n) => m.dlnaLoad(n, String(arg.path), number(arg.position), text(arg.title), !!arg.hidden, text(arg.subtitle)));
}
export function dlnaLoadUrl(arg: {
  subtitle: string | null;
  url: string;
  position: number;
  title: string | null;
  duration: number;
  mime: string;
  size: number | null;
}): Promise<void> {
  return job('cast.dlnaLoadUrl', (m, n) =>
    m.dlnaLoadUrl(n, {
      url: String(arg.url),
      mime: String(arg.mime),
      size: typeof arg.size === 'number' ? arg.size : null,
      duration: number(arg.duration),
      position: number(arg.position),
      title: text(arg.title),
      subtitle: text(arg.subtitle),
    }),
  );
}

/**
 * A torrent that is still downloading, registered as what the LAN server serves, read through the
 * torrent session so the television's Range requests become piece priority: its URL, which
 * `castLoadUrl` or `dlnaLoadUrl` then hands the television.
 */
export function castServeTorrent<R>(arg: { infoHash: string; index: number; name: string; deviceIp: string; hidden: boolean }): Promise<R> {
  return job('cast.serveTorrent', (m, n) => m.castServeTorrent(n, String(arg.infoHash), number(arg.index), String(arg.name), String(arg.deviceIp), !!arg.hidden));
}

// ---- Preparing a file for a receiver, and the cache of what was prepared.

/** A copy the receiver can play (video copied, audio copied or E-AC-3): its path in the cache. */
export function castPrepare(arg: {
  path: string;
  audioIndex: number;
  transcodeAudio: boolean;
  channels: number;
  hevcTag: boolean;
  duration: number;
  capBytes: number;
}): Promise<string> {
  return job('cast.prepare', (m, n) =>
    m.castPrepare(n, {
      path: String(arg.path),
      audio_index: number(arg.audioIndex),
      transcode_audio: !!arg.transcodeAudio,
      channels: number(arg.channels),
      hevc_tag: !!arg.hevcTag,
      duration: number(arg.duration),
      cap_bytes: number(arg.capBytes),
    }),
  );
}
/** One track of a tracks copy, as the page describes it (`TrackSource` of cast/prepare.rs). */
export interface TrackSource {
  file: string | null;
  index: number;
  lang: string | null;
  title: string | null;
  transcode?: boolean;
  channels?: number;
}
/**
 * A copy with exactly the tracks asked for (AirPlay's copy, which is why only its page code calls
 * it). `probe`: answer from the cache alone, null when the copy is not there.
 */
export function castPrepareTracks(arg: {
  path: string;
  audio: TrackSource[];
  subs: TrackSource[];
  hevcTag: boolean;
  duration: number;
  capBytes: number;
  probe: boolean;
}): Promise<string | null> {
  return job('cast.prepareTracks', (m, n) =>
    m.castPrepareTracks(n, {
      path: String(arg.path),
      audio: arg.audio ?? [],
      subs: arg.subs ?? [],
      hevc_tag: !!arg.hevcTag,
      duration: number(arg.duration),
      cap_bytes: number(arg.capBytes),
      probe: !!arg.probe,
    }),
  );
}
/** A whole HLS rendition in a session directory of its own: the playlist's path. */
export function castHlsPrepare(arg: { path: string; audioIndex: number; transcodeAudio: boolean; channels: number; fmp4: boolean; duration: number }): Promise<string> {
  return job('cast.hlsPrepare', (m, n) =>
    m.castHlsPrepare(n, {
      path: String(arg.path),
      audio_index: number(arg.audioIndex),
      transcode_audio: !!arg.transcodeAudio,
      channels: number(arg.channels),
      fmp4: !!arg.fmp4,
      duration: number(arg.duration),
    }),
  );
}
// ---- Converting the picture for a television that cannot decode it (cast/convert.rs).

/** What the host says about a conversion it started (`ConvertInfo` of cast/convert.rs). */
export interface ConvertInfo {
  /** The served file: the playlist (Cast) or the growing stream (DLNA). */
  path: string;
  /** FFmpeg's name of the hardware encoder: `h264_videotoolbox`, `h264_nvenc`, … */
  encoder: string;
  target: 'hls' | 'ts';
  /** Where the stream begins in the film; a DLNA renderer counts its position from here. */
  start: number;
  duration: number;
  width: number;
  height: number;
  /** kbit/s of the picture. */
  bitrate: number;
  /** The sound: copied, encoded (AAC; AC-3 for a DLNA stream begun part-way through an AC-3 or E-AC-3 source), or none. */
  audio: 'copy' | 'aac' | 'ac3' | 'none';
}
export interface ConvertStatus {
  info: ConvertInfo | null;
  /** The encoder's speed, × real time, as ffmpeg reports it. */
  speed: number;
  running: boolean;
}
/** The hardware H.264 encoder this machine converts with, or null when it has none. */
export function castConvertEncoder(): Promise<string | null> {
  return job('cast.convertEncoder', (m, n) => m.castConvertEncoder(n), null);
}
/**
 * Starts the conversion and answers once the television can be given it. A refusal is an id:
 * `too_large`, `hdr`, `no_encoder`; anything else is ffmpeg's own last line.
 */
export function castConvertStart(arg: { path: string; target: 'hls' | 'ts'; position: number; audioIndex: number }): Promise<ConvertInfo> {
  return job('cast.convertStart', (m, n) =>
    m.castConvertStart(n, { path: String(arg.path), target: arg.target, position: number(arg.position), audio_index: number(arg.audioIndex) }),
  );
}
/** The running (or the last) conversion and the encoder's speed. */
export function castConvertStatus(): Promise<ConvertStatus | null> {
  return call('cast.convertStatus', () => (cast?.castConvertStatus() ?? null) as ConvertStatus | null);
}
/** Ends the running conversion, its encoder and its files. */
export function castConvertStop(): Promise<void> {
  return call('cast.convertStop', () => cast?.castConvertStop());
}
/** The Cast session is handed the running conversion's playlist. */
export function castLoadConverted(arg: { position: number; title: string | null; hidden: boolean }): Promise<void> {
  return job('cast.loadConverted', (m, n) => m.castLoadConverted(n, number(arg.position), text(arg.title), !!arg.hidden));
}
/** The DLNA session is handed the running conversion's stream; answers the MIME type it went as. */
export function dlnaLoadConverted(arg: { title: string | null; hidden: boolean }): Promise<string | null> {
  return job('cast.dlnaLoadConverted', (m, n) => m.dlnaLoadConverted(n, text(arg.title), !!arg.hidden));
}

/** What the host can learn about a device without playing anything on it. */
export function castDiagnose(arg: { ip: string; castPort: number | null; dlnaLocation: string | null }): Promise<CheckLine[]> {
  return job('cast.diagnose', (m, n) => m.castDiagnose(n, String(arg.ip), typeof arg.castPort === 'number' ? arg.castPort : null, text(arg.dlnaLocation)), []);
}
/** The prepared copy of this file, if the cache has it. */
export function castPrepareCached(arg: { path: string; audioIndex: number; transcodeAudio: boolean }): Promise<string | null> {
  return call('cast.prepareCached', () => cast?.castPrepareCached(String(arg.path), number(arg.audioIndex), !!arg.transcodeAudio) ?? null);
}
/** Ends the prepare that is running, if one is; its call is rejected with "canceled". */
export function castPrepareCancel(): Promise<void> {
  return call('cast.prepareCancel', () => cast?.castPrepareCancel());
}
/** Deletes one prepared copy (a private file's must not outlive its session). */
export function castForgetPrepared(arg: { path: string }): Promise<void> {
  return call('cast.forgetPrepared', () => cast?.castForgetPrepared(String(arg.path)));
}
/** How far a preparation has got, 0..1. */
export function onCastPrepareProgress(handler: (fraction: number) => void): () => void {
  listen();
  return prepareProgress.on(handler);
}
/** Bytes the casting cache holds. */
export function castCacheSize(): Promise<number> {
  return call('cast.cacheSize', () => cast?.castCacheSize() ?? 0);
}
/** Empties the casting cache but for what a live session is using: the bytes freed. */
export function castClearCache(): Promise<number> {
  return call('cast.clearCache', () => cast?.castClearCache() ?? 0);
}
/** Stops the renderer and ends the session and the LAN server: where playback was. */
export function dlnaDisconnect(): Promise<number> {
  return job('cast.dlnaDisconnect', (m, n) => m.dlnaDisconnect(n), 0);
}

/** The live session's state, asked of whichever transport carries it. */
export function transportStatus<R = TransportStatus>(transport: Transport): Promise<R> {
  if (transport === 'airplay') return job('cast.status:airplay', (m, n) => m.airplayStatus(n));
  return call(`cast.status:${transport}`, () => (transport === 'dlna' ? cast?.dlnaStatus() : cast?.castStatus()) ?? null) as Promise<R>;
}
/** A control of the live session: play, pause, seek, volume, mute. */
export function transportControl(transport: Transport, arg: { action: string; value: number | null }): Promise<void> {
  const value = typeof arg.value === 'number' ? arg.value : null;
  if (transport === 'airplay') return job('cast.control:airplay', (m, n) => m.airplayControl(n, String(arg.action), value));
  // Google Cast's is a message into an open channel; DLNA's is a round trip to the renderer.
  if (transport === 'dlna') return job('cast.control:dlna', (m, n) => m.dlnaControl(n, String(arg.action), value));
  return call('cast.control:cast', () => cast?.castControl(String(arg.action), value));
}
/** The session ended; the answer is where playback was. */
export function transportDisconnect<R = number>(transport: Transport): Promise<R> {
  if (transport === 'airplay') return job('cast.disconnect:airplay', (m, n) => m.airplayDisconnect(n), 0);
  if (transport === 'dlna') return dlnaDisconnect() as Promise<R>;
  return call('cast.disconnect:cast', () => cast?.castDisconnect() ?? 0) as Promise<R>;
}

// ---- AirPlay. The Mac's: on Windows the host answers each call as version 1 does there (nothing
// detected, no routes, a refusal for a session), and the page offers no AirPlay row. Every call is
// one the host answers later: its backend waits for the main thread.

/** Route detection on (the cast menu is up) or off. It costs the system a browse. */
export function airplayDetect(arg: { on: boolean }): Promise<void> {
  return job('airplay.detect', (m, n) => m.airplayDetect(n, !!arg.on));
}
/** Whether the system has any AirPlay receiver to offer. Which ones, nobody can ask. */
export function airplayRoutes(): Promise<boolean> {
  return job('airplay.routes', (m, n) => m.airplayRoutes(n), false);
}
/** What the page knows about the file and the tracks a rendition should offer (`HlsPlan` of airplay_hls.rs). */
export interface AirPlayHlsPlan {
  audio: TrackSource[];
  subs: TrackSource[];
  hevcTag: boolean;
  width: number;
  height: number;
  frameRate: number;
  /** `PQ` or `HLG` for an HDR picture. */
  range: string | null;
  /** A file under a private root: the master names its tracks by language only. */
  hidden: boolean;
}
/** The HLS rendition with every track and text subtitle: its session directory, served whole. */
export function airplayHlsPrepare(arg: { path: string; plan: AirPlayHlsPlan; duration: number }): Promise<string> {
  return job('airplay.hlsPrepare', (m, n) => m.airplayHlsPrepare(n, String(arg.path), arg.plan, number(arg.duration)));
}
/** Where the cast button is on the page, CSS px: the system's list opens beside it. */
export interface AirPlayAnchor {
  x: number;
  y: number;
  w: number;
  h: number;
}
/**
 * A session: the file served, a player muted beside mpv, and the system's list opened at the
 * anchor. `path` is a file or a rendition's directory.
 */
export function airplayOpen(arg: { path: string; position: number; hidden: boolean; anchor: AirPlayAnchor | null }): Promise<void> {
  return job('airplay.open', (m, n) => m.airplayOpen(n, String(arg.path), number(arg.position), !!arg.hidden, arg.anchor ?? null));
}
/** Another file on the live route. `fresh`: the item is taken away first (after a refused rendition). */
export function airplayReplace(arg: { path: string; position: number; hidden: boolean; fresh?: boolean }): Promise<void> {
  return job('airplay.replace', (m, n) => m.airplayReplace(n, String(arg.path), number(arg.position), !!arg.hidden, !!arg.fresh));
}
/** Which tracks of a rendition play, by their places in its master; `sub` -1 for none. */
export function airplaySelect(arg: { audio: number; sub: number }): Promise<void> {
  return job('airplay.select', (m, n) => m.airplaySelect(n, number(arg.audio), number(arg.sub, -1)));
}
/**
 * For a check without a receiver (the `airplay:probe` step of the test sequence): the route picker
 * made and placed at the anchor as a session places it, with no player, never pressed, and taken
 * away again. What it was there.
 */
export function airplayProbe(anchor: AirPlayAnchor): Promise<Record<string, unknown> | null> {
  return job('airplay.probe', (m, n) => m.airplayProbe(n, anchor));
}
