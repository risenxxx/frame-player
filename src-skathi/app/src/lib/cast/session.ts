/**
 * Starting a session on each transport, the status poll that runs it, and the
 * queue it follows. One module because these call one another in a circle —
 * a start begins the poll, and the poll's fallback and its advance to the next
 * episode start again.
 */

import {
  airplayOpen,
  airplayReplace,
  airplaySelect,
  castConnect,
  castConvertEncoder,
  castConvertStart,
  castConvertStatus,
  castConvertStop,
  castLoad,
  castLoadConverted,
  castLoadUrl,
  castServeTorrent,
  dlnaConnect,
  dlnaDisconnect,
  dlnaLoad,
  dlnaLoadConverted,
  dlnaLoadUrl,
  transportControl,
  transportDisconnect,
  transportStatus,
} from '$host/cast';
import { torrentStatus } from '$host/torrents';
import { getProperty, setProperty } from '$host/mpv';

import {
  airplayMode,
  airplayRefusals,
  hlsRefused,
  hlsWorthIt,
  pictureKind,
  tracksPlan,
  wantsHls,
} from '../airplay-choice';
import { isPrivatePath } from '../history.svelte';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { displayName } from '../format';
import { isNetworkSource, player } from '../player.svelte';
import { suspendThumbs } from '../thumbs.svelte';
import { IS_MAC } from '../platform';
import { growFolderQueue, neighbour, playEntry, playlist, type PlaylistEntry } from '../playlist.svelte';
import { airplayFallback, airplayNeedsCopy, airplaySelection, prepareAirPlayCopy, prepareAirPlayHls } from './airplay';
import { deviceKind, dlnaRefusal, dlnaRefused, loadSuperseded, extensionOf, mimeAdvertised, refusedKey, transportFor } from './devices';
import { endCast, endSettled, stopPoll } from './handback';
import { cannotOpenText, convertAudioIndex, convertFailureText, convertTarget } from './conversion';
import { allowConversion, conversionAllowed, convertSignature, type ConvertScope, type ConvertSignature } from './convert-memory';
import { airplayVerdict, castVerdict, conversionLimit, resolveCastSource } from './ladder';
import { castMode } from './prefs';
import { dlnaSubtitle, hlsVariant, prepareForCast, prepareHls, selectedAudioParams } from './prepare';
import { noteConversion, noteMime, noteRefusal, noteSession } from './record';
import { AIRPLAY_DEVICE, cast, session, type Anchor, type CastStatusMsg, type TvDevice, type Transport } from './state.svelte';

/// The TV never fetched a byte this long after the LOAD was accepted: the
/// command channel works and the media channel does not, which is the firewall
/// signature (the Defender prompt was declined, or a router isolates clients).
const FETCH_TIMEOUT_MS = 8000;

const POLL_MS = 500;

let sawPlayback = false;

/// A new start is in charge from here (`session.attempt`): its number, for it to compare after
/// every wait.
function beginAttempt(): number {
  return ++session.attempt;
}

/// Still the start in charge: nothing replaced or ended this session while it waited.
function live(attempt: number): boolean {
  return session.attempt === attempt;
}

/// The queue reached a file the ladder sends over the device's other transport (`to`): the session
/// stays, its connection does not. The old one is let go first, so the television stops the
/// previous file rather than keep playing it on a connection nobody reads; the poll stops with it
/// and the start restarts it. A connect that fails after this ends the session through `endCast`,
/// which then disconnects the new transport and resumes the new file where mpv stands.
async function leaveTransport(to: Transport): Promise<void> {
  stopPoll();
  const from = cast.transport;
  cast.transport = to;
  cast.time = player.timePos;
  await transportDisconnect(from).catch(() => 0);
}

/**
 * Connect to a device and hand it the current file.
 *
 * Slow-operation rule: the sticky "connecting" popup goes up before anything
 * starts, and every exit path below replaces it — success (the poll's first
 * "playing"), each distinct failure, and the firewall timeout.
 */
