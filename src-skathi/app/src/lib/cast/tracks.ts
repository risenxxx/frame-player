/** A track picked in the player while a television plays: each transport answers it its own way. */

import { castForgetPrepared, castLoad, dlnaLoad } from '$host/cast';

import { isTextSub } from '../airplay-choice';
import { isPrivatePath } from '../history.svelte';
import { t } from '../i18n.svelte';
import { showOsd } from '../osd.svelte';
import { player, type Track } from '../player.svelte';
import { airplaySwitch } from './airplay';
import { dlnaRefusal, loadSuperseded } from './devices';
import { endCast } from './handback';
import { convertAudioIndex } from './conversion';
import { CAST_AUDIO_COPY } from './ladder';
import { prepareForCast, prepareHls } from './prepare';
import { noteMime, noteRefusal } from './record';
import { restartConversion } from './session';
import { cast, session } from './state.svelte';

/// Whether the television refuses this sound track (`castSwitchAudio` says so): a converted stream
/// carries only the film's own tracks, never a dub from a separate file.
export function castRefusesAudio(track: Track): boolean {
  return cast.remote && !!session.conversion && convertAudioIndex(player.audioTracks, track) === null;
}

/**
 * Switch the TV to another audio track mid-session.
 *
 * The prepared file carries exactly one audio track, so this is a re-prepare
 * from the original source with the new track (instant when that variant is
 * already cached) and a LOAD at the TV's current position. `cast.state` is
 * deliberately left alone: the TV keeps playing the old track while ffmpeg
 * runs, and flipping to 'preparing' would hand the whole UI back to the paused
 * local player mid-cast.
 */
export async function castSwitchAudio(track: Track): Promise<void> {
  const src = session.castSrcPath;
  if (!cast.remote || !src) return;
  // A converted stream carries one sound track, the one chosen when it began, on either
  // transport: another is a conversion begun again from where the television is, with it. Never a
  // prepare, which copies the picture the television could not decode in the first place.
  if (session.conversion) {
    const index = convertAudioIndex(player.audioTracks, track);
    // The local switch to it stays quiet (`castRefusesAudio`), so this is what is left on screen.
    if (index === null) {
      showOsd(t('cast.convert_external_audio'));
      return;
    }
    showOsd(track.parts ?? track.label);
    await restartConversion(cast.time, index);
    return;
  }
  // Over DLNA the renderer got the original file with every track in it, so the
  // choice is the television's own and ours to stay out of — re-sending the
  // file to change it would restart playback for nothing.
  if (cast.transport === 'dlna') {
    showOsd(t('cast.track_on_tv'));
    return;
  }
  if (cast.transport === 'airplay') {
    await airplaySwitch({ audio: track });
    return;
  }
  const codec = track.codec?.toLowerCase() ?? null;
  const transcode = !(codec && CAST_AUDIO_COPY.includes(codec));
  const audioIndex = Math.max(0, player.audioTracks.indexOf(track));
  const channels = track.channels ?? 6;
  const hidden = isPrivatePath(src);
  const previous = session.preparedPath;
  // The session this switch belongs to, and what its receiver was told the film is called: a session
  // that ended or was replaced while the copy was made gets nothing of it.
  const mine = session.attempt;
  const title = session.castTitle;
  // The kind of copy is fixed now: a session that replaces this one may be HLS while this copy is an MP4.
  const progressive = !session.sessionHls;
  try {
    // The switch follows the session's transport: an HLS session gets a fresh
    // rendition (the displaced session dir is cleaned by cast_load Rust-side),
    // a progressive one re-prepares the MP4 (cached per track).
    const prepared = session.sessionHls
      ? await prepareHls(src, transcode, audioIndex, channels, session.sessionHls === 'fmp4')
      : await prepareForCast(src, transcode, audioIndex, channels);
    if (!cast.active || session.attempt !== mine) {
      // Made for a session that is gone: a private copy is not left in the cache.
      if (progressive && hidden) void castForgetPrepared({ path: prepared }).catch(() => {});
      return;
    }
    await castLoad({
      path: prepared,
      position: cast.time,
      title: hidden ? null : title,
      hidden,
      hls: session.sessionHls,
    });
    // Another session took over while the copy was loaded: the copy is not this one's to record, and
    // a private one is let go now rather than left behind.
    if (session.attempt !== mine) {
      if (progressive && hidden) void castForgetPrepared({ path: prepared }).catch(() => {});
      return;
    }
    if (!session.sessionHls) {
      session.preparedPath = prepared;
      session.preparedHidden = hidden;
      // The variant just replaced must not linger for a private file; a public
      // one stays cached for switching back.
      if (hidden && previous && previous !== prepared) {
        void castForgetPrepared({ path: previous }).catch(() => {});
      }
    }
    showOsd(track.parts ?? track.label);
  } catch (e) {
    console.warn('castSwitchAudio failed:', e);
    if (session.attempt !== mine || loadSuperseded(String(e))) return;
    // The session survives on the old track; the popup must still be replaced.
    if (cast.active) showOsd(t('cast.prepare_failed'));
  }
}

