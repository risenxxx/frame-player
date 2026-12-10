/**
 * The other half of the bus: what arrives from the room, and what this player
 * does about it.
 *
 * **This module sits above everything and is imported by nothing but the page.**
 * `wire.svelte.ts` is a leaf so that `playback` and `seek` can publish into it;
 * applying has to reach in the opposite direction — mpv, the torrent client, the
 * queue — so it lives here, and the two halves meet only through the callbacks
 * `initSync` registers. That is what keeps `bun run check-imports` quiet, and
 * the cycle it prevents is the silent kind: a bundler resolves it and leaves a
 * module-evaluation order nobody chose.
 *
 * Three rules run through everything below.
 *
 * **A remote timeline is not a gesture.** It goes to mpv directly rather than
 * through `playback`'s verbs, and it must: a verb raises an OSD, pauses a drag,
 * and — the one that would actually break — publishes. Routing arrivals back
 * through the verbs would have every peer re-broadcasting every peer, which is a
 * loop that ends with the relay's rate limit rather than with a correct film.
 * The player already draws this distinction: `applyProperty` sweeping a stale
 * mirror against the `property` hook acting on a real event.
 *
 * **Nothing has to arrive.** What travels is a snapshot, so a message dropped
 * during a drag, a stall or a reconnect costs at most one tick of the
 * reconciler below — there is no state machine to fall out of, and no event to
 * replay. That is why the guards can simply *return*: a moment when this player
 * must not be touched is a moment it will be corrected shortly after.
 *
 * **Never fight the viewer's own hands.** While a seek gesture owns the
 * position, while this player's own change is still in flight, and while it is
 * stalled on the network, the reconciler stands down entirely.
 */

import { untrack } from 'svelte';
import { getVersion } from '$host/app';
import { getProperty, setProperty } from '$host/mpv';

import { endOfFile } from '../endscreen.svelte';
import { formatTime } from '../format';
import { t } from '../i18n.svelte';
import { latest } from '../latest';
import { showOsd } from '../osd.svelte';
import { overlays } from '../overlays.svelte';
import { beginOpen, ensureYtdlpPath, hasYtdlp, isNetworkSource, loadFiles, player, positionNow, startPlayer } from '../player.svelte';
import { playlist, queueTorrent } from '../playlist.svelte';
import { provideRoomRows } from '../report.svelte';
import { issueSeek, seek, wantExact } from '../seek.svelte';
import { addTorrent, releaseTorrent, torrent, torrentFailureText, torrentVideos } from '../torrent.svelte';
import { followRoomTrack } from '../tracks.svelte';
import { parseTorrentUrl, sourceId } from '../source';
import { capFor, clientCaps } from './caps';
import { compareLocal, contentOf, localOpen, restated, sameContent, type MatchVerdict } from './content';
import { cannotOpen } from './panel';
import { correctionFor, deadbandFor, speedChanged } from './drift';
import { progressOf, readinessOf, type Swarm } from './ready';
import { UNSETTLED, combine, netLevel, playLevel, pruneDisruptions, settle } from './quality';
import type { ContentRef, Timeline, TrackKind } from './protocol';

/// Both kinds, in one place, so a loop over them cannot forget one.
const TRACK_KINDS: readonly TrackKind[] = ['audio', 'sub'];
import {
  initWire,
  netStats,
  roomLeaves,
  publishContent,
  publishSettling,
  publishState,
  reportedReadiness,
  reportLink,
  reportReady,
  serverNow,
  setClientInfo,
  targetPosition,
  wire,
} from './wire.svelte';

/// How often the reconciler runs. A second is the granularity of the drift
/// correction's own arithmetic (it aims to erase a difference over ten of
/// these) and is far below anything a viewer perceives as lag.
const TICK_MS = 1000;

/// After a file loads, playback has not settled: `time-pos` reports zero for a
/// moment and the demuxer is still working. Correcting against that would seek
/// to the start and then back.
const SETTLE_AFTER_LOAD_MS = 1500;

/**
 * How far before its end a file counts as ended for the reconciler.
 *
 * At the end of a file (`keep-open`, mpv parked on the last frame) a room that
 * is still "playing" has a target that runs on past the end: the reconciler
 * unpaused a player with nothing left to play and sought it past its end every
 * second. Standing still is the answer while the room's target is this close to
 * the end or beyond it; a target further back is somebody who sought back, and
 * is followed.
 */
const END_MARGIN_S = 1;
/** Less than one frame at any rate a film has: a paused target this far behind the frame shown is another frame. */
const STEP_BACK_S = 0.004;

/**
 * How long after a failed load of the room's source the failure stands.
 *
 * The same grace as `open.svelte.ts`'s, for the same reason: mpv's ytdl hook
 * raises an `end-file` error on its way to succeeding, so a verdict on the
 * event itself would call a stream that is about to play a failure.
 */
const LOAD_FAIL_GRACE_MS = 2500;

class Sync {
  /// What the room is watching that this player cannot open by itself: a local
  /// file, or one somebody has hidden. Read by the panel, which is the only
  /// place that can say anything useful about it.
  unopenable = $state<ContentRef | null>(null);
  /// How the file this viewer has open compares with the room's.
  match = $state<MatchVerdict>('unknown');
  /// Fetching whatever the room switched to.
  opening = $state(false);
  /// We tried to open what the room is watching and could not — a magnet that
  /// would not resolve, a file that is not in the torrent. Kept as state rather
  /// than announced once and forgotten: an OSD fades, and the viewer is left
  /// looking at a room that is playing something while their own window sits
  /// empty with nothing to explain it. The panel and the chip both read this.
  failed = $state(false);
  /// Why, when there is something more useful to say than "it did not work".
  ///
  /// The reason used to reach `console.warn` and nowhere else, which left the
  /// one case that actually happens — a swarm that never answered inside
  /// ninety seconds — indistinguishable from a bug in the player. Empty when
  /// the failure has nothing to add beyond `sync.open_failed`.
  failedReason = $state('');
  /// A file this viewer opened themselves could not be opened, and mpv has
  /// nothing: readiness says `failed` rather than "opening" (`ready.ts`), and the
  /// player goes back to the room's film (`syncNoteLoadFailed`). Over when
  /// anything loads, the room's film opens, or the room is left.
  ownFailed = $state(false);
  /// The content this viewer said to go on with their own file for
  /// (`contentKey`), so that the panel does not ask again on every look at it.
  keptFor = $state('');
  /**
   * What this viewer is watching instead of the room's film, by choice — a
   * file they opened themselves while the room was on something else. Null
   * while they watch with the room. `wire.elsewhere` is the same fact for the
   * modules that may only reach the wire.
   *
   * It used to be nothing at all: a guest in a host-only room who opened
   * another file was silently out of the room, still refused pause and seek on
   * their own film, and nothing on screen said either.
   */
  own = $state<{ ref: ContentRef; src: string } | null>(null);
  /// The file was opened by somebody who may change the room's film, and the
  /// panel is asking whether to show it to everybody or watch it alone.
  asking = $state(false);
  /// The members who could not open `own` if it became the room's
  /// (`cannotOpen`), named in the question.
  cannotOpen = $state<string[]>([]);