export async function castCurrentFile(
  device: TvDevice,
  opts: { keepSession?: boolean; forceTransport?: Transport } = {},
): Promise<boolean> {
  const keep = opts.keepSession === true;
  // A fresh session may fall back again; a re-load inside one may not, or a
  // transport that keeps refusing would ping-pong.
  if (!keep && !opts.forceTransport) fellBack = false;
  if (device.airplay) return castOverAirPlay(null, keep);
  const mine = beginAttempt();
  // An end still under way would let go of this start's connection and clear what it sets.
  await endSettled();
  if (!live(mine)) return false;
  // A conversion offered for another device or file is not the question any more.
  if (!keep) cast.offer = null;
  session.currentDevice = device;
  cast.kind = deviceKind(device);
  const path = player.filePath;
  if (!path) return false;
  // Read with the path, before the first wait: see `receiverTitle`.
  const title = receiverTitle(path);
  const resolved = await resolveCastSource(path);
  if (!live(mine)) return false;
  if ('refuse' in resolved) return cannotStart(keep, resolved.refuse);
  // A torrent that is still downloading has exactly one path to a television,
  // and it is not a choice: nothing can be prepared from bytes that have not
  // arrived, and the segmenter would cost the release its codecs even if it
  // could. So it is DLNA or an honest refusal.
  if ('stream' in resolved) {
    // The queue inside a converted session: the encoder and its stream end before the torrent's
    // stream takes the renderer, as before any other file that needs no conversion.
    await clearConversion();
    if (!live(mine)) return false;
    return castTorrentStream(device, resolved.stream, keep, path, title, mine);
  }
  const src = resolved.src;
  const transport = opts.forceTransport ?? transportFor(device, src);
  if (transport === 'dlna') {
    // The queue inside a converted DLNA session: a container this renderer already failed to open
    // is converted again without a second failure first.
    if (keep && session.conversion?.target === 'ts' && dlnaRefused.has(refusedKey(device, extensionOf(src)))) {
      const within = await withinRemembered(device, ['refused'], extensionOf(src));
      if (!live(mine)) return false;
      if (within) return castConverted(device, 'ts', true);
      // Beyond what was remembered: asked, with the session ended first, as on Cast below.
      const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
      if (!live(mine)) return false;
      const reason = cannotOpenText(video, extensionOf(src));
      if (!(await endKept(reason))) return false;
      return offerConversion(device, reason, false, path, { why: ['refused'], container: extensionOf(src) });
    }
    // A container this renderer already failed to open in this run, and a conversion the viewer
    // allowed for this television (or this kind of file on it): converted without a second failure first.
    if (dlnaRefused.has(refusedKey(device, extensionOf(src)))) {
      const sig = (await conversionLimit()) === null ? await signatureOf(device, 'refused', extensionOf(src)) : null;
      if (!live(mine)) return false;
      if (sig && conversionAllowed(device, sig)) {
        const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
        if (!live(mine)) return false;
        return offerConversion(device, cannotOpenText(video, extensionOf(src)), false, path, { why: ['refused'], container: extensionOf(src) });
      }
    }
    await clearConversion();
    if (!live(mine)) return false;
    return castOverDlna(device, src, keep, mine, title);
  }

  const verdict = await castVerdict(src);
  if (!live(mine)) return false;
  if (verdict.kind === 'refuse') {
    if (verdict.convert) {
      // Following the queue inside a conversion the viewer already accepted: the next episode is
      // converted too, without asking again — within what was remembered, when that is what began it.
      const target = keep ? session.conversion?.target : undefined;
      if (target) {
        const within = await withinRemembered(device, castWhys(device, src), extensionOf(src));
        if (!live(mine)) return false;
        if (within) return castConverted(device, target, true);
      }
      // The queue reached it inside a session playing something else: that session ends first, so
      // the television is not left on the previous file while the viewer decides — and the file
      // open here is not sought to where that one was.
      if (keep && cast.active && !(await endKept(verdict.reason))) return false;
      return offerConversion(device, verdict.reason, !keep, path, { why: castWhys(device, src), container: extensionOf(src) });
    }
    return cannotStart(keep, verdict.reason);
  }
  await clearConversion();
  if (!live(mine)) return false;

  // The queue inside a DLNA session reached a file that goes over Cast: that connection is made
  // here, after the old one is let go.
  if (!keep || cast.transport !== 'cast') {
    if (keep) {
      await leaveTransport('cast');
      if (!live(mine)) return false;
    }
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      await castConnect({ device: device.cast });
    } catch (e) {
      console.warn('cast_connect failed:', e);
      if (!live(mine)) return false;
      lastFailure = t('cast.err_unreachable');
      if (keep) await endCast({ osd: lastFailure, resumeLocal: true });
      else showOsd(lastFailure);
      return false;
    }
    if (!live(mine)) return false;
    // Only on a fresh session: following the queue happens with the local
    // player already paused, so reading it here would record "was paused" and
    // the handback at the end would leave the film standing still. A fallback
    // from DLNA is the same session: mpv was paused by it, and what it resumes
    // to was read when it began.
    if (!keep && !opts.forceTransport) session.resumeUnpaused = !player.paused;
  }
  cast.transport = 'cast';

  cast.active = true;
  cast.deviceName = device.name;
  cast.state = keep ? 'loading' : 'connecting';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;

  // The prepare rung runs while local playback continues — the wait is
  // seconds-to-half-a-minute and there is no reason to sit on a frozen frame
  // through it. The casting screen stays down during 'preparing' for the same
  // reason (the page gates on it).
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  const hidden = isPrivatePath(src);
  session.castTitle = hidden ? null : title;
  const mode = castMode();
  // In HLS mode everything goes through the segmenter, direct-play files
  // included — the mode is the transport, and half its purpose today is
  // letting the receiver's HLS behavior be tested with known-good files.
  session.sessionHls = mode === 'hls' ? await hlsVariant() : null;
  if (!live(mine)) return false;
  let castPath = src;
  if (session.sessionHls || verdict.kind === 'prepare') {
    cast.state = 'preparing';
    try {
      const { audioIndex, channels } = await selectedAudioParams();
      castPath = session.sessionHls
        ? await prepareHls(src, verdict.transcodeAudio, audioIndex, channels, session.sessionHls === 'fmp4')
        : await prepareForCast(src, verdict.transcodeAudio, audioIndex, channels);
    } catch (e) {
      console.warn('cast prepare failed:', e);
      // Canceled by an endCast from elsewhere — that path already spoke.
      if (live(mine)) await endCast({ osd: t('cast.prepare_failed'), resumeLocal: false });
      return false;
    }
    if (!live(mine)) return false;
    if (!session.sessionHls) {
      session.preparedPath = castPath;
      session.preparedHidden = hidden;
    }
  }

  // The remote takes over: local playback stands down but keeps the file, so
  // tracks, chapters, duration and the storyboard keep feeding the UI and the
  // handback is a seek rather than a reopen.
  await setProperty('pause', true).catch(() => {});
  if (!live(mine)) return false;
  cast.state = 'loading';
  cast.time = player.timePos;
  session.loadStartedAt = Date.now();

  try {
    await castLoad({
      path: castPath,
      position: player.timePos,
      title: hidden ? null : title,
      hidden,
      hls: session.sessionHls,
    });
  } catch (e) {
    console.warn('cast_load failed:', e);
    if (live(mine) && !loadSuperseded(String(e))) await endCast({ osd: t('cast.err_load'), resumeLocal: true });
    return false;
  }
  if (!live(mine)) return false;

  startPoll();
  return true;
}

/// Bytes of lead the television gets before it is told to start.
///
/// Not a guess about the swarm but about the receiver: it has its own HTTP
/// timeouts, and a read that blocks for a minute on a dry swarm may end the
/// media session rather than show "buffering" — the one thing about this rung
/// that cannot be known from the sender side. Small enough not to be a second
/// wait on a healthy swarm, big enough that the renderer's opening probes (the
/// header, and for MKV the cues at the *end*) do not all land on missing
/// pieces at once.
const STREAM_LEAD_BYTES = 24 * 1024 * 1024;
/// Give up leading and hand it over anyway: a slow swarm is the viewer's to
/// judge, and the readout under the top bar already says peers and rate.
const STREAM_LEAD_TIMEOUT_MS = 45_000;

/**
 * Cast a torrent that is still downloading.
 *
 * The bytes come from librqbit's blocking stream — the same mechanism that
 * feeds mpv, so the television's Range requests become piece priority — routed
 * through the cast server's one-source-behind-a-token rule rather than the
 * loopback torrent server, which a TV cannot reach and which must not be put on
 * the LAN (it would publish every torrent in the session under a guessable
 * path). Reading the sparse file off disk is not an alternative: a stretch that
 * has not arrived reads back as zeros, and the TV would play them silently.
 */
