/** What an issue report says about the current or the last session. */

import type { ConvertInfo } from '$host/cast';

import { conversionText } from './conversion';
import { cast, session, type CastStatusMsg, type CastVerdict, type TvDevice, type Transport } from './state.svelte';

/**
 * The current or the last session, as an issue report describes it: the
 * transport, the device by its **model** — what the device announces itself
 * as (`md` for Cast, `modelName` for DLNA, `model` for AirPlay), which the
 * rules record behaviour by — and never by the name somebody gave it, what it
 * said it can do, and the last state it reported. Kept after the session ends:
 * a report is usually collected right after something went wrong.
 */
export interface CastRecord {
  transport: Transport;
  model: string;
  /// Which protocols the row had, and what each said it accepts.
  capabilities: string;
  container: string | null;
  /// The decision the session ran on — the Cast ladder's for Cast, AirPlay's for AirPlay, and for
  /// DLNA its own (the file as it is, or converted): the Cast verdict says nothing about a renderer.
  verdict: string | null;
  /// The MIME type the renderer was given (DLNA), as negotiated against what it advertises.
  mime: string | null;
  /// The conversion, when the picture was converted: encoder, shape, speed.
  conversion: string | null;
  state: string;
  error: string | null;
  fetches: number;
  startedAt: number;
  endedAt: number | null;
  /// What the session ended with, as the viewer was told.
  ending: string | null;
}

export let castRecord: CastRecord | null = null;

export function lastCastSession(): CastRecord | null {
  return castRecord;
}

function deviceCapabilities(device: TvDevice | null): string {
  if (!device) return '';
  const parts: string[] = [];
  if (device.airplay) parts.push('AirPlay (the system route)');
  if (device.cast) {
    const video = device.cast.video;
    parts.push(`Cast (video out: ${video === undefined || video === null ? 'not announced' : video ? 'yes' : 'no'})`);
  }
  if (device.dlna) {
    const video = device.dlna.mimes.filter((m) => m.startsWith('video/'));
    parts.push(
      `DLNA (${device.dlna.mimes.length} formats${video.length ? `; video: ${[...new Set(video)].join(' ')}` : ''}${device.dlna.rendering_url ? '; volume control' : ''})`,
    );
  }
  return parts.join(' + ');
}

function verdictText(v: CastVerdict | null | undefined): string | null {
  if (!v) return null;
  if (v.kind === 'refuse') return `refuse (${v.reason})`;
  return `${v.kind}${v.transcodeAudio ? ' + audio transcode' : ''}`;
}

export function noteSession(status: Pick<CastStatusMsg, 'state' | 'error' | 'fetches' | 'model'> | null, ending?: string) {
  if (!castRecord || castRecord.endedAt !== null) {
    if (!status) return;
    castRecord = {
      transport: cast.transport,
      model: '',
      capabilities: '',
      container: null,
      verdict: null,
      mime: null,
      conversion: null,
      state: status.state,
      error: null,
      fetches: 0,
      startedAt: Date.now(),
      endedAt: null,
      ending: null,
    };
  }
  const r = castRecord;
  r.transport = cast.transport;
  if (status?.model) r.model = status.model;
  else if (session.currentDevice && !session.currentDevice.airplay) r.model = session.currentDevice.model;
  if (session.currentDevice) r.capabilities = deviceCapabilities(session.currentDevice);
  if (cast.plan) {
    r.container = cast.plan.container;
    if (r.transport === 'dlna') r.verdict = session.conversion ? 'dlna: converted' : 'dlna: the file as it is';
    else if (session.conversion) r.verdict = 'cast: converted';
    else r.verdict = verdictText(r.transport === 'airplay' ? cast.plan.airplayVerdict : cast.plan.verdict);
  }
  if (status) {
    r.state = status.state;
    r.error = status.error;
    r.fetches = status.fetches;
  }
  if (ending !== undefined) {
    r.endedAt = Date.now();
    r.ending = ending;
  }
}

/// The MIME type a DLNA renderer was sent the file as (`null` when the load failed before one).
export function noteMime(mime: string | null): void {
  if (!mime) return;
  if (!castRecord || castRecord.endedAt !== null) noteSession({ state: cast.state, error: null, fetches: 0 });
  if (castRecord) castRecord.mime = mime;
}

/// The conversion the session plays, with the encoder's speed once one was reported.
export function noteConversion(info: ConvertInfo, speed: number): void {
  if (!castRecord || castRecord.endedAt !== null) noteSession({ state: cast.state, error: null, fetches: 0 });
  if (castRecord) castRecord.conversion = conversionText(info, speed);
}

/// A DLNA load the renderer refused: where (`set_uri`, `play`) and the MIME type it was offered.
export function noteRefusal(phase: string, mime: string): void {
  noteMime(mime);
  if (castRecord) castRecord.error = `refused at ${phase}`;
}