  /// This player is holding the room up.
  get holdingUp(): boolean {
    return wire.on && wire.waiting.includes(wire.me);
  }

  /**
   * The room's film is open here and has not started playing yet.
   *
   * The loading overlay goes when mpv is handed the file, which for a torrent
   * is long before its first byte: a guest sat in front of a black window with
   * nothing to say what it was waiting for. This keeps a plate up — the swarm,
   * the peers — until frames are produced (`syncNotePlaybackRestart`).
   */
  get startingRoomFilm(): boolean {
    if (!wire.on || wire.elsewhere || this.opening || !player.hasFile) return false;
    const c = wire.timeline.content;
    if (!c || (c.kind !== 'torrent' && c.kind !== 'url')) return false;
    return this.match === 'exact' && startedSrc !== player.filePath;
  }
}

export const sync = new Sync();

/// Only the newest attempt at opening may finish: a room that switches episode
/// twice in a second would otherwise land on whichever resolve happened to be
/// slower. The same guard the track list, the torrent poll and the recents rail
/// carry, and for the same reason.
const opens = latest();
/// How many room opens have begun — so a film's identification can tell an open
/// that started after the film was loaded (not its to cancel) from one before.
let roomOpens = 0;
/// The file of the room's torrent last handed to mpv by `openContent` — by
/// index, or by name when the index is not in the torrent (a re-upload), so a
/// failure of the file the fallback chose is the room's too (`isRoomSource`).
let roomLoadSrc: string | null = null;

/// The content this player last acted on, so an echo of our own publish — or a
/// re-statement of the same film with a title that arrived late — does not
/// reopen anything.
let openedFor: ContentRef | null = null;
/// The closest a file opened here has come to the room's local one (`localOpen`).
let had: MatchVerdict = 'unknown';
/// The release hash of the local file open here, once it has been read: without it the verdict could
/// only compare lengths.
let openedHash = $state<{ src: string; hash: string } | null>(null);
/// The last content this player published itself. The room states it back after a reconnect, which
/// forgets `openedFor`, and it must not read as somebody else's film to find a copy of.
let published: { ref: ContentRef; src: string } | null = null;
let loadedAt = 0;
/// The source mpv last actually started producing frames for.
///
/// **"A file is open" is not "playback began", and the gap between them is
/// where this feature was reporting a lie.** `filename` and `path` are set the
/// moment a load *starts*, so a torrent whose first byte never arrives looks —
/// to `player.hasFile` and therefore to everything downstream — exactly like
/// one that is playing. A guest sitting in front of a black window was
/// reporting themselves ready on that basis and the room played on without
/// them. `playback-restart` is the event that means frames are being produced;
/// it fires again on every seek, which only re-states what is already true.
let startedSrc = $state<string | null>(null);
/// The wall clock, written once a second while a resolve of the room's magnet
/// runs, for the readiness effect's `progressOf`. Nothing else reads it.
let second = $state(0);
/// Told once per room that the others do not see what this guest opened.
let toldNotShared = false;
/// The file of the room's film last open here, so "back to the room's film"
/// can reopen a local copy without asking for it again.
let roomCopy: { content: ContentRef; src: string } | null = null;
/// The speed last written for drift correction, so the reconciler does not
/// rewrite mpv's `speed` every second with a value a hair from the last.
let correctedSpeed = 0;
/// The last speed drift correction wrote. `restoreSpeed` clears
/// `correctedSpeed` at once, while mpv's `speed` mirror keeps the corrected
/// value until mpv reports the reset: what `restateAlone` reads there is the
/// correction's, not the viewer's, while it equals this.
let lastCorrection = 0;
/**
 * The paused revision this player has already been brought to frame by frame.
 *
 * A paused room shows one frame, and a frame is far under the paused tolerance
 * (`PAUSED_TOLERANCE_S`): a frame stepped by one member left the others a frame
 * or five away for good. So a paused timeline is met to the frame once (`frame`
 * below), and only once — an exact seek lands on the first frame at or after
 * its target, up to a frame away from it, and a second try would land in the
 * same place, every second, for as long as the room stayed paused.
 */
let framedRev = -1;
/// The length of one frame of the file open here, seconds; 0 while not known.
let frame = 0;
/// When the last load of the room's source failed, and the wait before it
/// counts (`LOAD_FAIL_GRACE_MS`).
let loadFailedAt = 0;
let loadFailTimer: ReturnType<typeof setTimeout> | undefined;
/// When a file last loaded here (`file-loaded`), against which a failure is
/// judged: `loadedAt` is also stamped when the room's open is merely issued.
let fileLoadedAt = 0;
/// The worst lateness of the reconciler's tick since joining, for the report:
/// a hidden or minimised window keeps its timers (Skathi's background tick), and
/// this is the number that says so on a viewer's machine.
let tickLate = 0;
let lastTick = 0;

/// When the room's timeline last arrived, and the moments this player had to be
/// hauled back since — the playback half of the quality dot (`quality.ts`).
let timelineAt = 0;
let disruptions: number[] = [];
let linkSettled = UNSETTLED;

/**
 * How long after the room moves, or a file opens, a seek is the room working
 * rather than this player failing.
 *
 * The reconciler seeks every time *somebody else* seeks — the target jumped, so
 * the drift is suddenly enormous — and once right after every file opens, to
 * get from zero to where the room is. Counting those would turn the dot yellow
 * for two minutes after every remote seek and after every episode, and that
 * dot would look exactly like one that works. Three seconds covers the round
 * trip and the pause tolerance's own catch-up; ten covers a torrent's first
 * buffering after a load.
 */
const COMMANDED_MS = 3000;
const AFTER_LOAD_MS = 10_000;

// ---- wiring -----------------------------------------------------------------

/**
 * Start the standing effects and the reconciler.
 *
 * Called from the page, never at this module's top level: a `$effect` written
 * there throws `effect_orphan` the moment the module is imported, and for a
 * module the page imports that is a window which never paints. `bun run
 * check-runes` is the gate that says so.
 */
