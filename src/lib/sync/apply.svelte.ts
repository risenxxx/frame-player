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

import { setProperty } from 'tauri-plugin-libmpv-api';
import { untrack } from 'svelte';

import { reachedEndAgain } from '../endscreen.svelte';
import { t } from '../i18n.svelte';
import { latest } from '../latest';
import { showOsd } from '../osd.svelte';
import { hasYtdlp, loadFiles, loadsBegun, player, positionNow } from '../player.svelte';
import { playlist, queueTorrent } from '../playlist.svelte';
import { parseTorrentUrl } from '../source';
import { issueSeek, seek, wantExact } from '../seek.svelte';
import { addTorrent, torrent, torrentFailureText, torrentVideos } from '../torrent.svelte';
import { followRoomTrack } from '../tracks.svelte';
import { compareLocal, contentOf, localOpen, sameContent, type MatchVerdict } from './content';
import { correctionFor, deadbandFor, speedChanged } from './drift';
import { progressOf, readinessOf, type Swarm } from './ready';
import { UNSETTLED, combine, netLevel, playLevel, pruneDisruptions, settle } from './quality';
import type { ContentRef, Member, Timeline, TrackKind } from './protocol';

/// Both kinds, in one place, so a loop over them cannot forget one.
const TRACK_KINDS: readonly TrackKind[] = ['audio', 'sub'];
import {
  checkConnection,
  initWire,
  netStats,
  publishContent,
  publishSettling,
  publishState,
  reportLink,
  reportReady,
  serverNow,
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

/// How long a failed load of the room's film is given to turn into a success
/// before it is called a failure — the same grace the link box gives
/// (`LOAD_FAIL_GRACE`): mpv's ytdl hook raises an `end-file` error on the way
/// to succeeding.
const LOAD_FAIL_GRACE_MS = 2500;

/// At the end of the file and the room is there too, give or take: a member
/// whose film ran out a moment before the room's projection did is not to be
/// hauled back a second to play it again.
const END_SLACK_S = 1;
/// The room was *put* at the end — a paused position, not a projection — when
/// it is this close to this copy's length. Tight, so a seek or a frame step
/// back from the end is followed rather than taken for the end itself.
const END_EXACT_S = 0.05;
/// A paused room's position changing while it stays paused (a frame step, a
/// seek between two still frames) is applied once it differs from here by more
/// than this — a frame is 42 ms at 24 fps and 4.2 ms at 240, and the
/// reconciler's own tolerance for a paused room (a quarter of a second) would
/// leave the step unfollowed. Below any frame, above float noise.
const STEP_ALIGN_S = 0.004;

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
  /**
   * A film this viewer opened that the room is not watching, waiting for them
   * to say whether the room should (`shareHere`) or not (`keepToMyself`).
   *
   * Asked rather than assumed, because the same gesture — opening a file —
   * means "the room is watching this now" from a host starting the evening and
   * "let me check something" from somebody in the middle of it, and publishing
   * the second restarts the film for everybody. `cannot` names the members
   * whose players say they cannot open it (`hello.caps`).
   */
  ask = $state<{ ref: ContentRef | null; src: string; cannot: string[] } | null>(null);

  /// This player is holding the room up.
  get holdingUp(): boolean {
    return wire.on && wire.waiting.includes(wire.me);
  }

  /**
   * The room's own film is open here and has not started yet — the black window
   * between the room's `loadfile` and the first frame, which a torrent can make
   * minutes long. The page keeps the loading plate up for it (`opening.busy`
   * knows nothing of a load the room started), so a viewer is told what is being
   * waited on instead of looking at nothing.
   */
  get awaitingStart(): boolean {
    if (!wire.on || !player.hasFile || this.opening) return false;
    const content = wire.timeline.content;
    if (!content || (content.kind !== 'torrent' && content.kind !== 'url')) return false;
    return this.match === 'exact' && startedSrc !== player.filePath;
  }

  /// What the room is watching, as a title to show beside "you are not
  /// watching it". Never a hidden file's name — that is the point of hiding it.
  get roomTitle(): string {
    const content = wire.timeline.content;
    if (!content) return '';
    return content.kind === 'hidden' ? t('sync.hidden') : content.title;
  }

  /// "Back to the room's film" can be done from here: a torrent or a link. A
  /// local film is the viewer's own copy to open.
  get canGoBack(): boolean {
    const content = wire.timeline.content;
    return !!content && (content.kind === 'torrent' || content.kind === 'url');
  }
}

