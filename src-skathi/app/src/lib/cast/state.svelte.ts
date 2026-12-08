/**
 * The shared state of casting: the types every part of it speaks, the
 * reactive `cast` mirror the components and `playback` read, and the session's
 * own bookkeeping — the plain variables more than one of the modules beside
 * this one writes.
 */

import type { ConvertInfo } from '$host/cast';

import type { PictureKind } from '../airplay-choice';
import type { ConvertSignature } from './convert-memory';

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  port: number;
  /// The announcement's capability bit for video out; null when the device
  /// was found by the unicast sweep, which asks for nothing but a name.
  video?: boolean | null;
}

export interface DlnaDevice {
  id: string;
  name: string;
  model: string;
  ip: string;
  /// The SSDP `LOCATION` the description was read from — what the device
  /// check reads again. Nothing in `control_url` says where it is (a Samsung's
  /// control URL is `/upnp/control/AVTransport1`, its description under `/dmr/`).
  location: string;
  control_url: string;
  rendering_url: string | null;
  /// What the renderer said it accepts (`ConnectionManager::GetProtocolInfo`).
  mimes: string[];
}

/// `airplay` is macOS only and is not a half of any row: the system chooses the
/// receiver from its own list, so the session has no device of ours behind it
/// (docs/airplay.md).
export type Transport = 'cast' | 'dlna' | 'airplay';

/**
 * One television, however many ways there are to reach it.
 *
 * The same set answers on two protocols and **cannot be joined by identifier**
 * — measured on the LG, its Cast id and its renderer's UDN are different UUIDs
 * — so the merge key is the address, which both discoveries report. The
 * remembered profile is keyed differently on purpose: an address is a DHCP
 * lease and would lose the setting silently, so a profile is filed under the
 * most stable id the device has and matched by name+model as a fallback.
 */
export interface TvDevice {
  key: string;
  name: string;
  model: string;
  ip: string;
  cast?: CastDevice;
  dlna?: DlnaDevice;
  /// The AirPlay row's stand-in: the system's list chooses the television, so
  /// there is nothing here but the fact that this is that row.
  airplay?: true;
}

/// The device a session over AirPlay belongs to. The queue follows "the
/// device", and for this transport the device is whatever the system's route
/// is — which outlives a change of file.
export const AIRPLAY_DEVICE: TvDevice = { key: 'airplay', name: 'AirPlay', model: '', ip: '', airplay: true };