export function initSync() {
  initWire({ timeline: onTimeline, room: onRoom });
  // Which build this is and what it opens, for the others' rows and their
  // publish warning. What it opens is known now; the version arrives later
  // than the first join could, and only `app` waits for it.
  const caps = () => clientCaps(hasYtdlp());
  setClientInfo(null, caps);
  void getVersion()
    .catch(() => '')
    .then((v) => setClientInfo(`fp2/${v || '?'}`, caps));
  provideRoomRows(roomReport);

  // Readiness. The relay freezes the room while anybody is not ready, which is
  // what makes watching a torrent together bearable — so this has to be honest
  // in both directions: too eager and the others watch ahead of a viewer who is
  // still buffering, too shy and one slow machine holds an evening. The rule
  // itself is `ready.ts`, a leaf: this is the decision in the feature whose
  // every mistake is invisible from outside, so it is pinned by tests rather
  // than by reading an effect.
  $effect(() => {
    const swarm = roomSwarm();
    // A magnet of the room's being resolved: counted by its clock (`progressOf`),
    // which is why the second's tick is read here and only here.
    const resolving = sync.opening && torrent.resolving;
    const { ready, reason } = readinessOf({
      hasFile: player.hasFile,
      // See `startedSrc`: "a file is open" is not "playback began".
      playing: startedSrc === player.filePath,
      stalled: player.stalled,
      opening: sync.opening,
      resolving,
      failed: sync.failed,
      ownFailed: sync.ownFailed,
      unopenable: sync.unopenable !== null,
      roomHasContent: wire.timeline.content !== null,
      elsewhere: wire.elsewhere,
      swarm,
    });
    const s = torrent.status;
    reportReady(
      ready,
      reason,
      progressOf({
        resolvingMs: resolving ? Math.max(0, second - torrent.resolvingSince) : null,
        bytes: swarm && s ? s.total_done : null,
        cachePct: player.cacheBuffering,
      }),
      // What the counter counts, so one of another thing starts afresh.
      resolving ? 'resolve' : swarm && s ? `bytes:${player.filePath}` : `cache:${player.filePath ?? ''}`,
    );
  });

  // The room's track choices, per kind and only for the kinds the room shares.
  // An effect rather than a branch in `onTimeline` precisely so that the host
  // flipping a switch takes effect at once: the timeline has not changed, but
  // what the room does with it has.
  $effect(() => {
    const tracks = wire.timeline.tracks;
    for (const kind of TRACK_KINDS) {
      if (!wire.shares(kind)) {
        followed[kind] = null;
        continue;
      }
      const wish = tracks?.[kind] ?? null;
      const key = wish === null ? '' : JSON.stringify(wish);
      if (key === followed[kind]) continue;
      followed[kind] = key;
      if (wish !== null) followRoomTrack(kind, wish);
    }
  });

  // Keeping the verdict fresh is an effect rather than part of the reconciler
  // because it is about what is *shown*, and the panel should not wait a second
  // to stop saying the wrong thing about a file that has just been opened.
  $effect(() => {
    sync.match = compareLocal(wire.timeline.content, currentLocal());
    if (sync.match === 'rip' && had !== 'exact' && sync.unopenable) had = 'rip';
  });

  // Inside an effect rather than beside one, so the interval is torn down with
  // the component instead of outliving it — which under HMR means one extra
  // reconciler per edit, each writing mpv's `speed` on its own schedule.
  $effect(() => {
    lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      if (wire.on) tickLate = Math.max(tickLate, now - lastTick - TICK_MS);
      lastTick = now;
      reconcile();
      assessLink();
      if (sync.opening && torrent.resolving) second = Date.now();
    }, TICK_MS);
    return () => clearInterval(timer);
  });

  // The end of the room's film: see `noteEnded`. Read once per ending — what
  // it reads besides is not a reason to run it again.
  $effect(() => {
    if (endOfFile.ended) untrack(noteEnded);
  });

  // The room is gone with the relay that held it: said where the viewer is
  // looking, as well as in the panel.
  $effect(() => {
    if (wire.error === 'room_gone') untrack(() => showOsd(t('sync.err_room_gone')));
  });

  // A stall on the source is a disruption — but only its onset, and only once
  // the file has had its chance to buffer after opening.
  let wasStalled = false;
  $effect(() => {
    const stalled = player.stalled;
    if (stalled && !wasStalled) noteDisruption();
    wasStalled = stalled;
  });
}

/**
 * The room as the issue report shows it: states and numbers, never a title or a
 * name — members are numbered in join order, and the report's redaction runs
 * over all of it besides (their names are among its literals).
 */
function roomReport(): Array<[string, string]> | null {
  if (wire.phase === 'off') return null;
  const ms = wire.members;
  const no = (id: string) => {
    const i = ms.findIndex((m) => m.id === id);
    return i < 0 ? '?' : `#${i + 1}`;
  };
  const me = reportedReadiness();
  const c = wire.timeline.content;
  const mine = [
    sync.opening ? 'opening the room\'s film' : '',
    sync.failed ? 'open failed' : '',
    sync.startingRoomFilm ? 'waiting for the first frame' : '',
    wire.elsewhere ? `watching something else (${sync.own?.ref.kind ?? '?'})${sync.asking ? ', asked whether to share it' : ''}` : '',
    sync.unopenable ? 'cannot open it here' : '',
  ].filter(Boolean);
  const rows: Array<[string, string]> = [
    ['Room', `${wire.phase}, ${ms.length} member${ms.length === 1 ? '' : 's'}, this player ${no(wire.me)} (${wire.isHost ? 'host' : 'guest'})`],
    ['Rules', `${wire.hostOnly ? 'host only' : 'everybody drives'}, audio ${wire.shareAudio ? 'shared' : 'own'}, subtitles ${wire.shareSubs ? 'shared' : 'own'}`],
    ['Relay understands', wire.caps.length ? wire.caps.join(', ') : 'nothing beyond version 1'],
    ['Room\'s film', c ? `${c.kind}, ${wire.timeline.paused ? 'paused' : 'playing'} at ${formatTime(targetPosition())}, speed ${wire.timeline.speed}, rev ${wire.timeline.rev}` : 'none'],
    ['Here', `${mine.length ? mine.join(', ') : 'with the room'}; match ${sync.match}; reported ${me.ready ? 'ready' : 'not ready'}${me.reason ? ` (${me.reason})` : ''}${me.progress ? `, progress ${me.progress}` : ''}`],
    ['Reconciler tick', `worst ${Math.round(tickLate)} ms late`],
    ['Waiting for', wire.waitingFor.length ? wire.waitingFor.map((m) => `${no(m.id)} ${m.reason || 'no reason'}`).join(', ') : 'nobody'],
  ];
  for (const m of ms) {
    const state = m.away ? 'away (reconnecting)' : m.late ? `late (${m.reason || 'no reason'})` : m.ready ? `ready${m.reason ? ` (${m.reason})` : ''}` : `not ready (${m.reason || 'no reason'})`;
    rows.push([`Member ${no(m.id)}`, [state, m.link || '', m.app || '', m.id === wire.host ? 'host' : ''].filter(Boolean).join(', ')]);
  }
  return rows;
}

/**
 * Record that this player had to be hauled back, unless it is one of the moments
 * where that is the room working rather than this player failing. See
 * `COMMANDED_MS`.
 */
function noteDisruption() {
  if (!wire.on || wire.members.length < 2 || !wire.timeline.content) return;
  const now = performance.now();
  if (now - timelineAt < COMMANDED_MS || now - loadedAt < AFTER_LOAD_MS) return;
  disruptions = [...pruneDisruptions(disruptions, now), now];
}