export const sync = new Sync();

/// Only the newest attempt at opening may finish: a room that switches episode
/// twice in a second would otherwise land on whichever resolve happened to be
/// slower. The same guard the track list, the torrent poll and the recents rail
/// carry, and for the same reason.
const opens = latest();

/// The content this player last acted on, so an echo of our own publish — or a
/// re-statement of the same film with a title that arrived late — does not
/// reopen anything.
let openedFor: ContentRef | null = null;
/// The closest a file opened here has come to the room's local one (`localOpen`).
let had: MatchVerdict = 'unknown';
/// The source this player last had open *as the room's film*, so the next
/// entry of the same queue — the next episode, played on by itself or by the
/// viewer — carries on for the room rather than asking whether it should.
let roomSrc: string | null = null;
/// "The others don't see this" was said for the current stretch away from the
/// room's film — once, not at every file a guest's own queue plays next.
let toldAlone = false;
/// The file this viewer said "Just me" about. A choice, not a verdict: a
/// different rip of the room's film reads `rip`, not `mismatch`, and would
/// otherwise go on being moved and published as the room's.
let privateSrc = $state<string | null>(null);
/// The release hash of the local file open here, once it has been read: without
/// it the verdict could only compare lengths, and the host's own file read as
/// "a different rip" of itself.
let openedHash = $state<{ src: string; hash: string } | null>(null);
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
/// The room's film as this player last asked mpv to open it, for telling a
/// failed load of *that* from any other (`syncNoteLoadFailed`).
let roomLoad: { src: string; at: number } | null = null;
let loadFailTimer: ReturnType<typeof setTimeout> | undefined;
/// The file that ended here while the connection was down (`syncNoteReachedEnd`).
let endWhileAway: string | null = null;
/// The timeline before the one that just arrived, for telling a room that
/// paused, or a paused room that *moved* (`STEP_ALIGN_S`), from a restatement.
let previousTl: Timeline | null = null;
/// That move has not been applied yet: kept until the reconciler gets past its
/// guards (a file still settling, a stall), not only for the one arrival.
let alignPending = false;
/// The speed last written for drift correction, so the reconciler does not
/// rewrite mpv's `speed` every second with a value a hair from the last.
let correctedSpeed = 0;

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
  initWire({ timeline: onTimeline, room: onRoom, sameFilm: sameContent });

  // Readiness — see `reportReadiness`.
  $effect(reportReadiness);

  // Whether this viewer is on a film of their own. In the leaf, because
  // `playback` and `seek` read it to stop treating that film as the room's:
  // neither refusing its controls in a host-only room nor publishing its
  // position as the room's (`refusedByRoom`, `publishState`).
  $effect(() => {
    // Not cleared by a failed open of the room's film: the viewer's own film is
    // still the one on screen, and still not the room's.
    // `present`: a moment of reconnecting does not turn the viewer's own film
    // into the room's (which would, among other things, hold its queue).
    wire.elsewhere =
      wire.present &&
      wire.timeline.content !== null &&
      player.hasFile &&
      !sync.opening &&
      (sync.match === 'mismatch' || (privateSrc !== null && privateSrc === player.filePath));
  });

  // Where this player is on the room's own film, for `roomSrc`; and the ladder
  // towards a copy of a local one, for `localOpen`.
  $effect(() => {
    if (sync.match === 'exact' && player.filePath) {
      roomSrc = player.filePath;
      toldAlone = false;
    }
    if (sync.match === 'rip' && had !== 'exact' && sync.unopenable) had = 'rip';
  });

  // A question about a file that is no longer open has no answer worth giving.
  $effect(() => {
    // `present`: a moment of reconnecting does not withdraw the question.
    if (sync.ask && (!wire.present || sync.ask.src !== player.filePath)) sync.ask = null;
  });

  // The room's track choices, per kind and only for the kinds the room shares.
  // An effect rather than a branch in `onTimeline` precisely so that the host
  // flipping a switch takes effect at once: the timeline has not changed, but
  // what the room does with it has.
  $effect(() => {
    const tracks = wire.timeline.tracks;
    // Not onto a film of the viewer's own; reset, so returning to the room's
    // film applies its choices at once.
    const away = wire.elsewhere;
    for (const kind of TRACK_KINDS) {
      if (away || !wire.shares(kind)) {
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
  });

  // Inside an effect rather than beside one, so the interval is torn down with
  // the component instead of outliving it — which under HMR means one extra
  // reconciler per edit, each writing mpv's `speed` on its own schedule.
  $effect(() => {
    const timer = setInterval(() => {
      reconcile();
      assessLink();
      // A resolve grows nothing the effect could notice, so its steps are
      // counted here (`progressOf`).
      untrack(reportReadiness);
    }, TICK_MS);
    return () => clearInterval(timer);
  });

  // The room closed under us — the relay restarted and could not re-create it
  // (an older relay) — said where the viewer is looking, not only in a panel
  // they may never open. The panel keeps the sentence.
  $effect(() => {
    if (wire.error === 'room_closed') untrack(() => showOsd(t('sync.room_closed'), { sub: t('sync.room_closed_sub') }));
  });

  // Back into view after the lid, a minimized window or another desktop:
  // whatever happened to the connection meanwhile has not been looked at.
  $effect(() => {
    const onVisible = () => {
      if (!document.hidden) checkConnection();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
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
 * Tell the room whether it may play, why not, and how far along this player is.
 *
 * Readiness. The relay freezes the room while anybody is not ready, which is
 * what makes watching a torrent together bearable — so this has to be honest
 * in both directions: too eager and the others watch ahead of a viewer who is
 * still buffering, too shy and one slow machine holds an evening. The rule
 * itself is `ready.ts`, a leaf: this is the decision in the feature whose every
 * mistake is invisible from outside, so it is pinned by tests rather than by
 * reading an effect.
 */
function reportReadiness() {
  const swarm = swarmNow();
  const { ready, reason } = readinessOf({
    hasFile: player.hasFile,
    // See `startedSrc`: "a file is open" is not "playback began".
    playing: startedSrc === player.filePath,
    stalled: player.stalled,
    opening: sync.opening,
    failed: sync.failed,
    unopenable: sync.unopenable !== null,
    roomHasContent: wire.timeline.content !== null,
    resolving: torrent.resolving,
    elsewhere: wire.elsewhere,
    swarm,
  });
  const resolving = sync.opening && torrent.resolving;
  const progress = progressOf({
    resolvingMs: resolving ? Date.now() - torrent.resolvingSince : null,
    bytes: swarm ? (torrent.status?.file_done ?? 0) : null,
    cachePct: player.cacheBuffering,
  });
  reportReady(ready, reason, progress);
}

/// The torrent feeding the open file, as readiness sees it — or null for a
/// file that is not a torrent, or one that has fully arrived.
function swarmNow(): Swarm | null {
  const s = torrent.status;
  if (!s || s.state !== 'live' || !player.filePath || !parseTorrentUrl(player.filePath)) return null;
  if (s.file_size > 0 && s.file_done >= s.file_size) return null;
  // What the film needs: its size over its length, at the room's speed. Before
  // mpv knows the length — the very wait this is about — the room's own
  // reference says it, as version 2 reads it; without that a stalled start
  // read "loading" here and "downloading slowly" there.
  const room = wire.timeline.content;
  const length = player.duration > 0 ? player.duration : room?.kind === 'torrent' ? room.duration : 0;
  return {
    peers: s.peers,
    peersSeen: s.peers_seen,
    downBps: s.down_bps,
    needBps: s.file_size > 0 && length > 0 ? (s.file_size / length) * (wire.timeline.speed || 1) : 0,
  };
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
  const prev = previousTl;
  previousTl = next;
  // A content change is the one thing that cannot wait for the reconciler: it
  // means a different film, and every second of delay is a second of the wrong
  // one. Handled before the self-check, because our own publish is exactly what
  // tells us the open we started is the one the room settled on.
  if (!sameContent(next.content, openedFor)) {
    if (compareLocal(next.content, currentLocal()) === 'exact') {
      // The room moved to the very film open here — nothing to open, and a
      // "Just me" said about this film no longer holds: it is the room's now.
      openedFor = next.content;
      privateSrc = null;
      sync.ask = null;
      // And an open of the room's previous film still on its way is not wanted:
      // left current, it would load that film over this one when it lands.
      // Made stale here; if its `loadfile` has already gone, it puts this film
      // back itself (`putBackReturned`), since mpv loads what it was sent.
      opens.begin();
      sync.opening = false;
      returnedTo = player.filePath ? { content: next.content, src: player.filePath } : null;
    } else if (!wire.elsewhere) {
      void openContent(next.content);
    }
    // While elsewhere, the room's new film is not opened over the viewer's
    // own: the notice names it, and "Back to the room's film" opens it.
  }
  // The same film by identity, or — for a local copy whose hash could not be
  // read, which `sameContent` never calls the same — the very same reference
  // the room has been carrying.
  const sameFilm =
    prev !== null &&
    (sameContent(prev.content, next.content) || JSON.stringify(prev.content) === JSON.stringify(next.content));
  // A move of a paused room, or a playing room that paused: the paused frame
  // is followed to the frame, once. A pause is where a frame step made while
  // the room played lands too — published a third of a second after it, while
  // the others played on — and below 1× a short run of steps can sit inside
  // the paused tolerance, telling it from a plain pause by distance would miss
  // it. Kept across a restatement that moves nothing — another member's track
  // change while the move still waits for the reconciler's guards — and
  // dropped by anything that is not the same film standing still.
  const moved =
    prev !== null && sameFilm && next.paused && (!prev.paused || Math.abs(prev.position - next.position) > 1e-3);
  alignPending = !fromSelf && sameFilm && next.paused && (moved || alignPending);
  if (fromSelf) return;
  // Everything else goes through the ordinary path, so there is one place that
  // decides whether this player may be touched at all.
  reconcile();
}

function onRoom() {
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
  // Not while the viewer is being asked about this very film: every `members`
  // broadcast lands here, and each would read the release hash again and ask
  // the question afresh.
  if (wire.on && !wire.timeline.content && player.hasFile && !sync.ask) void shareWhatIsPlaying();
  // Back in the room after the film ended here meanwhile: on the same film
  // (a room that moved on has loaded another, which is not at its end), the
  // end is said and the end screen's advance judged now.
  if (wire.on && endWhileAway !== null) {
    const ended = endWhileAway;
    endWhileAway = null;
    // Still that file, and the room not opening another over it: the welcome
    // applies the room's timeline first, so a film changed meanwhile is
    // already being opened (`sync.opening`) while the old one's end and
    // verdict are still on the mirrors.
    if (player.eofReached && player.filePath === ended && !sync.opening) {
      syncNoteReachedEnd();
      reachedEndAgain();
    }
  }
  if (!wire.on) {
    endWhileAway = null;
    // Leaving a room must not leave the film running at a corrected speed.
    restoreSpeed();
    forgetRoomLoad();
    previousTl = null;
    alignPending = false;
    sync.unopenable = null;
    sync.opening = false;
    sync.failed = false;
    sync.failedReason = '';
    sync.ask = null;
    openedFor = null;
    had = 'unknown';
    roomSrc = null;
    toldAlone = false;
    privateSrc = null;
    followed.audio = null;
    followed.sub = null;
  }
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
  // The previous attempt's failure is not this one's: its timer firing while
  // this film resolves would report the wrong film as unopenable.
  forgetRoomLoad();
  returnedTo = null;
  openedFor = ref;
  had = 'unknown';
  sync.ask = null;
  privateSrc = null;
  sync.unopenable = null;
  sync.failed = false;
  sync.failedReason = '';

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
      sync.unopenable = ref;
      return;
    }

    if (ref.kind === 'url' && !hasYtdlp() && looksLikePage(ref.url)) {
      // A page, not a file, and nothing here can read a page: mpv would try,
      // fail and leave the room waiting for this viewer. Said at once. Any
      // other link goes to mpv, and if it fails there, `syncNoteLoadFailed`
      // says so after its grace.
      reportOpenFailure(t('sync.need_ytdlp'));
      return;
    }

    sync.opening = true;
    if (ref.kind === 'url') {
      roomLoad = { src: ref.url, at: performance.now() };
      const at = loadsBegun();
      await loadFiles([ref.url]);
      if (run.stale) return putBackReturned(at + 1);
    } else {
      const info = await addTorrent(ref.magnet);
      if (run.stale) return;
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
      roomLoad = { src: file.url, at: performance.now() };
      const at = loadsBegun();
      await loadFiles([file.url]);
      if (run.stale) return putBackReturned(at + 1);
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

/**
 * The film the room went back to while an open of another one was on its way,
 * and where it is open here (`onTimeline`).
 */
let returnedTo: { content: ContentRef | null; src: string } | null = null;

/**
 * Undo a stale open's `loadfile`. Making the open stale stops what it has not
 * done yet; a `loadfile` already sent is mpv's, and it loads the other film
 * over the one the room went back to. While the room is still on that film,
 * and no other load has begun since the stale one (`load` is its number), it
 * is loaded again — the reconciler puts it at the room's position.
 */
function putBackReturned(load: number) {
  const back = returnedTo;
  if (!back || !wire.on || !sameContent(wire.timeline.content, back.content)) {
    returnedTo = null;
    return;
  }
  // Not over a film the viewer opened meanwhile — a load begun after the stale
  // one is theirs (a film of a member's own is theirs), now or while this one
  // waits in `beforeLoad`. Nor consumed by an older completion that is turned
  // away here: a newer stale open (the room went A, C, back to B) still needs it.
  if (loadsBegun() !== load) return;
  returnedTo = null;
  openedFor = back.content;
  void loadFiles([back.src], { yieldToNewer: true }).catch((e) => console.warn('[sync] could not reload the room\'s film:', e));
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
 * Leave the film this viewer opened for themselves and go back to the room's.
 *
 * Only for what can be fetched from here — a torrent or a link (`canGoBack`);
 * a local film is a copy the viewer has to open. The same open the room's own
 * arrival runs, position and all: the reconciler takes it to where the room is.
 */
export function backToRoom() {
  if (!wire.on || !sync.canGoBack) return;
  void openContent(wire.timeline.content);
}

/**
 * Put the film this viewer has open in front of the room — the answer to the
 * question `sync.ask` asks, and the second button beside "you are not watching
 * what the room is".
 */
export async function shareHere() {
  if (!wire.on || !wire.mayDrive || !player.filePath) return;
  const pending = sync.ask;
  sync.ask = null;
  const src = player.filePath;
  // The room this was asked in: the hash can take seconds, and a viewer who
  // moved to another room meanwhile did not ask to show it there.
  const room = `${wire.room}/${wire.me}`;
  const ref =
    pending && pending.src === src
      ? pending.ref
      : await contentOf(src, { title: player.mediaTitle, duration: player.duration, torrent: torrent.info });
  if (!wire.on || `${wire.room}/${wire.me}` !== room || player.filePath !== src) return;
  publishOpened(ref, src);
}

/// "Just me": the film stays this viewer's, and the room is left alone.
export function keepToMyself() {
  privateSrc = sync.ask?.src ?? player.filePath;
  sync.ask = null;
}

/// Members whose player says it cannot open `ref` — by the capabilities their
/// `hello` listed. A member with no list (an older player) is not guessed at.
function membersWhoCannot(ref: ContentRef | null): string[] {
  if (!ref || ref.kind === 'hidden') return [];
  return wire.members
    .filter((m: Member) => m.id !== wire.me && Array.isArray(m.caps) && m.caps.length > 0)
    .filter((m) => !m.caps!.includes(ref.kind))
    .map((m) => m.name || t('sync.anon'));
}

function publishOpened(ref: ContentRef | null, src: string) {
  privateSrc = null;
  openedFor = ref;
  roomSrc = src;
  sync.unopenable = null;
  had = ref?.kind === 'file' ? 'exact' : had;
  publishContent(ref, player.timePos, player.paused);
}

/**
 * Say that opening the room's content did not work, in all three places at once.
 *
 * The popup is what a viewer sees if they are looking; the state is what the
 * chip and the panel read afterwards, because an OSD is gone long before
 * somebody opens the panel to find out why their window is empty while the room
 * plays on.
 */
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
  if (sync.match === 'mismatch' || wire.elsewhere) return;
  // **At the end of the film, stand still.** mpv has parked on the last frame
  // and paused itself (`keep-open`); the room does not know the length, so its
  // projection runs on past it. Unpausing here, and later seeking past the
  // end, restarted the end screen's countdown over and over. The member who
  // got here first tells the room (`syncNoteReachedEnd`); until the room moves
  // somewhere earlier, this player stays where the film ended.
  if (atEnd()) return;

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
  let plan = correctionFor(drift, tl.speed, tl.paused, deadbandFor(wire.uncertainty));
  // A room that paused, or a paused room that moved — somebody stepped a
  // frame — is followed to the frame, once, on the first pass that gets this far after it arrived. The
  // ordinary once-a-second pass keeps the ordinary tolerance, so two copies a
  // few milliseconds apart are not seeked forever.
  const align = alignPending;
  alignPending = false;
  if (align && tl.paused && plan.do === 'nothing' && Math.abs(drift) > STEP_ALIGN_S) {
    plan = { do: 'seek' };
  }
  switch (plan.do) {
    case 'seek':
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

/// This player is parked on the last frame, and the room is at the end too.
/// A playing room's projection gets a second of slack — it runs on past the
/// length — while a paused room has to have been *put* at the end: a seek or a
/// frame step back from it is the room moving, and is followed.
function atEnd(): boolean {
  if (!player.eofReached || player.duration <= 0) return false;
  const tl = wire.timeline;
  if (tl.paused) return tl.position >= player.duration - END_EXACT_S;
  return targetPosition() >= player.duration - END_SLACK_S;
}

/**
 * The film ran out here.
 *
 * The room's timeline knows nothing of lengths, so somebody has to tell it the
 * film is over — or it goes on "playing" past the end, and every member who
 * joins later is seeked to a position that is not in the file. The member who
 * gets there first and may drive publishes a pause at the end; anyone else
 * just holds (the reconciler stands still at the end, `atEnd`). Moving on to
 * the next file is the end screen's, and in a room it is done only by somebody
 * who may drive it — the others follow the room (`roomHoldsAdvance`).
 */
export function syncNoteReachedEnd() {
  // Reached while the connection is down: kept, and judged again once it is
  // back (`onRoom`) — whether this viewer may drive is not known until then,
  // and nothing else would retry it: the film sits at its end, and the
  // reconciler stands still there (`atEnd`).
  if (!wire.on && wire.present) {
    endWhileAway = player.filePath;
    return;
  }
  if (!wire.on || wire.elsewhere || !wire.mayDrive || !wire.timeline.content) return;
  // Only about the film the room is on. A film of the viewer's own that the
  // room cannot vouch for (`unknown`: a hidden one, a local copy of no known
  // length) ending here says nothing about where the room's film is.
  // Judged now, not read from `sync.match`: after a reconnect the room may be
  // on another film whose verdict the effect has not computed yet.
  const match = compareLocal(wire.timeline.content, currentLocal());
  if ((match !== 'exact' && match !== 'rip') || player.duration <= 0) return;
  const tl = wire.timeline;
  // Already said, by us or by somebody else.
  if (tl.paused && tl.position >= player.duration - END_SLACK_S) return;
  publishState(true, player.duration, tl.speed || 1);
}

/**
 * mpv could not open something. If it was the room's film, that is a failure
 * the room has to hear about — the viewer is otherwise "opening" for ever, and
 * holding the room up until the grace lets them go.
 *
 * Judged after the same grace the link box gives an `end-file` error, and only
 * when nothing of the room's film has started meanwhile.
 */
export function syncNoteLoadFailed() {
  const attempt = roomLoad;
  // `present`, not `on`: a lost connection is not leaving the room. The
  // failure is said here all the same, and the readiness it turns into goes
  // out with the welcome that brings the connection back (`sendReady`) — a
  // failure dropped here would leave the room waiting on an "opening" that
  // nothing retries.
  if (!wire.present || !attempt) return;
  clearTimeout(loadFailTimer);
  loadFailTimer = setTimeout(() => {
    if (!wire.present || roomLoad !== attempt) return;
    if (startedSrc === attempt.src && player.filePath === attempt.src) return;
    if (player.hasFile && player.filePath === attempt.src) return;
    roomLoad = null;
    const isLink = wire.timeline.content?.kind === 'url';
    reportOpenFailure(isLink ? t(hasYtdlp() ? 'sync.link_failed' : 'sync.need_ytdlp') : '');
  }, LOAD_FAIL_GRACE_MS);
}

/**
 * A link that names a web page, which only yt-dlp can turn into a film.
 * Positive rather than "anything that is not a known media extension": a
 * stream address often has no extension at all, and turning it away here
 * would refuse something mpv plays by itself. Wrong the other way it costs a
 * load that fails and is reported after the grace (`syncNoteLoadFailed`).
 */
function looksLikePage(url: string): boolean {
  try {
    return /\.(html?|php|aspx?|jsp)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function forgetRoomLoad() {
  roomLoad = null;
  clearTimeout(loadFailTimer);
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
  if (roomLoad && roomLoad.src === player.filePath) {
    roomLoad = null;
    clearTimeout(loadFailTimer);
  }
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
  loadedAt = performance.now();
  await shareWhatIsPlaying();
}

let shareRun = 0;

/**
 * Tell the room what this player has open.
 *
 * Separate from `syncNoteFileLoaded` because the other caller — joining a room
 * that is watching nothing — must not stamp `loadedAt`: that suppresses the
 * reconciler for a second and a half, and a `members` message is not a reason
 * to stop keeping in step.
 */
async function shareWhatIsPlaying() {
  if (!wire.on) return;
  // Only the newest identification may act: A, then B, then A again before the
  // first read ended passes the path check below with the first A's answer.
  const mark = ++shareRun;
  const src = player.filePath;
  // Where this player was on the room's film before this file replaced it —
  // read now, before the new file's verdict overwrites it.
  const prevRoomSrc = roomSrc;
  await durationKnown(src);
  const ref = await contentOf(src, {
    title: player.mediaTitle,
    duration: player.duration,
    torrent: torrent.info,
  });
  // The file changed again while the hash was being read.
  if (!wire.on || !src || player.filePath !== src || mark !== shareRun) return;
  openedHash = ref?.kind === 'file' && ref.hash ? { src, hash: ref.hash } : null;
  const room = wire.timeline.content;
  if (sameContent(ref, room)) {
    openedFor = ref;
    if (ref?.kind === 'file') had = 'exact';
    return;
  }
  // Their own copy of the room's film, not a film for the room: see `localOpen`.
  const waiting = sync.unopenable !== null;
  if (localOpen(room, ref, player.duration, { waiting, had }) === 'copy') return;

  // **Another film, in a room.** Whether the room should watch it is a question
  // only the viewer can answer, so it is asked — unless the answer is obvious.
  if (!wire.mayDrive) {
    // A guest in a host-only room: their own film, and the room is not touched.
    // Said once, because nothing else on screen would — the room's panel goes
    // on describing a film this viewer is not watching.
    if (room && !toldAlone) {
      toldAlone = true;
      showOsd(t('sync.just_you'), { sub: t('sync.just_you_sub') });
    }
    return;
  }
  // "Just me" said about this file stands until the viewer shows it themselves
  // (`shareHere`): every membership change runs this again for a room with
  // nothing on, and the member it was said because of leaving is not consent.
  if (privateSrc !== null && privateSrc === src) return;
  // Only for a new kind of source: a member who could not open the room's
  // torrent has already been told about the first episode.
  const cannot = room?.kind === ref?.kind ? [] : membersWhoCannot(ref);
  const alone = wire.members.length < 2;
  // Carrying on with the room's own film: another file of its torrent (any of
  // them — a season pack is one release the room chose), or the next entry of
  // the queue the room's film was playing from.
  const sameTorrent =
    room?.kind === 'torrent' && ref?.kind === 'torrent' && room.infoHash === ref.infoHash;
  // The neighbouring entry only: jumping to another place in the queue is a
  // choice, and is asked about like any other.
  const at = (path: string | null) => playlist.entries.findIndex((e) => e.path === path);
  const sameQueue =
    !!prevRoomSrc && at(prevRoomSrc) >= 0 && at(src) >= 0 && Math.abs(at(src) - at(prevRoomSrc)) === 1;
  const obvious = alone || !room || sameTorrent || sameQueue;
  if (obvious && cannot.length === 0) {
    publishOpened(ref, src);
    return;
  }
  sync.ask = { ref, src, cannot };
}

/**
 * Wait, briefly, for mpv to know the length of what has just opened.
 *
 * The room is told the length with the film (a local one is recognised by it),
 * and `file-loaded` can arrive before `duration` does — a copy published with
 * no length cannot be matched by anybody. A second at most, then it goes with
 * whatever is known.
 */
async function durationKnown(src: string | null) {
  for (let i = 0; i < 20 && src && player.filePath === src && !(player.duration > 0); i++) {
    await new Promise((done) => setTimeout(done, 50));
  }
}