async function castTorrentStream(
  device: TvDevice,
  stream: { infoHash: string; index: number; name: string; ext: string; diskPath: string | null },
  keep: boolean,
  path: string,
  title: string | null,
  mine: number,
): Promise<boolean> {
  // Two ways in, and neither is a preference. A renderer that lists the
  // container takes the release untouched — the wide door, since torrents are
  // MKV. A Chromecast takes it only if the file needs no repacking at all,
  // because there is nothing to repack: half a film remuxed is half a film.
  const renderer = device.dlna;
  const rendererMime = renderer ? mimeAdvertised(renderer.mimes, stream.ext) : null;
  const dlnaTakes = rendererMime !== null;
  const castTakes =
    !dlnaTakes && !!device.cast && (await castVerdict(stream.name)).kind === 'direct';
  if (!live(mine)) return false;
  if (!dlnaTakes && !castTakes) {
    showOsd(renderer ? t('cast.stream_format', { what: stream.ext || '?' }) : t('cast.stream_needs_dlna'));
    return false;
  }
  const deviceIp = dlnaTakes ? renderer!.ip : device.cast!.ip;

  // The lead, announced: this is a wait the viewer is owed an explanation for,
  // and the figure moves, so it is a sticky popup replaced on every exit path.
  showOsd(t('cast.stream_buffering', { percent: 0 }), { sticky: true });
  const until = Date.now() + STREAM_LEAD_TIMEOUT_MS;
  let fileSize = 0;
  for (;;) {
    const status = await torrentStatus<{ file_done: number; file_size: number }>({
      infoHash: stream.infoHash,
      index: stream.index,
    }).catch(() => null);
    const done = status?.file_done ?? 0;
    if (status?.file_size) fileSize = status.file_size;
    const target = Math.min(STREAM_LEAD_BYTES, status?.file_size ?? STREAM_LEAD_BYTES);
    if (done >= target || Date.now() > until) break;
    showOsd(t('cast.stream_buffering', { percent: Math.round((done / target) * 100) }), {
      sticky: true,
    });
    await new Promise((r) => setTimeout(r, 500));
    // Ended or replaced during the lead: nothing of this start reaches a television.
    if (!live(mine)) return false;
  }

  if (!keep) {
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      if (dlnaTakes) {
        await dlnaConnect({ device: renderer });
      } else {
        await castConnect({ device: device.cast });
      }
    } catch (e) {
      console.warn('stream connect failed:', e);
      if (live(mine)) showOsd(t('cast.err_unreachable'));
      return false;
    }
    if (!live(mine)) return false;
    session.resumeUnpaused = !player.paused;
  }
  // The file this start admitted, not whatever the player has open after the lead and the connect —
  // and the folder its download lies in, which the loopback URL does not name. A folder that could
  // not be learned at all is private: a title missing from the television and Now Playing is the
  // smaller harm than one that lies in an excluded folder reaching them (casting.md, privacy).
  const folderUnknown = stream.diskPath === null;
  const hidden = isPrivatePath(path) || folderUnknown || isPrivatePath(stream.diskPath!);
  let url: string;
  try {
    url = await castServeTorrent<string>({
      infoHash: stream.infoHash,
      index: stream.index,
      name: stream.name,
      deviceIp,
      hidden,
    });
  } catch (e) {
    console.warn('cast_serve_torrent failed:', e);
    if (live(mine)) showOsd(t('cast.err_load'));
    return false;
  }
  if (!live(mine)) return false;

  cast.transport = dlnaTakes ? 'dlna' : 'cast';
  suspendThumbs(true);
  cast.active = true;
  cast.deviceName = device.name;
  cast.state = 'loading';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = null;
  session.castDiskPath = stream.diskPath;
  session.castFolderUnknown = folderUnknown;
  session.castTitle = hidden ? null : title;
  session.sessionHls = null;

  await setProperty('pause', true).catch(() => {});
  if (!live(mine)) return false;
  session.loadStartedAt = Date.now();
  session.dlnaSubPath = dlnaTakes ? dlnaSubtitle() : null;
  try {
    if (dlnaTakes) {
      await dlnaLoadUrl({
        subtitle: session.dlnaSubPath,
        url,
        position: player.timePos,
        title: hidden ? null : title,
        duration: player.duration,
        // The renderer's own spelling, which is why `dlnaTakes` is true at all.
        // Rust negotiates again against the same Sink list, so this is the
        // agreed answer rather than a guess it has to correct.
        mime: rendererMime ?? 'video/mp4',
        // The renderer decides seekability from the metadata before it fetches
        // a byte, and size is one of the three things it reads.
        size: fileSize,
      });
    } else {
      await castLoadUrl({
        url,
        name: stream.name,
        position: player.timePos,
        title: hidden ? null : title,
      });
    }
  } catch (e) {
    console.warn('stream load failed:', e);
    // Replaced by a newer load, whose start owns the session now.
    if (!live(mine) || loadSuperseded(String(e))) return false;
    await endCast({ osd: t('cast.err_load'), resumeLocal: true });
    return false;
  }
  if (!live(mine)) return false;
  startPoll();
  return true;
}

/**
 * Cast over DLNA: hand the renderer the file itself.
 *
 * There is no ladder here and no prepare step — that machinery exists because
 * the Cast receiver decodes in a browser pipeline, while a DLNA renderer *is*
 * the television's own player. Measured on the real set: an untouched 4K HEVC
 * Main-10 HDR10 MKV with E-AC-3 5.1 plays, seeks (the TV reads the MKV's own
 * cues and range-requests the offset itself) and keeps its surround.
 */
async function castOverDlna(device: TvDevice, src: string, keep: boolean, mine: number, title: string | null): Promise<boolean> {
  const renderer = device.dlna;
  if (!renderer) return false;
  if (isNetworkSource(src)) {
    showOsd(t('cast.local_only'));
    return false;
  }

  // The queue inside a Cast session reached a file that goes over DLNA: the renderer is connected
  // here, after the receiver is let go.
  if (!keep || cast.transport !== 'dlna') {
    if (keep) {
      await leaveTransport('dlna');
      if (!live(mine)) return false;
    }
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      await dlnaConnect({ device: renderer });
    } catch (e) {
      console.warn('dlna_connect failed:', e);
      if (!live(mine)) return false;
      if (keep) await endCast({ osd: t('cast.err_unreachable'), resumeLocal: true });
      else showOsd(t('cast.err_unreachable'));
      return false;
    }
    if (!live(mine)) return false;
    // A queue advance found mpv paused by the session; what it resumes to was read when it began.
    if (!keep) session.resumeUnpaused = !player.paused;
  }

  cast.transport = 'dlna';
  suspendThumbs(true);
  cast.active = true;
  cast.deviceName = device.name;
  cast.state = 'loading';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  session.sessionHls = null;

  await setProperty('pause', true).catch(() => {});
  if (!live(mine)) return false;
  session.loadStartedAt = Date.now();
  const hidden = isPrivatePath(src);
  session.castTitle = hidden ? null : title;
  session.dlnaSubPath = dlnaSubtitle();
  try {
    const mime = await dlnaLoad({
      path: src,
      position: player.timePos,
      title: hidden ? null : title,
      hidden,
      subtitle: session.dlnaSubPath,
    });
    if (live(mine)) noteMime(mime);
  } catch (e) {
    console.warn('dlna_load failed:', e);
    if (!live(mine)) return false;
    // A reload inside this session (a subtitle picked meanwhile) took the renderer over: the session
    // goes on with it.
    if (loadSuperseded(String(e))) {
      startPoll();
      return true;
    }
    // The renderer turned the file down while it was being handed over (it refused the URI, or
    // never started): the same failure the poll sees later, and the same way out — the Cast ladder,
    // or the end with its reason and the offer to convert.
    const refusal = dlnaRefusal(String(e));
    if (refusal) {
      noteRefusal(refusal.phase, refusal.mime);
      if (await fallbackToCast('refused')) return cast.active;
    }
    if (live(mine)) await endCast({ osd: t('cast.err_load'), resumeLocal: true });
    return false;
  }
  if (!live(mine)) return false;
  startPoll();
  return true;
}

/**
 * Cast over AirPlay: the system's player, the system's list of receivers.
 *
 * The session starts *before* there is a television. `airplay_open` gives an
 * `AVPlayer` the URL, muted and playing alongside mpv, and opens the system's
 * list beside the row (`anchor`); the session is 'connecting' while the viewer
 * chooses, so the window stays a player rather than a remote. The poll sees
 * the route go external and takes over from there — that moment, not this
 * call, is when mpv stands down. A list closed without a pick, and a
 * television whose own AirPlay switch is off, look identical from here and end
 * the same way: Rust's `not_started` after a grace period.
 *
 * `keep` is the queue following on a live route: a new item on the same
 * player, no list.
 */