/// Judge both halves and tell the room — `reportLink` sends only a change, and
/// `settle` holds a better word back, so this costs nothing most seconds.
function assessLink() {
  if (!wire.on) {
    linkSettled = UNSETTLED;
    disruptions = [];
    return;
  }
  const now = performance.now();
  disruptions = pruneDisruptions(disruptions, now);
  linkSettled = settle(linkSettled, combine(netLevel(netStats()), playLevel(disruptions, now)), now);
  reportLink(linkSettled.word);
}

/**
 * The swarm of the room's torrent as open here, while it is what playback waits
 * on; null for anything else — a local file, a stream, somebody else's film.
 */
function roomSwarm(): Swarm | null {
  const s = torrent.status;
  const c = wire.timeline.content;
  if (!s || s.state !== 'live' || c?.kind !== 'torrent' || wire.elsewhere) return null;
  const open = parseTorrentUrl(player.filePath ?? '');
  if (!open || open.infoHash.toLowerCase() !== c.infoHash.toLowerCase()) return null;
  // What the film needs: its size over its length, at the room's speed. An
  // average — a variable bitrate is faster in places — but the question is
  // whether waiting can ever end, and an average answers it.
  const length = player.duration > 0 ? player.duration : c.duration;
  const need = s.file_size > 0 && length > 0 ? (s.file_size / length) * (wire.timeline.speed || 1) : 0;
  return { peers: s.peers, seen: s.peers_seen, downBps: s.down_bps, needBps: need };
}

function currentLocal() {
  if (!player.hasFile || !player.filePath) return null;
  const hash = openedHash?.src === player.filePath ? openedHash.hash : undefined;
  return { src: player.filePath, duration: player.duration, hash };
}

// ---- what arrives -----------------------------------------------------------

/**
 * The choice last acted on, per kind.
 *
 * The timeline is a snapshot, so every pause and every seek carries the tracks
 * along with it — without this the matcher would re-run on each and re-select a
 * track that is already playing.
 *
 * `null` means "not following this kind", which is what makes the switch work in
 * both directions: turning it back on differs from the recorded value and so
 * applies at once, instead of waiting for somebody to change a track.
 */
const followed: Record<TrackKind, string | null> = { audio: null, sub: null };

function onTimeline(next: Timeline, fromSelf: boolean) {
  timelineAt = performance.now();
  // A content change is the one thing that cannot wait for the reconciler: it
  // means a different film, and every second of delay is a second of the wrong
  // one. Handled before the self-check, because our own publish is exactly what
  // tells us the open we started is the one the room settled on.
  // Not while this viewer watches something else by choice: the room changing
  // film is not a reason to take theirs away. The chip names the room's new
  // film, and "back to the room's film" opens it.
  // The restore a recreated room's guest held its own film back for
  // (`wire.awaitingRestore`) has landed: the film is identified again, now
  // against the room's — adopted when it is the room's film or a copy of it
  // (a rip included), its own (and asked about) when it is another. Not
  // opened over meanwhile: the identification decides.
  const restoreLanded = restoreHeld && next.content !== null;
  if (next.content) restoreHeld = false;
  if (restoreLanded && heldSrc !== null && heldSrc === player.filePath) {
    heldSrc = null;
    void shareWhatIsPlaying(roomOpens, true);
  } else if (heldSrc !== null && heldSrc === player.filePath && next.content && compareLocal(next.content, currentLocal()) === 'exact') {
    // The film held out of the room while the room's own was opening
    // (`identify` yielded) is the one the room moved to: it is the room's now.
    // Nothing loads, so no identification would end the hold — it ends here,
    // and the open it was waiting for is no longer wanted.
    heldSrc = null;
    openedFor = next.content;
    opens.begin();
    sync.opening = false;
    // A failure of the open it waited for is about a film the room left.
    sync.failed = false;
    sync.failedReason = '';
    wire.identifying = false;
  } else if (wire.elsewhere && next.content && compareLocal(next.content, currentLocal()) === 'exact') {
    // The room moved to the very film this viewer kept to themselves: it is the
    // room's film now, so they are back in the room without opening anything.
    openedFor = next.content;
    endElsewhere();
  } else if (!wire.elsewhere && !sameContent(next.content, openedFor) && !restated(next.content, openedFor)) {
    void openContent(next.content);
  }
  if (fromSelf) return;
  // Everything else goes through the ordinary path, so there is one place that
  // decides whether this player may be touched at all.
  reconcile();
}

function onRoom(welcome: boolean) {
  // **Joining a room while something is already playing has to say so**, and
  // the absence of this was the bug that made the feature look broken end to
  // end: `syncNoteFileLoaded` only fires when a file *loads*, so somebody who
  // opened a film and then created a room published nothing at all. Everybody
  // who joined landed in a room watching nothing, with no way to guess that the
  // host was three minutes into an episode — and, because a guest with no file
  // open is deliberately not-ready, they also held the room frozen for ever
  // while doing it.
  //
  // Only when the room has nothing: if it is already watching something, that
  // is what this player should be opening, not overwriting.
  // Once a recreated room's wait for its restore ends with nothing restored,
  // the film held out of it meanwhile is identified again — and may be shared.
  if (wire.on && !wire.timeline.content && player.hasFile && !wire.elsewhere) void shareWhatIsPlaying();
  if (welcome) restateAlone();
  if (!wire.on) {
    // Leaving a room must not leave the film running at a corrected speed.
    restoreSpeed();
    sync.unopenable = null;
    sync.opening = false;
    sync.failed = false;
    sync.failedReason = '';
    sync.ownFailed = false;
    sync.keptFor = '';
    endElsewhere();
    toldNotShared = false;
    roomCopy = null;
    openedFor = null;
    followed.audio = null;
    followed.sub = null;
    framedRev = -1;
    tickLate = 0;
    restoreHeld = false;
    roomLoadSrc = null;
    lastCorrection = 0;
    clearTimeout(loadFailTimer);
  }
}

/**
 * Back in a room nobody else is in, on its film: this player is the room.
 *
 * The relay pauses a film when its last connected member goes (a lost
 * connection included), where it had reached; the film went on here meanwhile
 * ("the film goes on here"). With somebody else in the room the room's pause
 * stands and the reconciler applies it; alone, there is nobody to keep in step
 * with (`reconcile` stands down), so the room would go on saying "paused, five
 * minutes ago" to whoever joins next. What plays here is said instead.
 */
function restateAlone() {
  const tl = wire.timeline;
  if (wire.members.length > 1 || !wire.shared || !wire.mayDrive || !tl.content || !player.hasFile) return;
  // Judged here, not read from `sync.match`: the effect that keeps that fresh
  // has not run yet when the welcome lands, and if the room moved to a film
  // this player could not open while it was away, the verdict still describes
  // the film open here — whose position would be published as the new one's.
  const match = compareLocal(tl.content, currentLocal());
  if (match !== 'exact' && match !== 'rip') return;
  const here = positionNow();
  // The speed this player runs at, unless it is drift correction's
  // (`correctedSpeed`), which goes back to the room's by itself. A speed the
  // viewer chose while the connection was down never reached the room: said
  // now, or the room's record would not describe what plays.
  const corrected = correctedSpeed !== 0 || (lastCorrection !== 0 && !speedChanged(player.speed, lastCorrection));
  const speed = corrected ? tl.speed || 1 : player.speed || 1;
  if (player.paused === tl.paused && Math.abs(here - targetPosition()) < 1 && !speedChanged(speed, tl.speed || 1)) return;
  publishState(player.paused, here, speed);
}