/// Where the AirPlay row is on the page, so the system's list opens beside it.
export interface Anchor {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CastStatusMsg {
  state: string;
  error: string | null;
  time: number;
  duration: number;
  volume: number;
  muted: boolean;
  volume_known: boolean;
  volume_fixed: boolean;
  fetches: number;
  device: string | null;
  /// AirPlay only: the address fetching the file, i.e. the receiver chosen.
  peer?: string | null;
  /// AirPlay only: that receiver's `model`, from its own announcement.
  model?: string | null;
}

export type DeviceKind = 'tv' | 'box' | 'speaker';

export type CastVerdict =
  | { kind: 'direct'; transcodeAudio: boolean }
  | { kind: 'prepare'; transcodeAudio: boolean }
  /// `convert`: the refusal is for the video codec and the picture can be converted for the
  /// television (`conversion.ts`), so the viewer is offered that instead of only being told no.
  | { kind: 'refuse'; reason: string; convert?: boolean };

/// The conversion offered and not yet answered: the device, the sentence that says why, and the
/// shape it would go in.
export interface ConvertOffer {
  device: TvDevice;
  reason: string;
  target: 'hls' | 'ts';
  /// The file it was offered for: a yes after the player moved to another file converts nothing.
  path: string;
  /// What made it necessary, which a "don't ask again" remembers (`convert-memory.ts`).
  signature: ConvertSignature;
}

class Cast {
  devices = $state<CastDevice[]>([]);
  dlnaDevices = $state<DlnaDevice[]>([]);
  discovering = $state(false);
  /// What the transport chosen for a device would mean for the file that is
  /// open — computed once when the picker opens, so each row can state its
  /// consequence without every row running an async probe.
  plan = $state<{
    /// **The resolved source, not `player.filePath`.** For a completed torrent
    /// those differ: the player holds a loopback URL and the cast would be
    /// pointed at the file on disk. Reasoning about the URL made
    /// `isNetworkSource` true and auto answered "Chromecast" for a file that
    /// actually goes over DLNA — the row contradicting what the click does.
    src: string;
    container: string;
    verdict: CastVerdict;
    /// The same question asked of AirPlay's decoder set (`airplayVerdict`);
    /// null off macOS.
    airplayVerdict: CastVerdict | null;
    streaming: boolean;
  } | null>(null);
  /// Which transport the live session is using; the controls, the poll and the
  /// disconnect all route on it.
  transport = $state<Transport>('cast');
  /// Bumped when a device profile changes, so rows recompute their line.
  profileRevision = $state(0);
  /// How many times discovery has been rebuilt during this search. The picker
  /// uses it to stop claiming that nothing is there: after a rebuild or two the
  /// honest statement is "still looking", not "not found".
  rebuilds = $state(0);
  /// The second discovery has not finished its first sweep, so a row that shows
  /// only Cast today may still gain DLNA. SSDP is a UDP broadcast answered at
  /// leisure, where mDNS answers at once — without saying so, the gear (and the
  /// consequence line under the name) appears seconds later for no visible
  /// reason, which reads as the panel changing its mind.
  dlnaSweeping = $state(false);
  /// The system sees at least one AirPlay receiver — the AirPlay row is shown
  /// only then. Which ones is not something macOS will say.
  airplayRoutes = $state(false);
  /// The AirPlay session plays an HLS rendition carrying every track, so the
  /// track menus switch the receiver itself — subtitles included.
  airplayTracks = $state(false);
  /// Bumped when the AirPlay settings or the receivers' memory change.
  airplayRevision = $state(0);
  /// A standing line on the casting screen for what the session gave up —
  /// a popup lasts a second while the viewer is looking at the television.
  notice = $state<string | null>(null);
  /// "Convert for the TV?", asked and not yet answered (`CastConvertDialog`).
  /// Raw, not proxied: `device` keeps the very object the session holds, which `acceptConversion`
  /// compares by identity to reuse the live connection. Replaced whole, never edited in place.
  offer = $state.raw<ConvertOffer | null>(null);
  /// The session plays a conversion made on this machine while it plays.
  converting = $state(false);

  /// One row per television: the two discoveries merged by address.
  get tvs(): TvDevice[] {
    const byIp = new Map<string, TvDevice>();
    for (const c of this.devices) {
      byIp.set(c.ip, {
        key: deviceKey(c.id, c.name, c.model),
        name: c.name,
        model: c.model,
        ip: c.ip,
        cast: c,
      });
    }
    for (const d of this.dlnaDevices) {
      const existing = byIp.get(d.ip);
      if (existing) {
        existing.dlna = d;
        continue;
      }
      byIp.set(d.ip, {
        key: deviceKey(d.id, d.name, d.model),
        name: d.name,
        model: d.model,
        ip: d.ip,
        dlna: d,
      });
    }
    return [...byIp.values()];
  }

