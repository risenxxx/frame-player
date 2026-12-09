/**
 * Playback as one thing, whichever machine is decoding it.
 *
 * The player has two transports for the same film: mpv on this machine, or a
 * television that fetched the file for itself. Nearly everything above the
 * transport — the control row, the end-of-file offer, the chapter list, the
 * queue, the hotkeys, the taskbar — asks the same handful of questions of
 * either one: where is the position, how long is the file, is it paused, how
 * loud is it, and what is this session allowed to do at all.
 *
 * Asking them per call site is what this module replaces, and the reason is
 * measured rather than aesthetic. The rule was "while `cast.remote`, read
 * `cast.time` rather than mpv's, and act with `castSeek`", and it was written
 * down precisely because places kept being written without it: the chapter
 * list, the skip button, the skip guard and the Windows taskbar progress were
 * each found afterwards, by a viewer, one at a time. **A missed branch costs
 * no error, no warning and no failed check** — mpv is parked *paused* on the
 * frame it handed over, so its mirrors do not look wrong, they look frozen at
 * a plausible value, which is the same thing as a film that is not moving.
 *
 * What this deliberately does NOT cover is the seekbar gesture. A local drag
 * is a stream of preview seeks with an exact/keyframe probe behind it; a
 * remote one is a single command on release, because every preview would cost
 * the television seconds of buffering. Hiding that behind a shared `seek()`
 * would leave the caller unable to see what a gesture costs, which is the one
 * thing that code exists to reason about — so those branches stay written out
 * in `seek.svelte.ts`, and that module deliberately stays *below* this one in
 * the import graph (it is imported here, never the other way round; going the
 * other way is a cycle through `step-engine`).
 *
 * **The same verbs are where a shared room is told what happened**, and that is
 * the whole of "watching together picks up new features by design". A verb is
 * already the mandated route for a button, a menu row, a hotkey and a gesture —
 * that is why it exists — so publishing from here means a control added next
 * year is shared without anybody remembering to share it. What guards the
 * *other* direction, an action that must never leave this machine, is
 * `SYNC_BEHAVIOR` at the bottom: a `Record<ActionId, …>`, so a new action does
 * not compile until somebody has said which kind it is. Exactly the device
 * `CAST_BEHAVIOR` already is, for exactly the same failure — every casting bug
 * this module exists for was an omission.
 *
 * Applying what *arrives* is deliberately not here. It goes to mpv directly,
 * from `sync/apply.svelte.ts`, and it must: a remote timeline is not a viewer's
 * gesture, so it may not raise an OSD, pause a drag, or be published back. Same
 * distinction the player already draws between `applyProperty` sweeping a stale
 * mirror and the `property` hook acting on a real event.
 *
 * Dependency direction, as everywhere: this reads `player`, `cast` and the sync
 * *leaf*, and none of them may read it.
 */

import { command, getProperty } from '$host/mpv';

import {
  cast,
  castAdvance,
  castFollow,
  castNudgeVolume,
  castSeek,
  castSeekBy,
  castSetVolume,
  castUnmute,
  castToggleMute,
  castTogglePause,
} from './cast.svelte';
import { holdDuring, holdFor, publishCount, publishState, roomMoveCount, wire } from './sync/wire.svelte';
import { beforeClose } from './before-close';
import { raiseCurtain } from './curtain.svelte';
import { formatTime } from './format';
import { nextSpeed } from './speed';
import { t } from './i18n.svelte';
import type { ActionId } from './keys.svelte';
import { showOsd } from './osd.svelte';
import {
  type Chapter,
  setSpeed as mpvSetSpeed,
  chapterAt,
  chapterTitle,
  jumpChapter,
  player,
  positionNow,
  seekChapter,
  setVolume as mpvSetVolume,
  toggleMute as mpvToggleMute,
  unmute as mpvUnmute,
} from './player.svelte';
import { type PlaylistEntry, playEntry } from './playlist.svelte';
import { seek, seekPercent, seekRelative } from './seek.svelte';
import { stepBy, togglePlayback } from './step-engine.svelte';