export async function castOverAirPlay(anchor: Anchor | null, keep = false): Promise<boolean> {
  if (!IS_MAC) return false;
  if (!keep) fellBack = false;
  // In charge from here: a start still waiting for another device ends where it is.
  const mine = beginAttempt();
  await endSettled();
  if (!live(mine)) return false;
  const path = player.filePath;
  if (!path) return false;
  const resolved = await resolveCastSource(path);
  if (!live(mine)) return false;
  if ('refuse' in resolved) {
    showOsd(resolved.refuse);
    return false;
  }
  // AVPlayer reads the file through our server like any receiver would, but a
  // stretch that has not arrived is a hole it would play as silence and
  // black: nothing here can turn Range requests into piece priority for it.
  if ('stream' in resolved) {
    showOsd(t('cast.airplay_stream'));
    return false;
  }
  const src = resolved.src;
  if (isNetworkSource(src)) {
    showOsd(t('cast.local_only'));
    return false;
  }
  const verdict = await airplayVerdict(src);
  if (!live(mine)) return false;
  if (verdict.kind === 'refuse') {
    showOsd(verdict.reason);
    return false;
  }

  session.currentDevice = AIRPLAY_DEVICE;
  if (!keep) {
    session.resumeUnpaused = !player.paused;
    session.airplayLive = false;
    cast.deviceName = t('cast.airplay_name');
    cast.kind = 'airplay';
  }
  cast.transport = 'airplay';
  cast.active = true;
  cast.state = keep ? 'loading' : 'connecting';
  cast.time = player.timePos;
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  session.sessionHls = null;

  const hidden = isPrivatePath(src);
  let castPath = src;
  session.airplayHls = null;
  cast.airplayTracks = false;
  session.airplayFellBack = false;
  session.airplayKind = pictureKind(player.videoW, player.videoH, player.sourceTransfer);
  // HLS where it buys tracks or subtitles and the receiver is not known to
  // refuse this kind of picture; the copy otherwise (see airplay-choice.ts).
  const worth = hlsWorthIt(tracksPlan(player.audioTracks, player.subTracks));
  const hls = wantsHls(airplayMode(), worth, airplayRefusals(), session.airplayReceiver, session.airplayKind);
  // Going to the copy because this receiver refused this kind before is the
  // same loss as the fallback, and is said the same way.
  cast.notice = !hls && worth && airplayMode() === 'auto' ? t('cast.airplay_original_note') : null;
  if (hls || verdict.kind === 'prepare' || airplayNeedsCopy()) {
    if (!keep) cast.state = 'preparing';
    try {
      castPath = hls ? await prepareAirPlayHls(src) : await prepareAirPlayCopy(src);
    } catch (e) {
      console.warn('airplay prepare failed:', e);
      if (cast.active && live(mine)) await endCast({ osd: t('cast.prepare_failed'), resumeLocal: false });
      return false;
    }
    if (!cast.active || !live(mine)) return false;
    if (!hls) {
      session.preparedPath = castPath;
      session.preparedHidden = hidden;
    }
    if (!keep) cast.state = 'connecting';
  }

  try {
    if (keep) {
      await airplayReplace({ path: castPath, position: player.timePos, hidden });
      if (!live(mine)) return false;
      session.loadStartedAt = Date.now();
    } else {
      // Up until the television takes over — replaced by "playing on" from
      // the poll, or by whatever ends the session.
      showOsd(t('cast.airplay_pick'), { sticky: true });
      await airplayOpen({ path: castPath, position: player.timePos, hidden, anchor });
    }
    if (!live(mine)) return false;
    if (session.airplayHls) await airplaySelect(airplaySelection());
  } catch (e) {
    // A load that belongs to a session already replaced (or ended) says nothing and ends nothing:
    // the newer one owns the player and the route now.
    if (!live(mine)) return false;
    console.warn('airplay open failed:', e);
    const key = String(e) === 'picker_unavailable' ? 'cast.airplay_unavailable' : 'cast.err_load';
    await endCast({ osd: t(key), resumeLocal: true });
    return false;
  }
  if (!live(mine) || !cast.active) return false;
  startPoll();
  return true;
}

function startPoll() {
  stopPoll();
  session.pollTimer = setInterval(() => void poll(), POLL_MS);
}

async function poll() {
  // A handover takes a second or two, and the television keeps reporting the
  // finished file as ended throughout — without this the queue would jump
  // several episodes at once. And one poll at a time: two that read the same
  // "stopped" would both act on it.
  if (!cast.active || session.advancing || session.polling) return;
  session.polling = true;
  try {
    await pollOnce(session.attempt);
  } finally {
    session.polling = false;
  }
}

async function pollOnce(mine: number) {
  const status = await transportStatus<CastStatusMsg>(cast.transport).catch(() => null);
  if (!status || !cast.active || !live(mine)) return;
  noteSession(status);
  if (session.conversion) {
    const converting = await castConvertStatus().catch(() => null);
    if (!live(mine)) return;
    if (converting?.info) noteConversion(converting.info, converting.speed);
  }

  cast.state = status.state;
  // A DLNA conversion's stream begins where it was started, and the renderer counts from there.
  cast.time = status.time + session.convertOffset;
  if (session.conversion) cast.duration = session.conversion.duration;
  else if (status.duration > 0) cast.duration = status.duration;
  cast.volume = status.volume;
  cast.muted = status.muted;
  cast.volumeKnown = status.volume_known;
  cast.volumeFixed = status.volume_fixed;
  if (status.device) cast.deviceName = status.device;
  if (cast.transport === 'airplay') {
    // The handover: the route is external now, so the television plays and
    // the window becomes its remote — the moment `castCurrentFile` reaches by
    // calling LOAD, reached here by the viewer's pick.
    if (!session.airplayLive && ['playing', 'paused', 'buffering'].includes(status.state)) {
      session.airplayLive = true;
      session.loadStartedAt = Date.now();
      suspendThumbs(true);
      await setProperty('pause', true).catch(() => {});
      if (!live(mine)) return;
    }
    // macOS does not say which receiver was chosen, but the receiver says it
    // by fetching, and the address it fetches from has a name.
    // Rust names it from the set's own Bonjour announcement; a row with the
    // same address is the fallback for a set that has not announced yet.
    const tv = status.peer ? cast.tvs.find((d) => d.ip === status.peer) : undefined;
    if (tv && !status.device) cast.deviceName = tv.name;
    if (tv) cast.kind = deviceKind(tv);
    const receiver = status.device ?? tv?.name ?? null;
    if (receiver) session.airplayReceiver = receiver;
    // A receiver that refuses the rendition fetches its master and nothing
    // after it — or is already known to refuse this kind of picture.
    if (session.airplayLive && session.airplayHls && !session.airplayFellBack) {
      const known = !!(session.airplayReceiver && airplayRefusals()[session.airplayReceiver]?.[session.airplayKind]);
      if (known || hlsRefused(Date.now() - session.loadStartedAt, status.fetches)) {
        await airplayFallback(known);
        return;
      }
    }
  }

  switch (status.state) {
    case 'playing':
    case 'paused':
      if (!sawPlayback) {
        sawPlayback = true;
        // Replaces the sticky "connecting" popup — the success exit path.
        showOsd(t('cast.casting_on', { name: cast.deviceName ?? '' }));
      }
      break;
    case 'ended':
      // A DLNA renderer that stops before it ever played did not finish the
      // film — it failed to start it, and "ended" is simply the only state it
      // has for both.
      if (cast.transport === 'dlna' && !sawPlayback && (await fallbackToCast('refused'))) return;
      // The queue is the player's, not the television's: mpv sits paused on
      // the file it handed over, so nothing advances unless we advance it.
      if (await castAdvance(1, { auto: true })) return;
      // The next entry's start may have ended the session itself, with its own reason (a dub the
      // conversion cannot carry): that is what stays, not a second end saying playback finished.
      // Or something newer (a seek beginning a conversion again) has the session: not this poll's.
      if (!cast.active || !live(mine)) return;
      await endCast({ osd: t('cast.ended'), resumeLocal: true, resumePaused: true });
      return;
    case 'stopped':
      if (cast.transport === 'dlna' && !sawPlayback && (await fallbackToCast('refused'))) return;
      // Stopped from the TV side (or another sender took the device over).
      await endCast({ osd: t('cast.stopped'), resumeLocal: true, resumePaused: true });
      return;
    case 'error': {
      if (cast.transport === 'dlna' && !sawPlayback && (await fallbackToCast('refused'))) return;
      // The Mac's own player could not open the rendition — nothing about the
      // receiver, so nothing is remembered, but the copy may still play.
      if (cast.transport === 'airplay' && session.airplayHls && !session.airplayFellBack && status.error === 'load_failed') {
        await airplayFallback(true);
        return;
      }
      const kind = status.error ?? 'closed';
      const key =
        kind === 'unreachable' ? 'cast.err_unreachable'
        : kind === 'launch_failed' ? 'cast.err_launch'
        : kind === 'load_failed' ? 'cast.err_load'
        : kind === 'not_started' ? 'cast.airplay_not_started'
        : 'cast.err_closed';
      await endCast({ osd: t(key), resumeLocal: true });
      return;
    }
    default:
      break;
  }

  // The firewall verdict: the TV accepted the LOAD (or is still claiming to
  // buffer) but never opened a connection to our server. A TV that IS fetching
  // and still buffering is a different situation and stays untouched. Note the
  // fallback is deliberately NOT taken here: nothing was fetched, so the file
  // is not the problem and Chromecast would be served by the same blocked
  // server.
  // AirPlay's clock starts at the handover, not at the click: before it the
  // viewer is still choosing, and nothing is late.
  if (cast.transport === 'airplay' && !session.airplayLive) return;
  if (!sawPlayback && status.fetches === 0 && Date.now() - session.loadStartedAt > FETCH_TIMEOUT_MS) {
    await endCast({ osd: t('cast.err_firewall'), resumeLocal: true });
    return;
  }
  // **Fetched and still not playing**: the device is reading the file and
  // showing nothing, which is the failure that used to be perfectly silent —
  // no error frame, no state change, a black screen and a player convinced all
  // is well. Both transports can end up here, and neither reports it.
  if (!sawPlayback && status.fetches > 0 && Date.now() - session.loadStartedAt > START_TIMEOUT_MS) {
    if (cast.transport === 'dlna' && (await fallbackToCast('silent'))) return;
    await endCast({ osd: t('cast.stuck'), resumeLocal: true });
  }
}