/**
 * Open what the room is watching.
 *
 * A torrent is the case this is good at, and the reason the roadmap paired this
 * feature with torrents: the magnet plus an index names the file exactly, the
 * metadata is cached beside the data, and switching episode is the same info
 * hash with another index. A guest joining mid-season is a `torrent_add` that
 * costs milliseconds and a `loadfile`.
 *
 * A local file is the case it cannot do anything about. Saying so is the whole
 * of the response — the panel names the film and its length, and the viewer
 * opens their own copy.
 */
async function openContent(ref: ContentRef | null) {
  const run = opens.begin();
  roomOpens += 1;
  openedFor = ref;
  // Opening the room's film is going back to the room, whoever asked for it.
  endElsewhere();
  had = 'unknown';
  sync.unopenable = null;
  sync.failed = false;
  sync.failedReason = '';
  sync.ownFailed = false;

  // A different film has different tracks, so whatever was followed for the
  // last one must not suppress the first choice made for this one.
  followed.audio = null;
  followed.sub = null;

  // **Every path out of here has to leave `opening` false**, which is why the
  // two cases that open nothing at all are inside the `try` rather than in
  // front of it. A previous, now stale, attempt may have raised the flag: its
  // own `finally` declines to clear it (correctly — the newer run owns the
  // flag now), so an early return here left the chip saying "opening what the
  // room is watching" for the rest of the session, and with it a viewer
  // reporting themselves permanently not ready. Reachable by doing nothing
  // wrong: resolve a magnet, have the host switch to a local file.
  try {
    if (!ref) return;
    if (ref.kind === 'file' || ref.kind === 'hidden') {
      if (isOurOwn(ref)) return;
      sync.unopenable = ref;
      return;
    }

    // A web page's video needs yt-dlp, and a player without one cannot open it
    // at all: said at once, rather than after mpv has tried and failed in
    // silence — the readiness stayed "opening" for that, and the room let the
    // member go as one still loading.
    // The one open that may play (`beginOpen`), claimed before any wait: a
    // newer open of any kind, a newer room open or leaving the room (even to
    // rejoin it) stops this after whichever wait it was in — the look for
    // yt-dlp and mpv's first start above all — before anything reaches mpv.
    const claim = beginOpen();
    const left = roomLeaves();
    const gone = () => run.stale || claim.stale || roomLeaves() !== left;
    // Asked first: before the player's first open nothing has looked for it yet.
    if (ref.kind === 'url' && capFor(ref) === 'url') {
      await ensureYtdlpPath();
      if (gone()) return;
      if (!hasYtdlp()) {
        reportOpenFailure(t('sync.needs_ytdlp'));
        return;
      }
    }
    sync.opening = true;
    if (ref.kind === 'url') {
      await startPlayer();
      if (gone()) return;
      await loadFiles([ref.url], claim);
      if (run.stale) return;
    } else {
      // `addTorrent` starts mpv and waits for it before the session.
      const info = await addTorrent(ref.magnet);
      // Stopped with the torrent added: let go of it, unless a newer open
      // (which may be of this very torrent) or what plays now has it.
      const letGo = () => {
        const now = player.filename !== null ? parseTorrentUrl(player.filePath ?? '') : null;
        if (!claim.stale && torrent.info?.info_hash === info.info_hash && now?.infoHash !== info.info_hash) {
          void releaseTorrent();
        }
      };
      if (gone()) return letGo();
      const videos = torrentVideos(info);
      // By index first, because that is the identity. By name as a fallback: a
      // re-uploaded torrent renumbers its files, and landing on the right
      // episode by name beats landing on the wrong one by number.
      const file =
        info.files.find((f) => f.index === ref.index) ??
        videos.find((f) => f.path === ref.file) ??
        null;
      if (!file) {
        reportOpenFailure(t('sync.no_such_file'));
        return;
      }
      await startPlayer();
      if (gone()) return letGo();
      roomLoadSrc = file.url;
      if (!(await loadFiles([file.url], claim)) || run.stale) return;
      await queueTorrent(videos, file.url);
    }
    loadedAt = performance.now();
  } catch (e) {
    // A torrent is the case with something to say, and `torrentFailureText` is
    // the same sentence the link box shows for the same call — above all the
    // ninety-second timeout, which is what a blocked or dead swarm actually
    // produces and which used to reach the console and nothing else. A URL
    // failure is mpv's, and it has no reason worth putting in front of anyone.
    if (!run.stale) reportOpenFailure(ref?.kind === 'torrent' ? torrentFailureText(e) : '');
    console.warn('[sync] could not open what the room is watching:', e);
  } finally {
    if (!run.stale) sync.opening = false;
  }
}

function isOurOwn(ref: ContentRef): boolean {
  return published !== null && published.src === player.filePath && restated(published.ref, ref);
}

/**
 * Have another go at what the room is watching.
 *
 * **A failed open is never retried by itself, and that is deliberate rather
 * than an omission**: the room re-states the same content with every pause and
 * every seek, so anything automatic would be a magnet resolve every few
 * seconds for as long as the film runs. But it left the only way back into the
 * evening as leaving the room and joining it again — for a swarm that was slow
 * once, or a VPN that has since been switched, which is most of them.
 *
 * Reachable from the panel's failure line, which is where the failure still
 * exists: the popup that announced it is long gone.
 */
export function retryOpen() {
  if (!wire.on || !sync.failed) return;
  void openContent(wire.timeline.content);
}

/**
 * Say that opening the room's content did not work, in all three places at once.
 *
 * The popup is what a viewer sees if they are looking; the state is what the
 * chip and the panel read afterwards, because an OSD is gone long before
 * somebody opens the panel to find out why their window is empty while the room
 * plays on.
 */
function clearOpenFailure() {
  sync.failed = false;
  sync.failedReason = '';
}

function reportOpenFailure(reason: string) {
  sync.failed = true;
  sync.failedReason = reason;
  showOsd(t('sync.open_failed'), reason ? { sub: reason } : undefined);
}

// ---- keeping in step --------------------------------------------------------

/**
 * Bring this player to where the room is, if it may be touched at all.
 *
 * Runs once a second and on every arrival. Every early return below is a moment
 * when acting would be worse than being a second late — and being a second late
 * costs nothing here, because the next tick recomputes from a snapshot rather
 * than replaying anything.
 */