/**
 * The scale the volume bar and the volume keys speak, on both transports.
 *
 * mpv's own ceiling is `VOLUME_MAX` (200) and the bar has always stopped at
 * 100; a receiver has no amplification range at all, so for it 100 *is* the
 * ceiling rather than a point on the way to anything. One scale is what lets
 * one slider and one key step serve both.
 */
export const VOLUME_SCALE = 100;

/**
 * Something a session can or cannot do.
 *
 * Two of these are genuine per-device facts — a receiver may declare its
 * volume fixed or never report one, and over DLNA the file went across with
 * every track in it, so which one plays is the television's own choice and
 * unreadable from here. The rest are the local decoder's: while the television
 * owns playback there is no decoded frame on this machine to step, zoom, save
 * or slow down, so acting on mpv would move a player nobody is watching.
 */
export type Feature =
  | 'volume'
  | 'trackChoice'
  | 'subChoice'
  | 'speed'
  | 'frameStep'
  | 'zoom'
  | 'loop'
  | 'delays'
  | 'screenshot'
  | 'trash'
  | 'picture'
  | 'audioMix'
  | 'leveling'
  | 'secondSub';

class Playback {
  /// The television owns playback and this window is a remote. False while
  /// connecting or preparing — there local playback deliberately keeps
  /// running, and everything below must keep reading and driving mpv.
  get remote(): boolean {
    return cast.remote;
  }

  /// A session exists at all, handed over or not. The queue follows *this*,
  /// not `remote`: a session still preparing is still a session, and letting
  /// the next episode open locally under it is how the two ends come apart.
  get session(): boolean {
    return cast.active;
  }

  get position(): number {
    return cast.remote ? cast.time : player.timePos;
  }

  get duration(): number {
    return cast.remote ? cast.duration : player.duration;
  }

  /// Parked on the last frame counts as paused: mpv sets `pause=yes` itself at
  /// eof (`keep-open=always`), so the two are one state wearing two mirrors.
  get paused(): boolean {
    return cast.remote ? cast.paused : player.paused || player.eofReached;
  }

  /// 0..`VOLUME_SCALE` on either transport. Locally these are mpv's own volume
  /// units, where 100 is unity — a value above it can only arrive from the
  /// viewer's own mpv.conf, and the bar pins at its maximum as it always has.
  get volume(): number {
    return cast.remote ? cast.volume * VOLUME_SCALE : player.volume;
  }

  /// "Shows as silent", which locally includes a volume dialled to zero — that
  /// is what the icon has always meant and it is what the viewer sees. Not the
  /// mute a scrub puts on for itself (`seek.gestureMuted`): the volume bar
  /// dropped to zero for every wheel seek.
  get muted(): boolean {
    if (cast.remote) return cast.muted;
    return (player.muted && !seek.gestureMuted) || player.volume === 0;
  }

  /// Which chapter the film is actually in.
  ///
  /// mpv's `chapter` mirror is frozen at the handoff while casting, so the
  /// list highlighted whichever chapter the film happened to be on when the
  /// cast started and never moved again. The chapter *list* is local knowledge
  /// about the same file and stays valid; only the position has to come from
  /// whoever is playing.
  get chapterIndex(): number {
    return cast.remote ? (chapterAt(cast.time)?.index ?? -1) : player.chapterIndex;
  }