/**
 * Move the session to the neighbouring queue entry and keep casting.
 *
 * The local player opens the file first and stays paused on it — the same
 * arrangement as the initial cast, and the reason the UI keeps working: tracks,
 * chapters, duration, the storyboard and the handback all read mpv, which has
 * to be on the file the television is playing. Only then is the new source
 * resolved and handed over, on the **live** session: a disconnect and a fresh
 * connect between episodes would blank the TV and re-launch the receiver.
 *
 * `auto` is the end-of-file caller, which respects the queue's auto-advance
 * preference; a button press does not.
 */
export async function castAdvance(
  offset: number,
  opts: { auto?: boolean } = {},
): Promise<boolean> {
  if (opts.auto && !playlist.autoAdvance) return false;
  // The folder's periodic look skips while the local player is paused, and it
  // is paused for the whole cast: look once now, or an episode that arrived
  // during the cast is not in the queue to advance to. "Past the end" is asked
  // of the queue itself, not of `neighbour`, which wraps under repeat-all.
  if (offset > 0 && player.playlistPos + offset >= playlist.entries.length) {
    const mine = session.attempt;
    const at = player.filePath;
    await growFolderQueue();
    // The look is a directory read: the cast it was for may have ended, or
    // another file or cast taken over, while it ran.
    if (!live(mine) || !cast.active || player.filePath !== at) return false;
  }
  const entry = neighbour(offset);
  // `neighbour` wraps under repeat-all, which on a one-entry queue answers with
  // the file that just finished; re-casting it is a legitimate repeat, so only
  // an empty answer stops us.
  if (!entry) return false;
  return castFollow(entry);
}

/// Hand a specific queue entry to the live session — the queue panel's click,
/// and what `castAdvance` resolves to.
export async function castFollow(entry: PlaylistEntry): Promise<boolean> {
  const device = session.currentDevice;
  if (!device || !cast.active) return false;

  const before = player.filePath;
  // The session this hand-over belongs to: a disconnect (or another start) while it waits for mpv
  // takes the next attempt number, and the television is not started again over it.
  const mine = session.attempt;
  session.advancing = true;
  cast.following++;
  try {
    await playEntry(entry);
    if (!live(mine)) return false;
    // Wait for mpv to actually be on the new file: everything below reads its
    // properties, and reading them a beat early describes the previous episode.
    // Its track list too (`tracksOf`), which arrives a beat after the path and the
    // duration: the conversion's sound track is chosen from it, and the previous
    // file's dub beside the film would refuse a file that has none.
    // Repeat-all on a one-entry queue opens the same file again: there the path does not move, and
    // that file's own track list is the right one.
    const same = entry.path === before;
    const arrived = () => {
      const path = player.filePath;
      return !!path && (same ? path === before : path !== before) && player.duration > 0 && player.tracksOf === path;
    };
    const deadline = Date.now() + FOLLOW_TIMEOUT_MS;
    while (!arrived() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60));
      if (!live(mine)) return false;
    }
    // Not there in time: what mpv describes now may still be the previous episode, and nothing of
    // it is handed to the television as the next one's. The session ends and says so.
    if (!arrived()) {
      if (live(mine) && cast.active) await endCast({ osd: t('cast.follow_timeout'), resumeLocal: false });
      return false;
    }
    await setProperty('pause', true).catch(() => {});
    if (!live(mine) || !cast.active) return false;
    // The next file is its own: a renderer refusing it may still go round by the Cast ladder, even
    // after the previous one used the session's fallback (or was converted).
    fellBack = false;
    // The start below takes the next attempt number. One that fails without ending the session
    // would leave the television on the previous file: it is ended here — unless something newer
    // (a seek, another start) has the session now, which is not this hand-over's to end.
    const child = session.attempt + 1;
    const ok = await castCurrentFile(device, { keepSession: true });
    if (!ok && live(child) && cast.active) await endKept(t('cast.err_load'));
    return ok;
  } finally {
    session.advancing = false;
    cast.following = Math.max(0, cast.following - 1);
  }
}


/// True while the session is moving itself to another queue entry.
///
/// The page ends a cast whenever a file is opened, because two playbacks at
/// once is never meant — and following the queue opens a file, so without this
/// the advance would kill the very session it is trying to carry forward.
export function castFollowing(): boolean {
  return session.advancing;
}

/// How long to wait for mpv to land on the next entry before handing whatever
/// it has to the television.
const FOLLOW_TIMEOUT_MS = 8000;