function reconcile() {
  if (!wire.on || !player.hasFile) return;
  // Their own film: nothing about the room's timeline applies to it.
  if (wire.elsewhere) {
    restoreSpeed();
    return;
  }
  // Not yet known to be the room's film (`wire.identifying`): a copy of the
  // same length reads `rip` before its hash arrives, and the room's pause or
  // position applied to it then would stay on a film that proves to be private.
  if (wire.identifying) return;
  // **Alone in a room there is nothing to keep in step with**, and correcting
  // anyway is not merely pointless — it is self-inflicted. Every publish stamps
  // its `at` when the relay receives it while its `position` was read a moment
  // earlier here, so a lone member is always a little out of step with a
  // timeline nobody else is reading, and the corrector then bends the speed to
  // chase it. Reported as a film playing slightly fast in an empty room, which
  // is exactly what it was.
  if (wire.members.length < 2) {
    restoreSpeed();
    return;
  }
  const tl = wire.timeline;
  if (!tl.content) return;
  // Our own last change has not come back yet, so the authoritative timeline
  // still describes where the film *was*. Correcting against it would haul
  // playback back and the echo would send it forward again.
  if (publishSettling()) return;
  // The viewer's own hands own the position.
  if (seek.dragging || seek.scrubbing || seek.settling) return;
  // Stalled on the network. We are the reason the room is frozen, and seeking
  // now would ask the swarm for a different piece than the one being waited on.
  if (player.stalled) return;
  // Still opening, or just opened: `time-pos` reports zero for a moment after a
  // load and correcting against that seeks to the start and back.
  if (sync.opening || performance.now() - loadedAt < SETTLE_AFTER_LOAD_MS) return;
  // On a different film — either one we cannot open, or one the viewer chose.
  // The timeline is about something else, so applying it would move this file
  // to a position that means nothing in it.
  if (sync.unopenable && sync.match === 'unknown') return;
  if (sync.match === 'mismatch') return;
  // At the end of the file, with the room at the end or past it: nothing to
  // play forward into. See `END_MARGIN_S`. Not for a paused room whose frame is
  // behind the one shown here — a shared step back from the end, within the
  // last second too — which is followed like any other paused target.
  const target = targetPosition();
  const steppedBack = tl.paused && target < positionNow() - STEP_BACK_S;
  if (endOfFile.ended && target >= player.duration - END_MARGIN_S && !steppedBack) {
    restoreSpeed();
    return;
  }

  if (player.paused !== tl.paused) {
    // An absolute set rather than `cycle`: a toggle against a mirror that has
    // gone stale (an mpv event-queue overflow drops property changes) would put
    // this player in the opposite state to the room and keep it there.
    void setProperty('pause', tl.paused);
  }

  // `positionNow()`, not the mirror: `time-pos` is an event, so by the time
  // anything reads it, it is as old as the gap since mpv last sent one. That is
  // tens of milliseconds of systematic error in the one measurement whose whole
  // job is to be small — and it sat *inside* the old deadband, where it could
  // never be observed.
  const drift = positionNow() - targetPosition();
  // The band is what the clock estimate can actually support rather than a flat
  // tenth of a second: over a nearby relay the offset is known to a few
  // milliseconds, and accepting fifteen times that was the room "holding to
  // about a tenth of a second and then not trying".
  // A paused room is met to the frame, once per revision: see `framedRev`.
  const toFrame = tl.paused && frame > 0 && framedRev !== tl.rev;
  const plan = correctionFor(drift, tl.speed, tl.paused, deadbandFor(wire.uncertainty), toFrame ? frame : undefined);
  switch (plan.do) {
    case 'seek':
      if (tl.paused) framedRev = tl.rev;
      noteDisruption();
      restoreSpeed();
      // The file's own exact/keyframe verdict, the same one every other seek in
      // the player obeys — a room is not a reason to pay 1.9 s for a frame.
      void issueSeek(targetPosition(), wantExact(false));
      break;
    case 'speed':
      writeSpeed(plan.speed);
      break;
    case 'nothing':
      restoreSpeed();
      break;
  }
}

/**
 * Write a corrected speed, and remember it.
 *
 * The room's own speed is the base and is re-read every tick rather than kept,
 * so a viewer changing the speed mid-correction is not fought and not undone:
 * the next tick simply corrects around the new base.
 */
function writeSpeed(next: number) {
  if (!speedChanged(player.speed, next)) return;
  correctedSpeed = next;
  lastCorrection = next;
  void setProperty('speed', next);
}

/// Back to what the room is running at. Only when we are the ones who moved it —
/// otherwise leaving a room, or drifting back into the deadband, would overwrite
/// a speed the viewer chose.
function restoreSpeed() {
  if (!correctedSpeed) return;
  correctedSpeed = 0;
  const base = wire.on ? wire.timeline.speed || 1 : 1;
  if (speedChanged(player.speed, base)) void setProperty('speed', base);
}

// ---- what this player is watching -------------------------------------------

/**
 * mpv started producing frames.
 *
 * Called from the page's `playbackRestart` hook, which is the only signal in
 * the player that means playback actually began — `file-loaded` means the
 * demuxer opened, and `filename` means a load was *issued*. What this is for is
 * the readiness report; see `startedSrc`.
 */
export function syncNotePlaybackRestart() {
  startedSrc = player.filePath;
}

/**
 * Tell the room what has just been opened here.
 *
 * Called from `onFileLoaded`, which is the composition root's job — this module
 * has no business observing mpv directly, and the page is already where every
 * module is told a file arrived.
 *
 * The `sameContent` check is what makes this safe to call unconditionally: when
 * the file was opened *because* the room asked for it, there is nothing to say,
 * and saying it anyway would be a second revision for one change.
 */
export async function syncNoteFileLoaded() {
  loadedAt = fileLoadedAt = performance.now();
  void readFrame(player.filePath);
  sync.ownFailed = false;
  if (!wire.on) return;
  // A failure said before this was provisional (`syncNoteLoadFailed`): the
  // room's own film has now opened — a stream slower than the grace to resolve.
  const c = wire.timeline.content;
  if (sync.failed && c && player.filePath && isRoomSource(c, player.filePath)) {
    sync.failed = false;
    sync.failedReason = '';
  }
  // Not the room's until it is known to be: see `wire.identifying`. Taken down
  // by the identification that ends it (`shareWhatIsPlaying`), not here.
  const openAt = roomOpens;
  wire.identifying = true;
  await shareWhatIsPlaying(openAt);
}

let shareRun = 0;

/// The length of a frame of what has just loaded, for `framedRev`. Read rather
/// than observed: it is needed once per file, and only in a room.
async function readFrame(src: string | null) {
  frame = 0;
  for (const name of ['container-fps', 'estimated-vf-fps']) {
    const fps = await getProperty(name, 'double').catch(() => null);
    if (player.filePath !== src) return;
    if (typeof fps === 'number' && fps >= 4 && fps <= 300) {
      frame = 1 / fps;
      return;
    }
  }
}

/// A new open began (`beforeLoad`): a failure of the last one is over, and
/// until the new file is handed to mpv the readiness says "opening" again.
export function syncNoteLoadStarting() {
  sync.ownFailed = false;
}