  /// What this session can do. Read by the controls to disable themselves and
  /// by the hotkey table to refuse out loud — one answer, so a button and its
  /// key cannot disagree about whether something is available.
  get can(): Record<Feature, boolean> {
    const remote = cast.remote;
    return {
      volume: !remote || cast.volumeAdjustable,
      trackChoice: !remote || cast.transport !== 'dlna',
      // Over AirPlay a subtitle reaches the set only inside the HLS rendition;
      // on the MP4 copy (the "original" mode, or a receiver that refused HLS)
      // a pick would change only the paused player behind the casting screen.
      subChoice: !remote || cast.transport !== 'airplay' || cast.airplayTracks,
      speed: !remote,
      frameStep: !remote,
      zoom: !remote,
      loop: !remote,
      delays: !remote,
      screenshot: !remote,
      // `active`, not `remote`, and the one entry that says so: while a session
      // is even being prepared the television may be about to fetch this very
      // file from our server, and a file taken off the disk under it is a cast
      // that fails for a reason nobody on the sofa can see.
      trash: !cast.active,
      // Adjusts the frame mpv draws, and while the television plays there is none.
      picture: !remote,
      // Mixed by the local decoder, and the television plays one track of its
      // own. `active`, like `trash`: a mix started while a session is being
      // prepared would be handed a file whose audio the receiver never hears.
      audioMix: !cast.active,
      // A filter on the local decoder's output; the television decodes its own.
      leveling: !remote,
      // Drawn by the local decoder: a television is sent one subtitle track.
      secondSub: !remote,
    };
  }
}

export const playback = new Playback();

// ---- Verbs ------------------------------------------------------------------
// Each of these is the whole of a decision that used to be made at every call
// site. A caller says what the viewer asked for; who answers is not its
// business — and, when a room is watching, who else hears about it is not its
// business either.

/**
 * Tell the room where this gesture put the film.
 *
 * Every caller passes what it *intends*, never what the mirrors currently say:
 * an mpv command is asynchronous, so at the moment a verb runs `player.paused`
 * and `player.timePos` still describe the state the gesture is about to leave.
 * Publishing those would send the room the previous position — and, since the
 * relay stamps whatever arrives, would then drag everybody back to it.
 *
 * Where no position is given — a pause, a speed change — the *extrapolated* one
 * is used rather than the mirror, for the same reason the reconciler reads it:
 * `time-pos` is an event, so the mirror is tens of milliseconds behind, and
 * publishing it tells the room the film is further back than it is.
 */
function share(next: { paused?: boolean; position?: number; speed?: number }) {
  // Not while this viewer watches something else: it would move the room's
  // film to a position in theirs.
  if (!wire.shared) return;
  publishState(
    next.paused ?? playback.paused,
    clampPosition(next.position ?? (cast.remote ? playback.position : positionNow())),
    // The room's speed, never mpv's: while this player is catching up with
    // the room its `speed` is the *bent* one, and a pause or a seek pressed in
    // that window used to publish it as what the room runs at. Every peer then
    // corrected around the new base — up to ten per cent on top of it — and the
    // next gesture published that, so a room ratcheted itself to 1.14× with
    // nobody having touched the speed.
    next.speed ?? (wire.timeline.speed || 1),
  );
}

function clampPosition(pos: number): number {
  const end = playback.duration;
  return Math.max(0, end > 0 ? Math.min(end, pos) : pos);
}

export function togglePause() {
  if (refusedByRoom()) return;
  const paused = !playback.paused;
  if (cast.remote) castTogglePause();
  else void togglePlayback();
  share({ paused });
}

/// Relative seek. `precise` is a local concept — it asks for an exact seek
/// where the coarse step may land on a keyframe — and the television has no
/// such distinction, so it is simply ignored there.
export function seekBy(delta: number, precise = false) {
  if (refusedByRoom()) return;
  if (cast.remote) castSeekBy(delta);
  else seekRelative(delta, precise);
  // The intended landing rather than the observed one: a coarse arrow may land
  // on a keyframe up to a GOP away, and telling the room about *that* would
  // make everyone else's position depend on this machine's codec.
  share({ position: playback.position + delta });
}

/// A jump to a fraction of the file: the digit keys, Home and End. Local
/// playback goes through `seekPercent`, which carries the exact/keyframe
/// probe; the remote one is a single command.
///
/// End stops a few seconds short on the television rather than landing on the
/// last frame, which a receiver reads as the file being over.
export function seekFraction(percent: number) {
  if (refusedByRoom()) return;
  if (!cast.remote) {
    seekPercent(percent);
    share({ position: (playback.duration * Math.min(100, Math.max(0, percent))) / 100 });
    return;
  }
  const total = cast.duration;
  const target = percent >= 100 ? Math.max(0, total - 5) : (total * percent) / 100;
  castSeek(target);
  share({ position: target });
}