/**
 * The renderer took the file and could not play it — go round by the Cast
 * ladder instead of leaving a black screen, or, where nothing else can take
 * it, end the session and say why.
 *
 * This is the answer to the three ways `auto` can be wrong about DLNA, all of
 * which look the same from here: the container is listed but the codec inside
 * is not decodable, the device advertises less than it can and was picked for
 * the wrong reason, or a renderer-only device simply cannot take this file.
 * Rather than reason about which, the failure itself is the evidence — the
 * container is remembered as refused for this device *for this run*, so the
 * rest of the season does not repeat the attempt, and the ladder that names
 * its own refusals takes over.
 *
 * **When the Cast ladder refuses too, the session ends like every other one**
 * (`endCast`: the renderer stopped, local playback back where the television
 * was, the storyboard released, the record closed) with the real reason —
 * "the TV could not open this file (MPEG-4 in AVI)" — and not a promise of a
 * compatible copy that nothing is going to make. Then, for a picture the
 * conversion rung takes, the viewer is offered that.
 */
async function fallbackToCast(reason: 'refused' | 'silent'): Promise<boolean> {
  const device = session.currentDevice;
  const src = session.castSrcPath;
  if (!device || !src || fellBack) return false;
  fellBack = true;
  // The file the renderer refused: the offer after the session ends is about this one only.
  const file = player.filePath;
  // Before the first wait: no further poll reads the same failure while this one answers it.
  stopPoll();
  const mine = session.attempt;
  dlnaRefused.add(refusedKey(device, extensionOf(src)));

  const verdict = device.cast ? await castVerdict(src) : null;
  // Ended or replaced meanwhile: whoever did that has spoken.
  if (!live(mine)) return true;
  if (!verdict || verdict.kind === 'refuse') {
    console.warn(`cast: DLNA ${reason}, and no other transport takes the file`);
    const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
    const convertible = verdict?.kind === 'refuse' ? !!verdict.convert : (await conversionLimit()) === null;
    if (!live(mine)) return true;
    const why = cannotOpenText(video, extensionOf(src));
    // `endCast` takes the next attempt number before its first wait; a start that began while it
    // waited has taken a newer one, and the old device's offer is not made over it.
    const ended = session.attempt + 1;
    await endCast({ osd: why, resumeLocal: true });
    if (convertible && live(ended)) await offerConversion(device, why, false, file, { why: ['refused'], container: extensionOf(src) });
    return true;
  }

  console.warn(`cast: DLNA ${reason}, falling back to Chromecast`);
  await dlnaDisconnect().catch(() => {});
  if (!live(mine)) return true;
  showOsd(t(reason === 'silent' ? 'cast.dlna_silent' : 'cast.dlna_refused'), { sticky: true });
  lastFailure = null;
  // The start below takes the next attempt number; a newer start than that one has spoken.
  const child = session.attempt + 1;
  const ok = await castCurrentFile(device, { forceTransport: 'cast' });
  // A start that failed without ending the session (the receiver did not answer) is ended here,
  // with what it said — unless another start replaced it meanwhile, whose session this is not.
  if (!ok && live(child) && cast.active) await endCast({ osd: lastFailure ?? t('cast.dlna_refused_failed'), resumeLocal: true });
  return true;
}

/// What the last failed Cast start told the viewer, for the fallback to end the session with.
let lastFailure: string | null = null;

/// A start that cannot go on, with why. Inside a live session (the queue reached the file) the
/// session ends with it, so the television is not left playing the previous file — and the file open
/// here is not sought to that one's place; otherwise it is said.
async function cannotStart(keep: boolean, reason: string): Promise<false> {
  if (keep && cast.active) await endKept(reason);
  else showOsd(reason);
  return false;
}

/// End a live session the queue moved on from, for `reason`, leaving the file open here at its own
/// place (the television's clock is the previous file's) and playing again if the film was playing
/// before the session paused it. False: something newer had the session by then.
async function endKept(reason: string): Promise<boolean> {
  const file = player.filePath;
  const resume = session.resumeUnpaused;
  // `endCast` takes the next attempt number before its first wait.
  const ended = session.attempt + 1;
  await endCast({ osd: reason, resumeLocal: false });
  if (!live(ended)) return false;
  if (resume && file && player.filePath === file) await setProperty('pause', false).catch(() => {});
  return true;
}

/**
 * What the television is told the film is called — read in the same breath as the path a start
 * admitted, before its first wait, and never after one. A file the player reaches while the start
 * waits (the queue, a skip already on its way) would otherwise lend the receiver its own name, and
 * that file may be private. Nothing at all for a private source, and nothing when the player is not
 * on `path` any more.
 */
export function receiverTitle(path: string): string | null {
  if (player.filePath !== path || isPrivatePath(path)) return null;
  // mpv's own title only when it arrived for this path: right after a switch the mirror can still
  // hold the previous file's, private or not. Otherwise the name the path itself gives.
  return player.mediaTitle && player.mediaTitleOf === path ? player.mediaTitle : displayName(path);
}

// ---- Converting the picture.

/**
 * What made the conversion necessary, as `convert-memory.ts` remembers it: the refusal, the source
 * codec, the container (for a renderer's refusal), the shape and the picture's size — read from mpv,
 * nothing about the file's name. `null` for a device with no transport for a conversion.
 */
async function signatureOf(device: TvDevice, why: ConvertSignature['why'], container: string): Promise<ConvertSignature | null> {
  const target = convertTarget(device);
  if (!target) return null;
  // The size mpv gives is of the picture it plays; the conversion encodes FFmpeg's best one that is
  // not a cover (`convert.rs`), which may be another track in a file with several. There the size
  // describes nothing the encode is held to, so it is unknown: asked about, and never remembered.
  const several = player.tracksOf === player.filePath && player.pictureTracks > 1;
  const video = (await getProperty('video-format', 'string').catch(() => null)) ?? '';
  const width = several ? null : await dimension('video-params/w');
  const height = several ? null : await dimension('video-params/h');
  return convertSignature(why, video, container, target, width, height);
}