/// A subtitle picked while a television plays. Only AirPlay's HLS rendition
/// carries one there; an image subtitle cannot go, and is said so.
export async function castSwitchSub(track: Track | null): Promise<void> {
  // A converted picture carries no subtitle, and the file the television could not decode is not
  // sent again to give it one.
  if (cast.remote && session.conversion) {
    if (track) showOsd(t('cast.convert_no_subs'));
    return;
  }
  if (cast.remote && cast.transport === 'dlna') {
    await dlnaSwitchSub(track);
    return;
  }
  if (!cast.remote || cast.transport !== 'airplay') return;
  if (track && !isTextSub(track)) {
    showOsd(t('cast.airplay_sub_image'));
    return;
  }
  await airplaySwitch({ sub: track });
}

/**
 * A subtitle picked in the player while a DLNA renderer plays. An external
 * one is news to the television, so the file goes again with it, from where
 * the television is — the one way to tell a renderer about a subtitle is the
 * metadata of a load. Anything else is the television's own to switch: the
 * file's subtitles are in its menu already, and so is turning them off.
 */
async function dlnaSwitchSub(track: Track | null): Promise<void> {
  const src = session.castSrcPath;
  if (session.conversion) return;
  const next = track?.external && track.path && isTextSub(track) ? track.path : null;
  if (!next || !src) {
    showOsd(t('cast.sub_on_tv'));
    return;
  }
  if (next === session.dlnaSubPath) return;
  const hidden = isPrivatePath(src);
  // The session this reload belongs to: a reply that arrives after the queue (or anything else)
  // started another one says nothing about it.
  const mine = session.attempt;
  session.dlnaSubPath = next;
  // The load begins with a Stop, and the poll must not read that as the
  // viewer stopping the film — the same guard as moving to the next episode.
  session.advancing = true;
  try {
    const mime = await dlnaLoad({
      path: src,
      position: cast.time,
      title: hidden ? null : session.castTitle,
      hidden,
      subtitle: next,
    });
    if (session.attempt !== mine) return;
    noteMime(mime);
    showOsd(track!.parts ?? track!.label);
  } catch (e) {
    console.warn('dlna subtitle switch failed:', e);
    session.advancing = false;
    // A newer load (another subtitle picked, the queue) took the renderer over: nothing ended.
    if (session.attempt !== mine || loadSuperseded(String(e))) return;
    // A reload the renderer refused says so in the report, with the MIME this load offered.
    const refusal = dlnaRefusal(String(e));
    if (refusal) noteRefusal(refusal.phase, refusal.mime);
    if (cast.active) await endCast({ osd: t('cast.err_load'), resumeLocal: true });
  } finally {
    session.advancing = false;
  }
}