/// A jump to a time in the file: the skip button over an opening found by its
/// sound (`skip-detect.svelte.ts`), which has a time and no chapter to go to.
export function seekToTime(target: number) {
  if (refusedByRoom()) return;
  if (!cast.remote) {
    if (playback.duration <= 0) return;
    seekPercent((target / playback.duration) * 100);
  } else {
    castSeek(target);
  }
  share({ position: target });
}

/// Go to a chapter by its entry in the list.
///
/// Locally this is mpv's `chapter` property rather than a seek to the
/// chapter's time, and that is not a detail: with ordered chapters (MKV) the
/// content can live in another file entirely and only mpv's own chapter seek
/// follows that. Remotely there is no such thing to follow — the television
/// was handed one file — so it is a seek to the timestamp, and the popup is
/// raised here because `seekChapter` raises its own and the two paths owe the
/// viewer the same feedback.
export function jumpToChapter(chapter: Chapter) {
  if (refusedByRoom()) return;
  if (!cast.remote) {
    seekChapter(chapter.index);
  } else {
    castSeek(chapter.time);
    showOsd(chapterTitle(chapter), { sub: formatTime(chapter.time) });
  }
  // The chapter's timestamp, not its index. Ordered chapters (MKV) can put the
  // content in another file entirely, so an index means something only to a
  // player holding this exact release — and the room may not be.
  share({ position: chapter.time });
}

/// Previous/next chapter, clamped at both ends: mpv's own `add chapter ±1`
/// walks off into the neighbouring playlist entry, and "previous chapter"
/// opening the previous episode is not what the key says.
export function stepChapter(dir: 1 | -1) {
  if (refusedByRoom()) return;
  if (!cast.remote) {
    jumpChapter(dir);
    return;
  }
  const list = player.chapters;
  if (!list.length) return;
  // The half-second tolerance is the remote path's own: a position a moment
  // short of a boundary counts as being past it, so "next" from just before a
  // chapter start does not land back where it already is.
  const here = list.filter((c) => c.time <= cast.time + 0.5).length - 1;
  const target = dir === 1 ? here + 1 : here - 1;
  if (target >= list.length) return;
  jumpToChapter(list[Math.max(0, target)]);
}

/// Previous/next entry in the queue.
///
/// `session`, not `remote`: during the prepare rung local playback is still
/// what the viewer sees, but the queue is the *session's* — advancing it
/// locally there would leave the television being handed a file the player has
/// already moved off. That guard used to be spelled two different ways in
/// three places (the buttons said `active`, the keys said `remote`), which is
/// exactly the drift a verb exists to end.
export function advance(dir: 1 | -1) {
  if (refusedByRoom()) return;
  if (cast.active) {
    void castAdvance(dir);
    return;
  }
  // Dark first, then the command: see curtain.svelte.ts. The poster of the file
  // being left is taken meanwhile (before-close.ts).
  void Promise.all([raiseCurtain(), beforeClose()]).then(() => command(dir === 1 ? 'playlist-next' : 'playlist-prev', []));
}