/// One side of the picture, or `null` when mpv did not give it — never 0, which would be the
/// smallest size class and let a remembered yes for a small picture cover a large one.
async function dimension(name: string): Promise<number | null> {
  const value = await getProperty(name, 'int64').catch(() => null);
  const n = value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The refusals a Cast start of `src` answers to, the one it is remembered under first. The
 * receiver's codec always; and, on a television with both transports whose renderer already failed
 * this container in this run (which is why the file goes over Cast at all), that refusal — the one
 * `fallbackToCast` offered the conversion under, and so the one a remembered yes may carry. Each is
 * matched as it was given: a `refused` yes still names its container.
 */
function castWhys(device: TvDevice, src: string): ConvertSignature['why'][] {
  return device.dlna && dlnaRefused.has(refusedKey(device, extensionOf(src))) ? ['refused', 'codec'] : ['codec'];
}

/// Whether a remembered yes covers the file open now under any of `whys`.
async function rememberedFor(device: TvDevice, whys: readonly ConvertSignature['why'][], container: string): Promise<boolean> {
  for (const why of whys) {
    const signature = await signatureOf(device, why, container);
    if (signature !== null && conversionAllowed(device, signature)) return true;
  }
  return false;
}

/**
 * Whether the queue may carry the session's conversion on to the file open now without asking. A
 * conversion the viewer said yes to in the dialog covers the rest of its cast, as it always has. One
 * that began from a remembered answer, with no question asked, covers only what that answer does
 * (`conversionAllowed`): a larger size class, another codec or another television asks again.
 */
async function withinRemembered(device: TvDevice, whys: readonly ConvertSignature['why'][], container: string): Promise<boolean> {
  if (!session.convertRemembered) return true;
  return rememberedFor(device, whys, container);
}

/**
 * "Convert for the TV?" — the conversion offered for a device, with the sentence that says why.
 * Only where it can happen: a device with a transport for it, and a machine with a hardware
 * encoder (a computer without one is told so instead). `speak`: the reason is said on the OSD as
 * well, when nothing else said it. `kind`: what raised it, for the remembered answer — a viewer who
 * allowed this kind of file (or every file) on this television is not asked again, and the conversion starts.
 */
async function offerConversion(
  device: TvDevice,
  reason: string,
  speak: boolean,
  file: string | null | undefined,
  kind: { why: readonly ConvertSignature['why'][]; container: string },
): Promise<boolean> {
  const path = player.filePath;
  const target = convertTarget(device);
  // `file`: the file the reason is about, when the offer comes after a wait — another one open
  // since is not offered with that file's reason.
  if (!path || (file !== undefined && file !== path)) return false;
  const mine = session.attempt;
  const encoder = target ? await castConvertEncoder().catch(() => null) : null;
  // Another start, or another file, while the encoder was looked for: the question is stale.
  if (!live(mine) || player.filePath !== path) return false;
  if (!target || !encoder) {
    showOsd(target ? `${reason}. ${t('cast.convert_no_encoder')}` : reason);
    return false;
  }
  // Remembered, when the viewer says so, under the first of the refusals that raised it.
  const signature = await signatureOf(device, kind.why[0], kind.container);
  if (!live(mine) || player.filePath !== path || !signature) return false;
  const allowed = await rememberedFor(device, kind.why, kind.container);
  if (!live(mine) || player.filePath !== path) return false;
  cast.offer = { device, reason, target, path, signature };
  // Allowed before for this television (or this kind of file on it): no question. `acceptConversion`
  // still leaves the dialog up when it cannot go ahead (a dub from a separate file is selected).
  if (allowed) return acceptConversion(null, true);
  if (speak) showOsd(reason);
  return false;
}

/// The viewer said yes: the session over the conversion — of the file it was asked about, and
/// nothing if the player has moved to another since, which the viewer is told. `remember`: what the
/// dialog's "don't ask again" was set to — this kind of file on this television, or every file on it
/// (`convert-memory.ts`), or `null` to ask next time; `remembered`: no question was asked, because one
/// was answered so.
export async function acceptConversion(remember: ConvertScope | null = null, remembered = false): Promise<boolean> {
  const offer = cast.offer;
  if (!offer) return false;
  const stale = () => {
    if (offer.path === player.filePath) return false;
    showOsd(t('cast.convert_stale'));
    return true;
  };
  // First, before anything about this file's tracks: an offer for another file is dropped, whatever
  // the file open now has selected.
  if (stale()) {
    cast.offer = null;
    return false;
  }
  // A dub beside the film cannot go with the converted picture: said, and the offer stays for the
  // viewer to pick one of the film's own tracks and accept again.
  if (selectedConvertAudio() === null) {
    showOsd(t('cast.convert_external_audio'));
    return false;
  }
  cast.offer = null;
  if (remember) allowConversion(offer.device, offer.signature, remember);
  // Offered inside a live session (the queue reached a file the television cannot decode): the
  // connection it has is used when it is the one the conversion goes over, and ended when not.
  const over = offer.target === 'ts' ? 'dlna' : 'cast';
  const same = cast.active && session.currentDevice === offer.device && cast.transport === over;
  // The session ended here left mpv paused: the new one hands back to what was before it.
  const resumeUnpaused = cast.active ? session.resumeUnpaused : undefined;
  if (cast.active && !same) {
    // `endCast` takes the next attempt number before its first wait; a start (or a stop) that came
    // while it waited has taken a newer one, and this answer does not override it.
    const ended = session.attempt + 1;
    await endCast({ osd: t('cast.converting'), resumeLocal: false });
    if (!live(ended)) return false;
    // The file may have changed while the session ended; `castConverted` reads the one open now.
    if (stale()) return false;
  }
  return castConverted(offer.device, offer.target, same, { resumeUnpaused, offered: offer.path, remembered });
}

/// The selected sound track as a conversion asks for it (`convertAudioIndex`): the film's first when
/// none is selected, `null` for a dub from a separate file, which a conversion cannot carry.
function selectedConvertAudio(): number | null {
  const selected = player.audioTracks.find((track) => track.selected);
  return selected ? convertAudioIndex(player.audioTracks, selected) : 0;
}

/// The viewer said no; the player stays as it was.
export function declineConversion(): void {
  cast.offer = null;
}

/// The session no longer plays a conversion (the queue moved to a file that needs none): its
/// encoder stops with it.
async function clearConversion(): Promise<void> {
  const had = session.conversion !== null || cast.converting;
  session.conversion = null;
  session.convertRemembered = false;
  session.convertOffset = 0;
  session.convertSeek = null;
  session.convertOf = null;
  cast.converting = false;
  cast.notice = null;
  if (had) await castConvertStop().catch(() => {});
}

/// The running conversion begun again at `time` — a DLNA seek, or another sound track (the stream
/// carries one), which the converted stream has no other way to take.
export async function restartConversion(time: number, audioIndex?: number): Promise<boolean> {
  const device = session.currentDevice;
  const target = session.conversion?.target;
  if (!device || !target || !cast.active || !restartsItsFile()) return false;
  return castConverted(device, target, true, { at: time, audioIndex: audioIndex ?? session.convertAudio, paused: pausedThrough() });
}

/// Whether a restart (a DLNA seek, another sound track) would begin the conversion again of the
/// file it was begun for. Not while the queue is moving the session (`advancing`), and not once mpv
/// has another file open: that file has not been through the queue's own check (`withinRemembered`,
/// the offer), and a restart would take the next attempt and convert it past that check. The seek
/// does nothing; the queue's hand-over decides the next file.
function restartsItsFile(): boolean {
  return !session.advancing && session.convertOf !== null && player.filePath === session.convertOf;
}

/// Whether the television is to stand paused once a restarted conversion plays: it is paused now,
/// or a restart that began paused has not reached it yet.
function pausedThrough(): boolean {
  return cast.paused || (cast.state === 'loading' && session.pauseAfterLoad);
}

/**
 * Cast over the conversion: the picture re-encoded on this machine while the television plays it,
 * from the local playhead (`src-skathi/src/cast/convert.rs` makes it; this is the session around
 * it). HLS for Cast, one MPEG-TS for DLNA. `keep`: the queue following inside a live session, or a
 * DLNA seek beginning the stream again — no new connection, and the remote stays a remote.
 *
 * Every exit path replaces the sticky popup, as the other starts do; a cancel is the casting
 * screen's or the menu's "Disconnect", which ends the session and the encoder with it.
 */
async function castConverted(
  device: TvDevice,
  target: 'hls' | 'ts',
  keep: boolean,
  opts: { at?: number; audioIndex?: number; paused?: boolean; resumeUnpaused?: boolean; offered?: string; remembered?: boolean } = {},
): Promise<boolean> {
  const mine = beginAttempt();
  session.convertAttempt = mine;
  session.pauseAfterLoad = opts.paused === true;
  await endSettled();
  if (!live(mine)) return false;
  const path = player.filePath;
  // Read with the path, before the next wait: see `receiverTitle`.
  const title = path ? receiverTitle(path) : null;
  // An accepted offer is for the file it was made for: one that changed — or closed — while an
  // earlier session was still being let go is not converted in its place, and that is said.
  if (opts.offered !== undefined && opts.offered !== path) {
    showOsd(t('cast.convert_stale'));
    return false;
  }
  if (!path) return false;
  // Begun by an answer (the dialog's, or a remembered one): which of the two decides how far the
  // queue may carry it (`withinRemembered`). Set here, once the previous session has settled and
  // before anything can begin this one again (`session.convertSeek`, the queue): a restart or the
  // queue keeps what began it, and one landing early must not find the dialog's wider yes.
  if (opts.offered !== undefined) session.convertRemembered = opts.remembered === true;
  // Counted among the film's own tracks, as the host counts them; a restart keeps the one the
  // conversion carries. A dub beside the film cannot be carried: refused, never swapped for another
  // track — and a live session the queue was following ends with the reason.
  const audioIndex = opts.audioIndex ?? selectedConvertAudio();
  if (audioIndex === null) return cannotStart(keep, t('cast.convert_external_audio'));
  const resolved = await resolveCastSource(path);
  if (!live(mine)) return false;
  if (!('src' in resolved)) return cannotStart(keep, 'refuse' in resolved ? resolved.refuse : t('cast.convert_incomplete'));
  const src = resolved.src;
  const dlna = target === 'ts';
  // No transport is tried after a conversion: it is already the last rung.
  fellBack = true;
  // A seek or the queue starting it again: the renderer reports the old stream stopping meanwhile,
  // which is not the end of the session.
  if (keep) stopPoll();
  session.currentDevice = device;
  cast.kind = deviceKind(device);

  if (!keep) {
    showOsd(t('cast.connecting', { name: device.name }), { sticky: true });
    try {
      if (dlna) await dlnaConnect({ device: device.dlna });
      else await castConnect({ device: device.cast });
    } catch (e) {
      console.warn('convert connect failed:', e);
      if (!live(mine)) return false;
      showOsd(t('cast.err_unreachable'));
      // Accepted in place of a live session, whose end left mpv paused for this one: with no session
      // after all, the film is handed back as that end would have — playing, if it was before.
      if (opts.resumeUnpaused && player.filePath === path) await setProperty('pause', false).catch(() => {});
      return false;
    }
    if (!live(mine)) return false;
    // A session this one replaced paused mpv itself: what the handback resumes to is what it was
    // before that session began.
    session.resumeUnpaused = opts.resumeUnpaused ?? !player.paused;
  }
  cast.transport = dlna ? 'dlna' : 'cast';
  if (dlna) suspendThumbs(true);
  cast.active = true;
  cast.deviceName = device.name;
  cast.converting = true;
  cast.state = keep && cast.remote ? 'loading' : 'preparing';
  cast.duration = player.duration;
  sawPlayback = false;
  session.castSrcPath = src;
  session.castDiskPath = null;
  session.castFolderUnknown = false;
  session.sessionHls = null;
  // DLNA cannot seek a stream that is being made: a seek begins it again at the target. Set before
  // the first wait and kept through a restart, so a second seek while one is starting begins yet
  // another (which supersedes this one) rather than reaching the renderer raw, on a clock that
  // counts from where the stream begins.
  // Bound to this file (`restartsItsFile`): a seek that lands once mpv is on the next queue item,
  // or while the queue is moving there, begins nothing.
  session.convertOf = path;
  session.convertSeek = dlna
    ? (time) => {
        if (restartsItsFile()) void castConverted(device, 'ts', true, { at: time, audioIndex: session.convertAudio, paused: pausedThrough() });
      }
    : null;
  const position = opts.at ?? player.timePos;
  cast.time = position;
  noteSession({ state: cast.state, error: null, fetches: 0 });

  // The local film goes on while the first seconds are encoded, as it does through a prepare. Started
  // without a question, it says why there was none.
  showOsd(t(opts.remembered ? 'cast.converting_remembered' : 'cast.converting'), { sticky: true });
  let info;
  try {
    info = await castConvertStart({ path: src, target, position, audioIndex });
  } catch (e) {
    console.warn('convert failed:', e);
    // Superseded (a newer start, a seek, the end of the session): whoever did that has spoken.
    if (live(mine)) await endCast({ osd: convertFailureText(String(e)), resumeLocal: true });
    return false;
  }
  if (!live(mine)) {
    // Made for a session that is gone, and nobody newer took the conversion over: it goes.
    if (session.convertAttempt === mine) void castConvertStop().catch(() => {});
    return false;
  }
  session.conversion = info;
  session.convertAudio = audioIndex;
  // A DLNA stream's offset is published once the renderer has the new stream (below): until then
  // its clock still counts from where the previous one began, and an end in between adds to that.
  if (!dlna) session.convertOffset = 0;
  cast.duration = info.duration;
  cast.notice = t(dlna ? 'cast.convert_note_dlna' : 'cast.convert_note');
  noteConversion(info, 0);

  // Only the file the conversion is of: another the player reached meanwhile keeps its own state.
  if (player.filePath === path) await setProperty('pause', true).catch(() => {});
  if (!live(mine)) return false;
  cast.state = 'loading';
  cast.time = dlna ? info.start : position;
  session.loadStartedAt = Date.now();
  const hidden = isPrivatePath(src) || isPrivatePath(path);
  session.castTitle = hidden ? null : title;
  try {
    if (dlna) {
      const mime = await dlnaLoadConverted({ title: session.castTitle, hidden });
      if (live(mine)) {
        session.convertOffset = info.start;
        noteMime(mime);
      }
    } else {
      await castLoadConverted({ position, title: session.castTitle, hidden });
    }
  } catch (e) {
    console.warn('converted load failed:', e);
    if (!live(mine) || loadSuperseded(String(e))) return false;
    // The last rung: a refusal here has nowhere further to go, and the record says where it was.
    const refusal = dlnaRefusal(String(e));
    if (refusal) noteRefusal(refusal.phase, refusal.mime);
    await endCast({ osd: t('cast.err_load'), resumeLocal: true });
    return false;
  }
  if (!live(mine)) return false;
  // A seek begins the stream again with Play; the television stays as the viewer left it, as the
  // transport's own seek keeps it (resume, seek, pause again).
  // Toggled again while a command was on its way: the latest choice is the one that stands.
  let paused: boolean = false;
  while (session.pauseAfterLoad !== paused) {
    const want: boolean = session.pauseAfterLoad;
    const done = await transportControl(cast.transport, { action: want ? 'pause' : 'play', value: null }).then(
      () => true,
      (e) => {
        console.warn('convert pause failed:', e);
        return false;
      },
    );
    if (!live(mine)) return false;
    // Refused: what the television does stays the poll's to report, and the wish is not retried.
    if (!done) break;
    paused = want;
  }
  if (paused) cast.state = 'paused';
  startPoll();
  return true;
}

/// One fallback per session: if the Cast ladder fails too, the viewer gets its
/// reason rather than a loop between two transports.
let fellBack = false;

/// A session that has not reported playback by now is not starting. Renderers
/// answer `TRANSITIONING` for a few polls on a good load and a Cast receiver
/// buffers, so this sits comfortably past both — it is the guard against the
/// failure with no error at all: the file accepted, fetched, and nothing on
/// screen.
const START_TIMEOUT_MS = 20_000;