/**
 * mpv could not open a file (`end-file` with an error).
 *
 * When it is the room's — its stream, or a file of its torrent — the room is
 * told this player could not open it (`sync.failed`), after the same grace the
 * link box gives a failure. Without this a stream that failed left the readiness
 * at "opening" for good: nothing is open, the room has a film, nothing failed as
 * far as anybody knew. Called from the page's `loadFailed` hook with what was
 * being opened.
 *
 * **A file of the viewer's own failing in a room is a definite state too**, and
 * it was the same silence from the other side: mpv was left with nothing, the
 * room still had its film, so the readiness said "opening" until the relay's
 * grace ran out and the room named this viewer late — the host's own row read
 * "Waiting for you" — while the start screen said nothing. Now the readiness
 * says `failed` (`sync.ownFailed`) — at once for a file on disk, whose error is
 * final; after the grace for a link, whose first error may be the ytdl hook's
 * on the way to playing — and what comes back is what the page runs once it
 * has said "could not open" the usual way (`reportLoadFailure`): the way back
 * to the room's film, which the reconciler then brings to the room's position.
 * Run after the message rather than beside it, because the return's own
 * `beforeLoad` cancels a verdict still pending.
 */
export function syncNoteLoadFailed(path: string): (() => void) | null {
  const c = wire.timeline.content;
  if (!wire.on || wire.elsewhere || !c || !path) return null;
  if (!isRoomSource(c, path)) return ownLoadFailed(c, path);
  const at = performance.now();
  loadFailedAt = at;
  clearTimeout(loadFailTimer);
  loadFailTimer = setTimeout(() => {
    // Something loaded since — the ytdl hook's error on the way to a stream —
    // or the room moved on, or this is not the newest failure.
    if (loadFailedAt !== at || fileLoadedAt > at || !wire.on || sync.failed) return;
    const now = wire.timeline.content;
    if (!now || !isRoomSource(now, path)) return;
    reportOpenFailure(
      now.kind === 'url'
        ? capFor(now) === 'url' && !hasYtdlp()
          ? t('sync.needs_ytdlp')
          : ''
        : t('torrent.stream_failed'),
    );
  }, LOAD_FAIL_GRACE_MS);
  return null;
}

/// See `syncNoteLoadFailed`: a file the viewer opened, not the room's stream or
/// torrent, failed while the room is on `room`.
function ownLoadFailed(room: ContentRef, path: string): (() => void) | null {
  // The room's own local film, reopened here, is what failed: that is this
  // player not opening the room's film, and there is nothing to go back to.
  if ((room.kind === 'file' || room.kind === 'hidden') && roomCopy?.src === path && restated(roomCopy.content, room)) {
    roomCopy = null;
    reportOpenFailure('');
    return null;
  }
  const at = performance.now();
  if (!isNetworkSource(path)) sync.ownFailed = true;
  return () => {
    // Anything opened since, the room left or moved to another film, or the
    // viewer went elsewhere: the way back is no longer this one.
    // Nor while the room's film is already being opened again (a room that
    // left and came back): a second open would make that one stale.
    if (fileLoadedAt > at || player.hasFile || !wire.on || wire.elsewhere || sync.opening) return;
    if (!sameContent(wire.timeline.content, room) && !restated(wire.timeline.content, room)) return;
    sync.ownFailed = true;
    void backToRoom();
  };
}

/// The source mpv was given is the room's film: its stream, or a file of its
/// torrent (served from this player's own loopback address).
function isRoomSource(c: ContentRef, path: string): boolean {
  // By the same identity the room compares links by (`sameContent`): the copy
  // opened here may be the room's link said another way.
  if (c.kind === 'url') return sourceId(c.url) === sourceId(path);
  if (c.kind !== 'torrent') return false;
  const open = parseTorrentUrl(path);
  // The file too: a failure of one file must not be charged to its neighbour
  // the room moved on to within the grace — unless it is the one `openContent`
  // chose for the room's by name (`roomLoadSrc`).
  return (
    !!open &&
    open.infoHash.toLowerCase() === c.infoHash.toLowerCase() &&
    (open.index === c.index || path === roomLoadSrc)
  );
}

/**
 * The room's film reached its end here.
 *
 * Somebody who may drive says so: the room pauses at the end — its length —
 * instead of running on past it, so the others stand at the end too rather
 * than being carried forward into nothing. Only for the room's own film, and
 * only once: a room already paused has nothing to be told. Whoever may drive
 * also moves the room on to the next file (`onReachedEnd`); the others follow.
 */
function noteEnded() {
  if (!wire.shared || !wire.mayDrive) return;
  const tl = wire.timeline;
  if (!tl.content || tl.paused) return;
  if (sync.match !== 'exact' && sync.match !== 'rip') return;
  if (!(player.duration > 0)) return;
  publishState(true, player.duration, tl.speed || 1);
}

/**
 * Wait for the length of a local file, which is not there yet when the file is loaded (its event comes
 * a moment later). Published as 0 it left every guest's copy with nothing to be compared by, so the
 * verdict stayed `unknown` and the reconciler stood down for the whole film.
 */
async function durationKnown(src: string | null) {
  if (!src || isNetworkSource(src)) return;
  for (let i = 0; i < 20 && player.filePath === src && !(player.duration > 0); i++) {
    await new Promise((done) => setTimeout(done, 50));
  }
}

/**
 * Tell the room what this player has open.
 *
 * Separate from `syncNoteFileLoaded` because the other caller — joining a room
 * that is watching nothing — must not stamp `loadedAt`: that suppresses the
 * reconciler for a second and a half, and a `members` message is not a reason
 * to stop keeping in step.
 */
async function shareWhatIsPlaying(openAt = roomOpens, restore = false) {
  if (!wire.on) return;
  // Only the newest identification may act: A, then B, then A again before the
  // first read ended passes the path check below with the first A's answer.
  // And only the newest ends `wire.identifying` — whoever started it, a load or
  // a room with nothing on (`onRoom`) — unless it leaves the film isolated
  // (`'yield'`): a slower, superseded read must not open the window while the
  // newer one still reads.
  const mark = ++shareRun;
  const src = player.filePath;
  let held = false;
  try {
    held = (await identify(openAt, mark, restore)) === 'yield';
  } finally {
    if (mark === shareRun) {
      heldSrc = held ? src : null;
      if (!held) wire.identifying = false;
    }
  }
}

/// The file kept out of the room by an identification that yielded to the
/// room's opening film — until a load identifies anew, or the room adopts it
/// (`onTimeline`).
let heldSrc: string | null = null;
/// That hold is for a recreated room's restore (`identify`), which ends it
/// with a new identification when it lands (`onTimeline`).
let restoreHeld = false;