/// Open a specific queue entry — the panel's rows, and Enter on the end screen.
/// How long after the last frame step its position goes to the room: a held key
/// steps several times a second, and the room is told where it stopped.
const STEP_SHARE_MS = 250;
/// How long the reconciler leaves a step alone before it is published — at
/// least a second, so a step in a playing room is not undone before the room
/// has heard of it.
const STEP_HOLD_MS = 1000;
let stepShareTimer: ReturnType<typeof setTimeout> | undefined;
/// Which step a scheduled publication belongs to: the latest one that was
/// accepted. A publication of an earlier step — its timer, or its read of the
/// position still in flight — must not land after a newer step and send the
/// room a frame it has already left.
let stepGen = 0;
/// Steps pressed and not yet finished (or turned away). While one runs, a
/// pending publication waits for it rather than sending the frame it is about
/// to leave; if it turns out to have been turned away (a step still busy),
/// the earlier publication goes out after all.
let stepsInFlight = 0;
/// What had happened when the run of steps under way began — this player's
/// publications, the other members' moves, the film — kept from its first
/// press until the run is published or dropped. Not each press's own: a held
/// key steps several times a second and keeps the reconciler off all along, so
/// another member's seek between two presses never reaches this player, and a
/// later press taking it as the baseline published a frame counted from where
/// the room no longer was — undoing that seek for everybody.
let stepRun: { since: number; moves: number; film: string } | null = null;

/**
 * A frame forward or back, and in a room the room's: the frame a member stepped
 * to is the frame the room pauses on. mpv pauses for a step, so what is
 * published is a pause at the frame reached, once the steps stop
 * (`STEP_SHARE_MS`). Until then the reconciler stands down (`holdFor`): in a
 * playing room it would otherwise unpause this player and seek it back before
 * the pause had reached anybody.
 */
export async function stepFrame(delta: number) {
  if (refusedByRoom()) return;
  if (!wire.shared) {
    stepRun = null;
    await stepBy(delta);
    return;
  }
  // Held for the whole step (the stepper may wait seconds for mpv), then for
  // `STEP_HOLD_MS` after it.
  // What has happened by the time the run of steps began (`stepRun`): a play,
  // a seek or anything else published after it supersedes its pause — and so
  // does another member's seek, Play, Pause or film (`roomMoveCount`),
  // including one that arrives while a step is still running or between two
  // presses of a held key. Read before the first step, not after it, or a move
  // made during it would be the baseline. And the film it was on: the room
  // changing film within the delay must not have this pause land on the new
  // one, at the old one's position.
  stepRun ??= { since: publishCount(), moves: roomMoveCount(), film: JSON.stringify(wire.timeline.content) };
  const { since, moves, film } = stepRun;
  stepsInFlight += 1;
  let accepted = false;
  try {
    accepted = await holdDuring(stepBy(delta));
  } finally {
    stepsInFlight -= 1;
  }
  if (!wire.shared) {
    stepRun = null;
    return;
  }
  // Turned away: the step that is running publishes when it ends. With none
  // running (no file) there is no run to keep — its baseline would outlive the
  // press and turn away the publication of the next run, however much later.
  if (!accepted) {
    if (stepsInFlight === 0) stepRun = null;
    return;
  }
  const gen = ++stepGen;
  clearTimeout(stepShareTimer);
  holdFor(STEP_HOLD_MS);
  const later = () => (stepShareTimer = setTimeout(share, STEP_SHARE_MS));
  const share = () => {
    if (gen !== stepGen) return;
    if (stepsInFlight > 0) return void later();
    void (async () => {
      // Read, not the mirror: it can lag a step.
      const pos = await getProperty('time-pos', 'double').catch(() => null);
      if (gen !== stepGen) return;
      if (stepsInFlight > 0) return void later();
      // The run ends here, published or not: the next press starts another.
      stepRun = null;
      if (!wire.shared || !playback.paused) return;
      if (publishCount() !== since || roomMoveCount() !== moves) return;
      if (JSON.stringify(wire.timeline.content) !== film) return;
      publishState(true, clampPosition(typeof pos === 'number' ? pos : player.timePos), wire.timeline.speed || 1);
    })();
  };
  later();
}

export function openEntry(entry: PlaylistEntry) {
  if (refusedByRoom()) return;
  if (cast.active) {
    void castFollow(entry);
    return;
  }
  void playEntry(entry);
}

/**
 * The OSD every volume change raises.
 *
 * It lives beside the volume verbs rather than in `osd.svelte.ts` because it
 * is the *volume*'s presentation, and the wheel, the keys and both transports
 * want the same one.
 */
