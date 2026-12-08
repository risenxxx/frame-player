/** The end of a session: the poll stops, the television lets go and mpv takes over at its position. */

import { castConvertStop, castForgetPrepared, castPrepareCancel, transportDisconnect } from '$host/cast';
import { command, setProperty } from '$host/mpv';

import { frameStepBeforeSeek, frameStepLoadToken } from '../frame-step.svelte';
import { showOsd } from '../osd.svelte';
import { player } from '../player.svelte';
import { suspendThumbs } from '../thumbs.svelte';
import { t } from '../i18n.svelte';
import { castCacheCapGb } from './prefs';
import { castRecord, noteSession } from './record';
import { cast, session } from './state.svelte';

export function stopPoll() {
  if (session.pollTimer !== null) {
    clearInterval(session.pollTimer);
    session.pollTimer = null;
  }
}

/// The end of a session still under way: from the moment the session stops being active to the
/// moment its connection is let go and its fields are cleared. A start waits for it
/// (`endSettled`), or that end would disconnect the new session's connection — the same transport
/// is one connection on the host — and clear what the new session had just set.
let ending: Promise<void> = Promise.resolve();

/// Resolves once no end of a session is under way.
export function endSettled(): Promise<void> {
  return ending;
}

/**
 * End the session and hand playback back to mpv.
 *
 * Every path through here raises a popup — this is what closes the sticky
 * "connecting" one on failures, per the OSD contract.
 */
export async function endCast(opts: {
  osd: string;
  resumeLocal: boolean;
  resumePaused?: boolean;
}): Promise<void> {
  // Whatever was in flight for this session (a start, a poll, a conversion) is no longer in charge.
  session.attempt++;
  // The file the session handed back belongs to: another opened while this end waits (for the
  // encoder, for the transport) is not sought to this one's place nor unpaused on its account.
  const file = player.filePath;
  // …nor the same path opened again: the path alone cannot tell that apart.
  const loaded = frameStepLoadToken();
  stopPoll();
  suspendThumbs(false);
  // A session that failed before its first poll still gets a record.
  if (!castRecord || castRecord.endedAt !== null) noteSession({ state: cast.state, error: null, fetches: 0 });
  noteSession(null, opts.osd);
  let ended!: () => void;
  const previous = ending;
  // Chained: two ends under way at once are both waited for.
  ending = new Promise<void>((resolve) => (ended = resolve)).then(() => previous);
  const wasActive = cast.active;
  // Raised before `active` falls, lowered once the transport is let go: what this session hid
  // from the television stays hidden while it can still show it.
  cast.closing++;
  cast.active = false;
  cast.state = 'idle';
  cast.deviceName = null;
  cast.kind = null;
  // A prepare still running dies with the session; harmless when none is.
  void castPrepareCancel().catch(() => {});
  // …and so does a conversion, a start still reading its file included. Awaited: a stop that
  // reached the host after the next start (a conversion offered and accepted right after this)
  // would end that one instead.
  let reported = 0;
  try {
    await castConvertStop().catch(() => {});
    reported = await transportDisconnect(cast.transport).catch(() => 0);
  } finally {
    cast.closing--;
  }
  // A converted DLNA stream begins at zero where the conversion began: its clock is relative.
  const lastTime = reported > 0 ? reported + session.convertOffset : 0;
  session.conversion = null;
  session.convertRemembered = false;
  session.convertOffset = 0;
  session.convertSeek = null;
  session.convertOf = null;
  cast.converting = false;
  session.airplayLive = false;
  // The prepared copy of a private file must not outlive its session, and
  // with the cache set to "keep nothing" neither does anyone else's; a public
  // one otherwise stays cached so re-casting it is instant. (HLS sessions are
  // cleaned Rust-side with the server.)
  if (session.preparedPath && (session.preparedHidden || castCacheCapGb() === 0)) {
    void castForgetPrepared({ path: session.preparedPath }).catch(() => {});
  }
  session.preparedPath = null;
  session.preparedHidden = false;
  // Where the file lies is what Now Playing's veil reads for as long as a transport is being let go:
  // with another end still under way these stay, and that one clears them.
  if (cast.closing === 0) {
    session.castSrcPath = null;
    session.castDiskPath = null;
    session.castFolderUnknown = false;
  }
  session.castTitle = null;
  session.sessionHls = null;
  session.dlnaSubPath = null;
  session.airplayHls = null;
  cast.airplayTracks = false;
  cast.notice = null;
  session.airplayReceiver = null;
  session.currentDevice = null;
  cast.transport = 'cast';
  showOsd(opts.osd);
  try {
    const same = () => player.hasFile && player.filePath === file && frameStepLoadToken() === loaded;
    if (!wasActive || !opts.resumeLocal || !same()) return;
    const target = lastTime > 0 ? lastTime : cast.time;
    // The frame stepper may have left mpv decoding backward when the cast began.
    // Refused, mpv is still backward: neither the seek nor the resume is sent,
    // since either would run backward.
    const forward = await (frameStepBeforeSeek() ?? Promise.resolve()).then(
      () => true,
      () => false,
    );
    // Checked again after that wait, which a turn forward makes real.
    if (forward && same() && target > 0 && Number.isFinite(target)) {
      await command('seek', [target, 'absolute']).catch(() => {});
    }
    const unpause = forward && session.resumeUnpaused && !opts.resumePaused && same();
    if (unpause) {
      await setProperty('pause', false).catch(() => {});
    }
  } finally {
    // Let go, cleared and handed back: a start waiting for this end may begin — not before the
    // handback, whose seek and unpause would otherwise land on the session that start makes.
    ended();
  }
}

/** The user's own "continue here" action. */
export async function disconnectCast(): Promise<void> {
  await endCast({ osd: t('cast.stopped'), resumeLocal: true });
}