async function identify(openAt: number, mark: number, restore = false): Promise<'yield' | void> {
  const src = player.filePath;
  // Where the room's film was open here before this file replaced it — read
  // now, before this file's verdict overwrites it. Not while watching
  // something else ("Just me"): a film opened then is never the room's.
  const prev = wire.elsewhere ? null : roomCopy;
  await durationKnown(src);
  const ref = await contentOf(src, {
    title: player.mediaTitle,
    duration: player.duration,
    torrent: torrent.info,
  });
  // The file changed again while the hash was being read.
  if (!wire.on || player.filePath !== src || mark !== shareRun) return;
  openedHash = src && ref?.kind === 'file' && ref.hash ? { src, hash: ref.hash } : null;
  const room = wire.timeline.content;
  if (sameContent(ref, room)) {
    openedFor = ref;
    if (ref?.kind === 'file') had = 'exact';
    if (ref && src) roomCopy = { content: ref, src };
    // The room's film plays here now: a failure of an earlier copy is over
    // (`syncNoteFileLoaded` clears only a stream's or a torrent's).
    clearOpenFailure();
    endElsewhere();
    return;
  }
  // Their own copy of the room's film, not a film for the room: see `localOpen`.
  const waiting = sync.unopenable !== null;
  if (localOpen(room, ref, player.duration, { waiting, had }) === 'copy') {
    if (room && src) roomCopy = { content: room, src };
    clearOpenFailure();
    endElsewhere();
    return;
  }
  if (!ref || !src) return;
  // The room began opening its film after this one was loaded, while it was
  // being identified: that is newer than the viewer's choice, and it lands over
  // this film — nothing to cancel, ask or share. (Opened after the room's
  // request instead, the film is the newer choice: see below.)
  // Kept out of the room until that film lands (its load starts a new
  // identification) — a pause or a seek on this one would otherwise be
  // published as a position in the room's film. Should the open fail, this
  // film stays out of it.
  if (sync.opening && roomOpens !== openAt) return 'yield';
  // A recreated room whose host is still putting back its film
  // (`wire.awaitingRestore`): this one is not offered to it. Held out the
  // same way, until the restore lands (`onTimeline` adopts it when it is the
  // same film) or the wait ends (`onRoom` identifies it again).
  if (!room && wire.awaitingRestore) {
    wire.identifying = true;
    restoreHeld = true;
    return 'yield';
  }
  // The film already being watched alone, said again (the room changed around
  // it): the choice made about it stands. Only a person shares it now.
  if (wire.elsewhere && sync.own?.src === src) {
    sync.own = { ref, src };
    return;
  }
  // **Another film, and whose it is now is a question.** Nothing to ask in a
  // room watching nothing, or with nobody else in it, or for the next episode
  // of the room's own torrent (a season watched together advances like that).
  const sameTorrent =
    ref.kind === 'torrent' && room?.kind === 'torrent' && ref.infoHash === room.infoHash.toLowerCase();
  // The next (or previous) entry of the queue the room's film played from —
  // the next episode in a folder, played on by itself or by the viewer — goes
  // on for the room as the next file of its torrent does. Only the
  // neighbouring entry: a jump elsewhere in the queue is a choice, and asked
  // about like any other.
  const at = (path: string | null) => playlist.entries.findIndex((e) => e.path === path);
  // And only from the film the room is still on: after the room moved to
  // something else, the old copy's neighbour is a new choice.
  const prevSrc = prev && sameContent(prev.content, room) ? prev.src : null;
  const sameQueue = !!prevSrc && at(prevSrc) >= 0 && at(src) >= 0 && Math.abs(at(src) - at(prevSrc)) === 1;
  const alone = wire.members.length < 2;
  const blocked = cannotOpen(ref, wire.members, wire.me);
  // Not after a recreated room's restore (`restore`): the room's film was just
  // put back, and the guest's next episode of it is not the room moving on —
  // published, it would replace the restored film for everybody.
  const continues = !restore && (sameTorrent || sameQueue);
  if (wire.mayDrive && (!room || alone || continues) && blocked.length === 0) {
    shareOwn(ref, src);
    return;
  }
  const already = wire.elsewhere;
  sync.own = { ref, src };
  wire.elsewhere = true;
  // A room's film still being fetched must not land on top of this one: the
  // open is made stale and its flag taken down (`backToRoom` starts a new one).
  if (sync.opening) {
    opens.begin();
    sync.opening = false;
  }
  if (wire.mayDrive) {
    // Asked once per excursion: the next file of their own queue is still
    // theirs, and the chip goes on offering to show it.
    if (!already) {
      sync.asking = true;
      sync.cannotOpen = blocked.map((m) => m.name || t('sync.anon'));
      overlays.room = true;
    }
    return;
  }
  // A guest in a host-only room: their film, and the room is told nothing.
  // Said once — the chip says it for as long as it is true.
  if (!toldNotShared) {
    toldNotShared = true;
    showOsd(t('sync.not_shared'), { sub: t('sync.not_shared_sub') });
  }
}

/// Make the film open here the room's.
function shareOwn(ref: ContentRef, src: string) {
  endElsewhere();
  openedFor = ref;
  published = { ref, src };
  roomCopy = { content: ref, src };
  sync.unopenable = null;
  publishContent(ref, player.timePos, player.paused);
}

function endElsewhere() {
  sync.own = null;
  sync.asking = false;
  sync.cannotOpen = [];
  wire.elsewhere = false;
}

/**
 * "Show to everyone": the film this viewer opened becomes the room's, from
 * where they are in it. Only for somebody who may drive, and only while that
 * film is still the one open.
 */
export function showOwnToRoom() {
  const own = sync.own;
  if (!own || !wire.mayDrive || player.filePath !== own.src) {
    sync.asking = false;
    return;
  }
  // From the standing line rather than the question: somebody may have joined
  // since who cannot open it, and they are named before it is shown — also when
  // the question is already up, naming somebody else.
  const blocked = cannotOpen(own.ref, wire.members, wire.me).map((m) => m.name || t('sync.anon'));
  const unnamed = blocked.some((name) => !sync.asking || !sync.cannotOpen.includes(name));
  if (unnamed) {
    sync.cannotOpen = blocked;
    sync.asking = true;
    return;
  }
  shareOwn(own.ref, own.src);
}

/// "Just me": their film stays theirs; the chip and the panel keep saying so.
export function keepOwnToSelf() {
  sync.asking = false;
}

/**
 * "Back to the room's film". A torrent or a stream is opened as on joining; a
 * local file is the copy last open here when there was one, and the open
 * dialog otherwise — the room cannot send it.
 */
export async function backToRoom(): Promise<boolean> {
  if (!wire.on) return false;
  const room = wire.timeline.content;
  if (!room) {
    endElsewhere();
    return true;
  }
  if (room.kind === 'torrent' || room.kind === 'url') {
    endElsewhere();
    await openContent(room);
    return true;
  }
  if (roomCopy && restated(roomCopy.content, room)) {
    endElsewhere();
    openedFor = room;
    await loadFiles([roomCopy.src]);
    return true;
  }
  // Nothing to reopen: the viewer picks their copy, and `shareWhatIsPlaying`
  // judges it as it judges any file opened in a room. Still elsewhere until
  // then — a dialog closed without a choice leaves them on their own film.
  if (!isOurOwn(room)) sync.unopenable = room;
  return false;
}