export function osdVolume(v: number) {
  showOsd(t('osd.volume', { value: Math.round(v) }), { progress: Math.min(1, v / VOLUME_SCALE) });
}

/// Set the volume outright: the slider. Silent on purpose — the bar is its own
/// readout, and a popup over a control the viewer is already looking at is
/// noise. Anything above zero also takes the mute off: the bar of a muted
/// player stands at zero, and moving it up is asking for sound.
export function setVolume(v: number) {
  if (cast.remote) {
    if (v > 0) castUnmute();
    castSetVolume(v / VOLUME_SCALE);
    return;
  }
  if (v > 0) mpvUnmute();
  mpvSetVolume(v);
}

/// Nudge it: the keys and the wheel, which have no readout of their own and so
/// raise the popup. A receiver that declared its volume fixed says so instead
/// of silently doing nothing (`castNudgeVolume` owns that message).
export function nudgeVolume(delta: number) {
  if (cast.remote) {
    if (delta > 0) castUnmute();
    castNudgeVolume(delta / VOLUME_SCALE);
    return;
  }
  if (delta > 0) mpvUnmute();
  osdVolume(mpvSetVolume(player.volume + delta));
}

export function toggleMute() {
  if (cast.remote) {
    castToggleMute();
    return;
  }
  mpvToggleMute();
}

/**
 * Playback speed — a verb rather than a straight call into `player` because it
 * is one of the four things a room shares.
 *
 * The roadmap's rule is "sync the timeline, not the presentation", and speed is
 * on the timeline side of that line: it decides where everybody will be in ten
 * seconds. Volume, tracks and subtitle appearance are on the other.
 *
 * Note this deliberately publishes the speed the *viewer* asked for. Drift
 * correction also writes mpv's `speed`, and it must not come through here —
 * that is this machine catching up with the room, not a change to what the room
 * is doing, and publishing it would have every peer chasing every other peer.
 */
export function setSpeed(value: number) {
  if (refusedByRoom()) return;
  share({ speed: mpvSetSpeed(value) });
}

/// The position, the length and what is left — the last in real time, so at
/// 2× a minute of film that remains takes thirty seconds. Whichever machine is
/// playing: the television's clock while casting, where speed is always 1×.
export function showTime() {
  const dur = playback.duration;
  if (!(dur > 0)) return;
  const pos = Math.min(dur, Math.max(0, playback.position));
  const speed = playback.remote ? 1 : player.speed || 1;
  const left = formatTime((dur - pos) / speed);
  showOsd(t('osd.time', { pos: formatTime(pos), dur: formatTime(dur) }), {
    sub: speed === 1 ? t('osd.time_left', { time: left }) : t('osd.time_left_speed', { time: left, speed }),
    progress: pos / dur,
  });
}

/// One rung of `SPEED_LADDER` up or down. From the room's speed while in one,
/// for the same reason `share` publishes it: mpv's own may be mid-correction,
/// and a step taken from 1.04 must land on 1.25, not on the rung after.
export function stepSpeed(dir: 1 | -1) {
  setSpeed(nextSpeed(wire.shared ? wire.timeline.speed || 1 : player.speed, dir));
}

// ---- Hotkeys while a television owns playback -------------------------------

/**
 * What every hotkey action does while casting.
 *
 * `Record<ActionId, …>` on purpose: a new action is a **compile error** here
 * until somebody says which of the two kinds it is. That is the whole point of
 * the table — every casting bug this module exists for was an omission, and an
 * omission the compiler refuses is not one that reaches a viewer. Same device
 * as `SKIP_LABEL`, which makes a new `SkipKind` unbuildable until it has
 * something to print on the button.
 *
 * - `'local'` — the ordinary dispatch runs. Either the action is about this
 *   *window* rather than the film (fullscreen, the menus, opening a file), or
 *   its implementation is one of the verbs above and therefore routes itself.
 *   There is deliberately no third label for "the television answers it": that
 *   would be a second place routing is decided, which is what this module
 *   exists to end. An action the TV can answer earns a verb, and a verb serves
 *   the buttons and the menus as well as the key.
 * - a `Feature` — it needs the local decoder, which is parked. Refused out
 *   loud rather than acted on a player nobody is watching.
 */