  /// A session exists, from connect until disconnect — the window is a remote.
  active = $state(false);
  /// Ends under way whose connection is still being let go (`endCast`): `active` is already false
  /// — the window is no longer a remote — but the television, an AirPlay route above all, may
  /// still be attached. Read only by what must stay hidden from it until it is not (the Now
  /// Playing veil). A count, since two ends can overlap.
  closing = $state(0);
  /// How many queue moves are under way (`castFollow`): mpv already names the next file while the
  /// session's paths still describe the previous one, and Now Playing names nothing until every
  /// move has ended. Reactive, so the last move ending lets the title back at once; a count, and
  /// not `session.advancing`, which a subtitle reload or an earlier move clears while a later one
  /// is still resolving its file.
  following = $state(0);
  deviceName = $state<string | null>(null);
  /// The session's device as its row drew it, for the same icon over the
  /// disconnect button. AirPlay's mark until the chosen set is known as a row.
  kind = $state<DeviceKind | 'airplay' | null>(null);
  /// Mirror of cast/castv2.rs's state string: connecting | connected | loading |
  /// buffering | playing | paused | ended | stopped | error.
  state = $state('idle');
  time = $state(0);
  duration = $state(0);
  volume = $state(1);
  muted = $state(false);
  /// Whether the receiver has reported a volume at all, and whether it
  /// declared it un-adjustable (`controlType: "fixed"`). Either negative
  /// disables the slider — a control that silently does nothing is worse
  /// than one that says why.
  volumeKnown = $state(false);
  volumeFixed = $state(false);

  get volumeAdjustable(): boolean {
    return this.volumeKnown && !this.volumeFixed;
  }