const CAST_BEHAVIOR: Record<ActionId, 'local' | Feature> = {
  pause: 'local',
  seek_back: 'local',
  seek_fwd: 'local',
  seek_back_precise: 'local',
  seek_fwd_precise: 'local',
  seek_back_10: 'local',
  seek_fwd_10: 'local',
  seek_start: 'local',
  seek_end: 'local',
  frame_prev: 'frameStep',
  frame_next: 'frameStep',
  chapter_prev: 'local',
  chapter_next: 'local',
  playlist_prev: 'local',
  playlist_next: 'local',
  speed_down: 'speed',
  speed_up: 'speed',
  speed_reset: 'speed',
  loop: 'loop',
  ab_loop: 'loop',
  ab_clear: 'loop',
  volume_up: 'local',
  volume_down: 'local',
  mute: 'local',
  normalize: 'leveling',
  audio_delay_down: 'delays',
  audio_delay_up: 'delays',
  sub_delay_down: 'delays',
  sub_delay_up: 'delays',
  subs_toggle: 'local',
  subs_next: 'local',
  subs_prev: 'local',
  subs2_toggle: 'secondSub',
  sub_scale_up: 'delays',
  sub_scale_down: 'delays',
  fullscreen: 'local',
  // The window's own mode, and a remote's too: the casting screen has a layout for it (CastScreen.svelte).
  // Refused from version 1's first casting build until 2.0.0-beta.86, as a way of watching a picture that
  // casting parks; nothing in the mode needs the local picture.
  mini: 'local',
  info: 'local',
  show_time: 'local',
  open_settings: 'local',
  reset_zoom: 'zoom',
  win_fit: 'local',
  picture_menu: 'local',
  brightness_down: 'picture',
  brightness_up: 'picture',
  contrast_down: 'picture',
  contrast_up: 'picture',
  saturation_down: 'picture',
  saturation_up: 'picture',
  gamma_down: 'picture',
  gamma_up: 'picture',
  hue_down: 'picture',
  hue_up: 'picture',
  adjust_reset: 'picture',
  upscale_cycle: 'picture',
  open_file: 'local',
  back_to_start: 'local',
  quit: 'local',
  open_link: 'local',
  screenshot: 'screenshot',
  screenshot_subs: 'screenshot',
  copy_frame: 'screenshot',
  trash_file: 'trash',
};

// ---- Hotkeys while a room is watching along ---------------------------------

/**
 * What every hotkey action means to a shared room.
 *
 * The same device as `CAST_BEHAVIOR`, and it is the answer to the request this
 * feature was built under: that actions be picked up by a shared session **by
 * design** rather than by somebody remembering. A `Record<ActionId, …>` makes a
 * new action a compile error until it has been classified, and the verbs above
 * make the classification true — `shared` needs no wiring here, because the verb
 * that implements it has already told the room.
 *
 * - `'shared'` — it moves the timeline, and the verb publishes. Includes the
 *   ones that move it by changing the *file*: `apply` publishes the new content
 *   when it loads, so the queue keys need nothing of their own.
 * - `'personal'` — it is about this machine. Volume, tracks, subtitle delays,
 *   zoom, the window, saving a frame. Sharing any of them would be sharing the
 *   presentation, which is precisely what the roadmap's rule says not to do:
 *   *sync the timeline, not the presentation*.
 * - `'solo'` — it would make the shared timeline mean two different things at
 *   once, so it is refused out loud while a room is on. The A–B loop holds
 *   playback inside a segment, which drift correction would fight once a second
 *   for as long as the loop lasts. Sending the file to the trash takes away the
 *   very content the room is watching and moves this player on to another, and
 *   the room would follow it there — a deletion on one disk is not something
 *   the others agreed to have happen to their evening.
 *
 * Frame stepping is `shared`: `stepFrame` publishes the frame reached as a
 * pause, and a paused room is met to the frame (`framedRev` in apply). Repeat
 * mode is `personal` for a subtler reason — a viewer whose file loops while the room
 * moves on ends up on different content, and that heals itself, because
 * `apply` opens whatever the room is watching.
 */
const SYNC_BEHAVIOR: Record<ActionId, 'shared' | 'personal' | 'solo'> = {
  pause: 'shared',
  seek_back: 'shared',
  seek_fwd: 'shared',
  seek_back_precise: 'shared',
  seek_fwd_precise: 'shared',
  seek_back_10: 'shared',
  seek_fwd_10: 'shared',
  seek_start: 'shared',
  seek_end: 'shared',
  chapter_prev: 'shared',
  chapter_next: 'shared',
  playlist_prev: 'shared',
  playlist_next: 'shared',
  speed_down: 'shared',
  speed_up: 'shared',
  speed_reset: 'shared',
  ab_loop: 'solo',
  ab_clear: 'solo',
  frame_prev: 'shared',
  frame_next: 'shared',
  loop: 'personal',
  volume_up: 'personal',
  volume_down: 'personal',
  mute: 'personal',
  normalize: 'personal',
  audio_delay_down: 'personal',
  audio_delay_up: 'personal',
  sub_delay_down: 'personal',
  sub_delay_up: 'personal',
  subs_toggle: 'personal',
  subs_next: 'personal',
  subs_prev: 'personal',
  subs2_toggle: 'personal',
  sub_scale_up: 'personal',
  sub_scale_down: 'personal',
  fullscreen: 'personal',
  mini: 'personal',
  info: 'personal',
  show_time: 'personal',
  open_settings: 'personal',
  reset_zoom: 'personal',
  win_fit: 'personal',
  picture_menu: 'personal',
  brightness_down: 'personal',
  brightness_up: 'personal',
  contrast_down: 'personal',
  contrast_up: 'personal',
  saturation_down: 'personal',
  saturation_up: 'personal',
  gamma_down: 'personal',
  gamma_up: 'personal',
  hue_down: 'personal',
  hue_up: 'personal',
  adjust_reset: 'personal',
  upscale_cycle: 'personal',
  open_file: 'personal',
  back_to_start: 'personal',
  quit: 'personal',
  open_link: 'personal',
  screenshot: 'personal',
  screenshot_subs: 'personal',
  copy_frame: 'personal',
  trash_file: 'solo',
};

/**
 * Refuse an action the session cannot carry. Returns true when it was dealt
 * with here and the ordinary dispatch must not also run.
 *
 * Phrased as a capability check rather than as "are we casting", so a feature
 * that becomes available on some devices and not others — the volume already
 * is one — needs no new branch here.
 *
 * Two sessions can be running at once (a television *and* a room), so both
 * tables are consulted. The casting one goes first because it is the one that
 * would act on a player nobody is watching, which is the worse failure.
 */
export function refusedBySession(id: ActionId): boolean {
  const how = CAST_BEHAVIOR[id];
  if (how !== 'local' && !playback.can[how]) {
    showOsd(t('cast.not_while_casting'));
    return true;
  }
  if (wire.shared && SYNC_BEHAVIOR[id] === 'solo') {
    showOsd(t('sync.not_in_room'));
    return true;
  }
  return false;
}

/**
 * The viewer asked for something shared but the room has handed control to its
 * host. Returns true when the gesture was refused and must not run locally.
 *
 * Checked at the *gesture*, not inside `share`: acting locally and then not
 * telling anybody is the one outcome worse than refusing, because the viewer
 * ends up somewhere else in the film with nothing on screen to say why.
 */
export function refusedByRoom(): boolean {
  // **A guest's own film is theirs.** Host-only is a rule about the room's
  // film; a guest who opened another one used to be refused pause and seek on
  // it, as though the room owned whatever they watched.
  if (!wire.shared || wire.mayDrive) return false;
  showOsd(t('sync.host_only'));
  return true;
}