  get paused(): boolean {
    return this.state === 'paused';
  }
  get busy(): boolean {
    return (
      this.state === 'connecting' ||
      this.state === 'preparing' ||
      this.state === 'loading' ||
      this.state === 'buffering'
    );
  }
  /// The TV owns playback and this window is a remote. False while connecting
  /// or preparing, when local playback deliberately keeps running — the
  /// controls, wheel, keys and seekbar stay local until the handoff moment.
  get remote(): boolean {
    return this.active && this.state !== 'connecting' && this.state !== 'preparing';
  }
  /// The cast button's lit state. An AirPlay session exists from the click,
  /// while the viewer is still choosing in the system's list — a lit button
  /// then claims a television that may never be picked, so it lights only
  /// once one has taken over.
  get engaged(): boolean {
    return this.active && !(this.transport === 'airplay' && this.state === 'connecting');
  }
}

export const cast = new Cast();

function deviceKey(id: string, name: string, model: string): string {
  return id || `${name}|${model}`;
}

/**
 * What a session holds beside the reactive mirror. Plain, not `$state`: nothing
 * draws it. One object rather than module variables because the start, the
 * poll, the handback and the track switches live in different modules and
 * every one of them writes some of it.
 */
class Session {
  pollTimer: ReturnType<typeof setInterval> | null = null;
  /// The number of the start in charge: every start takes a new one (`beginAttempt`) and the end of
  /// a session bumps it, and code that awaited anything compares it before acting — a start, a
  /// poll, a load or a failure that belongs to a session already replaced or ended does nothing.
  attempt = 0;
  /// The attempt that last started a conversion, so one that was superseded stops its encoder
  /// only when nobody newer took the conversion over.
  convertAttempt = 0;
  /// A poll is running: the next tick waits for it rather than acting on the same status twice.
  polling = false;
  loadStartedAt = 0;
  /// An AirPlay session became an external route. Until then the viewer is
  /// still choosing in the system's list and the local player keeps playing —
  /// so the fetch timeouts, which count from the handover, have not started.
  airplayLive = false;
  /// The HLS rendition's tracks by mpv id, in its master's order; null while the
  /// session plays the MP4 copy or the original file.
  airplayHls: { audioIds: number[]; subIds: number[] } | null = null;
  /// The receiver chosen, by the name it announces — what refusals are filed under.
  airplayReceiver: string | null = null;
  /// The kind of picture this session sends, for the refusal memory.
  airplayKind: PictureKind = 'sd';
  /// One fallback per file: a copy that is refused too is the session's end.
  airplayFellBack = false;
  /// Whether local playback was running when the cast started — what the
  /// handback resumes to.
  resumeUnpaused = false;
  /// The device this session belongs to. **The session is to the device, not to
  /// one file** — the queue moves under it, so advancing an episode is a re-LOAD
  /// rather than a disconnect and a fresh connect.
  currentDevice: TvDevice | null = null;
  /// The source the running cast was started from — what a mid-session audio
  /// switch re-prepares. The *served* path may be a prepared copy; this is the
  /// original (for a torrent: its resolved file on disk).
  castSrcPath: string | null = null;
  /// A torrent still downloading, cast as a stream: its file on disk — or, before the file exists,
  /// the torrent's folder — which nothing reads or serves (a hole in it reads as zeros), kept only so
  /// the privacy checks see the folder it lies in, as `castSrcPath` lets them see a complete one's.
  /// Null for every other source, and for a torrent whose folder could not be learned.
  castDiskPath: string | null = null;
  /// That torrent's folder could not be learned at all (a failed lookup, not a file still to come),
  /// so it is treated as private: no title to the receiver, nothing named in Now Playing. A missing
  /// title is the smaller harm. Reset with `castDiskPath`.
  castFolderUnknown = false;
  /// What the receiver was told the film is called (`receiverTitle`), read with the path when the
  /// start admitted it: a reload inside the session (another sound track, a subtitle) says the same,
  /// never the title of whatever the player has open by then. Null for a private source.
  castTitle: string | null = null;
  /// The session's transport: null = progressive MP4, else the HLS segment
  /// format ('ts' | 'fmp4'). Fixed at cast start from the mode setting; the
  /// audio switch follows it.
  sessionHls: 'ts' | 'fmp4' | null = null;
  /// The prepared copy served instead of the original this session, and whether
  /// its source is under a private root — a prepared copy of a private file must
  /// not outlive the session (casting.md, privacy).
  preparedPath: string | null = null;
  preparedHidden = false;
  /// The external subtitle a DLNA renderer was handed with the file, if any —
  /// what a pick in the track menu is compared with before the file is sent again.
  dlnaSubPath: string | null = null;
  /// The conversion this session plays (`castConverted`), or null for a file as it is or prepared.
  conversion: ConvertInfo | null = null;
  /// That conversion began from a remembered "don't ask again" rather than a yes in the dialog: the
  /// queue carries it on only within what was remembered (`withinRemembered` in `session.ts`).
  convertRemembered = false;
  /// The sound track that conversion carries, by its place among the film's own tracks: what a
  /// restart (a DLNA seek) begins again with — not the local pick, which may be a dub it refused.
  convertAudio = 0;
  /// Seconds the transport's clock is behind the film's: where a DLNA conversion's stream begins
  /// (the renderer counts from it). 0 for everything else.
  convertOffset = 0;
  /// A seek on a transport that cannot seek a conversion (DLNA): the stream is begun again there.
  /// Set by the session, read by the remote's seek; null when the transport seeks itself.
  convertSeek: ((time: number) => void) | null = null;
  /// The file mpv had open when that conversion began (the local path, not the served one): a seek
  /// or a sound-track restart is of that file only, never of whatever mpv opened since.
  convertOf: string | null = null;
  /// The conversion being loaded is to stand paused once the television takes it: it was paused
  /// when the restart began, or the viewer paused while it was being made (`castTogglePause`). The
  /// reload plays it, which the viewer did not ask for.
  pauseAfterLoad = false;
  /// Guard against the poll starting a second advance while one is in flight —
  /// the TV keeps reporting the old session as ended for the second or two the
  /// handover takes.
  advancing = false;
}

export const session = new Session();

/**
 * What Now Playing's veil needs to know of the session (`now-playing-veil.ts`), so that nothing
 * outside `cast/` reads its bookkeeping: whether a television may still see what Now Playing says
 * (a session, or one still letting its transport go), the paths the session knows the file by on
 * disk, and whether it cannot tell yet — the queue moving on, or a torrent whose folder could not
 * be learned (`castFolderUnknown`), which is private until proven otherwise.
 */
export function castPrivacy(): { casting: boolean; paths: (string | null)[]; unknown: boolean } {
  return {
    casting: cast.active || cast.closing > 0,
    paths: [session.castSrcPath, session.castDiskPath],
    unknown: cast.following > 0 || session.castFolderUnknown,
  };
}
