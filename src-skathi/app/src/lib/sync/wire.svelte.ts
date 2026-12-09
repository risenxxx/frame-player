/**
 * The connection to a room: the socket, the clock offset, and the one function
 * everything else in the player calls to say that the timeline moved.
 *
 * **This module imports nothing from the player, and that is load-bearing.**
 * `playback.svelte.ts` and `seek.svelte.ts` publish into it, and both of those
 * already sit high in the import graph — `playback` reaches `cast`, `seek`
 * reaches `thumbs`. If the bus reached back for `player` or `cast` to *apply*
 * what arrives, that would be a cycle, and a cycle here costs no error and no
 * warning: the bundler resolves it and leaves a module-evaluation order nobody
 * chose (`bun run check-imports` is what says so out loud). So the bus is cut in
 * two along that line — publishing goes *down* into this leaf, and applying goes
 * *up*, in `apply.svelte.ts`, which is above everything and is reached only
 * through the callbacks registered here.
 *
 * The one thing worth knowing about the shape of the wire: what travels is the
 * **timeline after a change, never the change**. A replayed action ("seek back
 * five") is not idempotent, does not survive a dropped message, and cannot
 * answer the only question a late-joining or lagging viewer has, which is where
 * they should be *now*. A snapshot answers all three.
 */

import {
  CODE_LENGTH,
  PROTOCOL_VERSION,
  emptyTimeline,
  isErrorCode,
  normalizeCode,
  positionAt,
  shouldApply,
  type ClientMsg,
  type ContentRef,
  type ErrorCode,
  type Member,
  type RelayCap,
  type RoomRules,
  type ServerMsg,
  type SharedTracks,
  type Timeline,
  type TrackKind,
} from './protocol';
import {
  estimateOffset,
  offsetUncertainty,
  pushSample,
  relayClock,
  sampleOf,
  type Sample,
} from './clock';
import { LOST_AFTER_MS, netFigures, type LinkWord, type NetStats } from './quality';
import { noteFailed, noteWorked, routes } from '../mirror';

/**
 * The relay this build points at by default.
 *
 * A setting overrides it, and an **empty setting means this**, which is why
 * `setRelayUrl('')` removes the key rather than storing a blank: clearing the
 * field in the settings sheet has to restore the default rather than turn the
 * feature off. `server/` is the whole of what has to be deployed to run your own.
 *
 * Not a secret and not an identity: the relay learns a room code, a display
 * name and what the room is watching (unless it is hidden), and it holds none of
 * it for longer than the evening. What it never sees is the film.
 */
export const DEFAULT_RELAY = 'relay.frameplayer.app';

const RELAY_KEY = 'frameplayer.relay';
const NAME_KEY = 'frameplayer.syncName';

/// Reconnect backoff. Short enough that a Wi-Fi blip is invisible, long enough
/// that a relay that is down is not hammered by every player that ever joined.
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000] as const;

/// Pings are frequent while the offset settles and rare afterwards — it is an
/// estimate of a clock, not a heartbeat (the relay's own ping is that).
const PING_FAST_MS = 500;
const PING_FAST_COUNT = 8;
/**
 * Ten seconds, not thirty.
 *
 * The offset is no longer only used to place the playhead — it now *sets the
 * correction band* (`deadbandFor`), so a stale uncertainty makes the room
 * needlessly loose. A ping is a few dozen bytes and this is six a minute; the
 * window of eight samples then refreshes about once a minute, which is fast
 * enough to follow a laptop moving between networks and slow enough to be
 * invisible.
 */
const PING_SLOW_MS = 10_000;

/**
 * How long after our own publish the timeline is treated as ours rather than the
 * room's.
 *
 * Between sending a seek and hearing it back, the authoritative timeline still
 * describes where the film *was* — so drift correction, which is the thing
 * watching for exactly that difference, would haul playback back to the old
 * position and then the echo would send it forward again. The window is one
 * round trip plus room to spare.
 */
const PUBLISH_SETTLE_MS = 1500;

/**
 * The watchdog. A socket whose network went away says nothing: no close, no
 * error, until TCP gives up minutes later — the relay notices at its next ping,
 * the player did not notice at all, and the room panel went on showing a room
 * it was no longer in. So the clock loop's own pings are watched: a ping not
 * answered in `PING_MISSED_MS` is missed, after one miss the next go every
 * `PING_SUSPECT_MS` instead of every ten seconds, and `MISSED_TO_RECONNECT` in
 * a row close the socket and open another at once — the resume token brings
 * the same member back. A socket gone silent is noticed in sixteen seconds at
 * most (the ten until the next ping, then three missed two seconds apart).
 */
const PING_MISSED_MS = 1500;
const PING_SUSPECT_MS = 2000;
const MISSED_TO_RECONNECT = 3;

/**
 * How long a socket to the built-in relay may take to open and be answered —
 * `welcome` or a refusal to its `hello` — before the attempt is given up and
 * the next one goes to its other name (`mirror.ts`): a network that lets the
 * socket open and then passes nothing is cut as surely as one that never lets
 * it open. 3 s, one
 * more for every second failed attempt, up to 15 s, so a merely slow network
 * still gets through. A relay the viewer chose has no other name, and its
 * sockets wait as long as the system lets them.
 */
export function openTimeoutMs(attempt: number): number {
  return Math.min(15_000, 3000 * (1 + Math.floor(attempt / 2)));
}
/// When a ping is looked at again, to start the suspect cadence early.
const PING_LOOK_MS = PING_MISSED_MS + 100;

/**
 * A machine that slept. The wall clock jumped while no timer ran, so whatever
 * the socket says, it is a socket of before the sleep: closed and opened again
 * at once rather than when the pings notice. Skathi keeps a hidden window's
 * timers within a tenth of a second (its background tick), so a beat this late
 * is a sleep or a stopped process, not a minimised window.
 */
const WAKE_BEAT_MS = 2000;
const WAKE_GAP_MS = 10_000;

/** A refusal worth showing, or a socket that will not open. `room_gone`: the
 * room this player was in is not on the relay any more and could not be made
 * again (a restart, and a relay that cannot recreate). */
export type SyncError = ErrorCode | 'unreachable' | 'no_relay' | 'room_gone';

export type Phase = 'off' | 'connecting' | 'joined';

export interface RoomEvent {
  /// `late`: the room stopped waiting for somebody (`Member.late`). `away`:
  /// somebody's connection was lost and the relay keeps their place
  /// (`Member.away`). `restored`: the relay had restarted and this player made
  /// the room again under its code (`hello.recreate`).
  kind: 'joined' | 'left' | 'host' | 'late' | 'away' | 'restored';
  name: string;
  /// `host` after somebody left: the member who has it now. `host` on its own:
  /// whether that is this viewer.
  host?: string;
  me?: boolean;
  /// `late`: what they were doing when the room went on without them.
  reason?: string;
  /// `performance.now()` when it happened — the chip fades it out on age.
  at: number;
}

class Wire {
  phase = $state<Phase>('off');
  /**
   * The relay's address this player reached it by (`https://…`, no path), or ''
   * while not connected. The built-in relay has two names (`mirror.ts`); the
   * invitation names the one that worked here. Both reach one relay, so guests
   * who came by the other name are in the same room.
   */
  via = $state('');
  /// The room code, once the relay has answered. Never what was typed.
  room = $state('');
  me = $state('');
  host = $state('');
  hostOnly = $state(false);
  /// The room's own rules about tracks. Defaults mirror the relay's, so a
  /// panel opened before the handshake lands does not show the wrong answer.
  shareAudio = $state(true);
  shareSubs = $state(false);
  members = $state<Member[]>([]);
  /// Ids of members the room is waiting for. Ours included, when it is us.
  waiting = $state<string[]>([]);
  timeline = $state<Timeline>(emptyTimeline());
  /// The last refusal. Cleared by the next successful action.
  error = $state<SyncError | null>(null);
  /// How far our clock estimate could be out, in milliseconds. Shown to the
  /// viewer *and* used: it sets how tightly the room is held (`deadbandFor`).
  uncertainty = $state(Infinity);
  /// The fastest recent round trip to the relay and the spread above it, for
  /// this viewer's own tooltip. Null before the first pong.
  net = $state<{ rtt: number; spread: number } | null>(null);
  /// What this viewer last told the room about how well it is keeping up —
  /// shown on its own row from here rather than from the echo, so the dot does
  /// not wait a round trip to agree with itself.
  link = $state<LinkWord | null>(null);
  /**
   * The last thing that happened to the room's membership, for the indicator.
   *
   * Somebody arriving or leaving is the one change a viewer cannot infer from
   * the film: playback simply carries on, or stops, with nothing to say who did
   * it. The chip announces it for a few seconds and then goes back to the
   * roster — a notification rather than a state, which is why it carries the
   * time it happened rather than a flag somebody has to clear.
   */
  event = $state<RoomEvent | null>(null);
  /// What the relay said it understands beyond the first version
  /// (`welcome.caps`). Empty for an older relay, which sends no list at all —
  /// and a message type it does not know is answered with an error for the
  /// rest of the session, so `can` is asked before sending one.
  caps = $state<string[]>([]);
  /**
   * This viewer is watching something other than the room's film, by choice
   * (`sync.own` in apply.svelte.ts says what).
   *
   * Here rather than there because the verbs read it, and they may only reach
   * this leaf: while it is true nothing this viewer does is the room's — a
   * pause pauses their own film, and publishing it would move the room's film
   * to a position in another one — and nothing the room does is theirs.
   */
  elsewhere = $state(false);
  /// A file has just loaded here and is not known yet to be the room's film
  /// (`syncNoteFileLoaded` reads its identity, which takes a moment). Until it
  /// is, nothing done to it is published: a pause in that window would move the
  /// room's film to a position in another one.
  identifying = $state(false);

  /// Back in a room the relay forgot and made again, as a guest: the member
  /// who is its host now is putting back what it was watching (`restore`).
  /// Until that lands — or the room turns out to have nobody else in it, or
  /// `RESTORE_WAIT_MS` passes — a film of this player's own is not published
  /// into it: arriving after the restore, it would replace the room's film.
  awaitingRestore = $state(false);

  /// In a room at all — what every publisher checks before doing anything.
  get on(): boolean {
    return this.phase === 'joined';
  }

  /// Somebody is holding the room up.
  get waitingFor(): Member[] {
    return this.members.filter((m) => this.waiting.includes(m.id));
  }

  /// What this viewer does to playback is the room's: in a room, and on its film.
  get shared(): boolean {
    return this.on && !this.elsewhere && !this.identifying && !this.awaitingRestore;
  }

  /// The relay listed this among what it understands.
  can(cap: RelayCap): boolean {
    return this.on && this.caps.includes(cap);
  }

  /// This viewer may move the timeline.
  get mayDrive(): boolean {
    return this.on && (!this.hostOnly || this.me === this.host);
  }

  get isHost(): boolean {
    return this.on && this.me === this.host;
  }

  /// Whether this kind of track choice is the room's, in both directions —
  /// published when made here, and taken when made elsewhere. One answer, so
  /// two members cannot disagree about what the room does.
  shares(kind: TrackKind): boolean {
    if (this.elsewhere || this.identifying || this.awaitingRestore) return false;
    return kind === 'audio' ? this.shareAudio : this.shareSubs;
  }
}

export const wire = new Wire();

// ---- settings ---------------------------------------------------------------
//
// The two that are genuinely this machine's: where to connect, and what to call
// yourself. Everything else about a shared session is the *room's* and arrives
// from the relay — see `RoomRules`.

export function relayUrl(): string {
  try {
    return localStorage.getItem(RELAY_KEY) ?? DEFAULT_RELAY;
  } catch {
    return DEFAULT_RELAY;
  }
}

export function setRelayUrl(url: string) {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (clean) localStorage.setItem(RELAY_KEY, clean);
    else localStorage.removeItem(RELAY_KEY);
  } catch {
    // not critical: the address simply will not survive a restart
  }
}

export function displayName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setDisplayName(name: string) {
  try {
    const clean = name.trim().slice(0, 32);
    if (clean) localStorage.setItem(NAME_KEY, clean);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    // not critical
  }
}

/**
 * The websocket address for an `https://relay.example` style setting.
 *
 * Plain `ws://` is refused unless it is loopback, and that is not fussiness: the
 * relay carries what everyone in the room is watching, so a cleartext connection
 * hands it to every network between here and there. Loopback is exempt because
 * that is the development case and it never leaves the machine.
 */
export function socketUrl(setting: string): string | null {
  // Trimmed only. Stripping trailing slashes *before* the scheme is detected
  // turns `http://` into `http:`, which no longer looks like it has a scheme —
  // so it was prefixed again and parsed as a host literally named `http`. The
  // path is tidied below, after there is a URL to tidy.
  const raw = setting.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!url.hostname) return null;
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  if (url.protocol === 'http:' || url.protocol === 'ws:') {
    if (!loopback) return null;
    url.protocol = 'ws:';
  } else if (url.protocol === 'https:' || url.protocol === 'wss:') {
    url.protocol = 'wss:';
  } else {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/$/, '')}/ws`;
}

// ---- subscribers ------------------------------------------------------------
//
// `apply.svelte.ts` registers here. Callbacks rather than the module being
// imported, because that is the whole reason this file is a leaf.

type TimelineHandler = (timeline: Timeline, fromSelf: boolean) => void;
/// `welcome`: the room was (re)joined just now, rather than changed around us.
type RoomHandler = (welcome: boolean) => void;

let onTimelineCb: TimelineHandler = () => {};
let onRoomCb: RoomHandler = () => {};

export function initWire(handlers: { timeline?: TimelineHandler; room?: RoomHandler }) {
  if (handlers.timeline) onTimelineCb = handlers.timeline;
  if (handlers.room) onRoomCb = handlers.room;
}

// ---- the connection ---------------------------------------------------------

let socket: WebSocket | null = null;
/// The room we mean to be in. Kept across a drop, which is what makes a
/// reconnect land in the same room rather than opening a new one.
let wantRoom: string | null = null;
/// How many times a room has been left (joining one leaves the last first): an
/// open made for a room checks it did not change while the open waited.
let leaves = 0;
export const roomLeaves = () => leaves;
let wantJoin = false;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let pingTimer: ReturnType<typeof setTimeout> | undefined;
let pingsSent = 0;
/// The address the socket was opened with, for a reconnect.
let wantUrl = '';
/// The address the current socket was actually opened to: `wantUrl` or its mirror.
let openedTo = '';
let openTimer: ReturnType<typeof setTimeout> | undefined;
/// The watchdog's beat (`WAKE_BEAT_MS`) and when it last ran.
let wakeTimer: ReturnType<typeof setInterval> | undefined;
let lastBeat = 0;
/**
 * This member's way back after a lost connection (`welcome.resume`), for the
 * room it was given in. In memory only: it is a credential for one room on one
 * relay process, and a player started again is somebody joining again.
 */
let resume: { room: string; token: string } | null = null;
/// The room this player has been in during this attempt to be in one — what
/// makes a `hello` a return rather than a first join (`recreate`, `room_gone`).
let beenIn = '';
/// The `hello` on this socket asked for the room to be made again, and
/// whether that has already been retried once since the last `welcome`. A room
/// the relay's sweeper closes during the handshake answers `no_room` even to
/// `recreate` (it was found, then closed); the next `hello` makes it.
let sentRecreate = false;
let recreateRetried = false;
/// What the last `welcome` said the relay understands, kept across a drop:
/// a `hello` is sent before the next one says it again.
let relayCaps: string[] = [];
/// Who this player was in the room before the socket went — to tell a return
/// from a room made again after a restart.
let lastMe = '';

let samples: Sample[] = [];
/// The last few pings, answered or not. The clock estimator only ever sees the
/// ones that came back, which is exactly why it cannot tell a connection that
/// has stalled for ten seconds from one that is fine: this can.
let pings: { c: number; answered: boolean }[] = [];
const PING_LOG = 8;
/// Relay clock minus ours, milliseconds. Seeded from the handshake so there is a
/// usable value before the first round trip completes.
let offset = 0;
let publishedUntil = 0;
/// A hold of its own (`holdFor`), apart from `publishedUntil`: the echo of an
/// earlier publish clears that one, and must not end a frame step's hold.
let heldUntil = 0;
/// Operations under way that the reconciler must leave alone however long they
/// take (`holdDuring`): a frame step may wait seconds for mpv.
let holding = 0;
/// How many timelines this player has published — for a deferred publish to
/// tell that something newer has gone since it was scheduled (`stepFrame`).
let publishes = 0;
export function publishCount(): number {
  return publishes;
}
/// How many times another member moved the room — a seek, Play or Pause, a
/// speed, another film — for a deferred publish to tell that its state is no
/// longer the newest (`stepFrame`). A restatement that moves nothing (another
/// member's track change, which re-sends a playing room's projected position)
/// is not counted.
let roomMoves = 0;
export function roomMoveCount(): number {
  return roomMoves;
}

/// How far a playing room's restated position may sit from the previous
/// snapshot's projection and still be the same playback, not a seek: the
/// publisher read its clock offset and the relay stamped the arrival, so the
/// two never agree to the millisecond.
const RESTATE_SLACK_S = 0.25;

/// How long a guest back in a recreated room waits for its host's restore
/// before a film of its own may be said (`awaitingRestore`): the host's
/// restore follows its own welcome, so a room still empty after this has
/// nobody putting it back.
const RESTORE_WAIT_MS = 5000;
let restoreWaitTimer: ReturnType<typeof setTimeout> | undefined;
/// What this player held when it came back to a recreated room as a guest: if
/// the host it waits for leaves before restoring (a socket of this same player,
/// given up on and then admitted late, says goodbye), the room's host is this
/// player, and the restore is its own to do (`members`). Kept apart from
/// `awaitingRestore`, which is only the interface's wait: a late socket can say
/// goodbye after that wait ran out, and the rules are still this player's to
/// put back. Dropped when restored, when somebody else's timeline replaces the
/// room's, on a new welcome, and on leaving.
let heldForRestore: {
  timeline: Timeline;
  /// The relay-clock time the timeline is projected from, and the monotonic
  /// time it was taken at, so a later restore projects to *now*.
  at: number;
  taken: number;
  rules: { hostOnly: boolean; shareAudio: boolean; shareSubs: boolean };
} | null = null;
function endRestoreWait() {
  clearTimeout(restoreWaitTimer);
  wire.awaitingRestore = false;
}

/** Whether `next` is a change of the room's state rather than a restatement of `prev`. */
export function movesRoom(prev: Timeline, next: Timeline): boolean {
  if (next.paused !== prev.paused || next.speed !== prev.speed) return true;
  if (JSON.stringify(next.content) !== JSON.stringify(prev.content)) return true;
  if (prev.paused) return next.position !== prev.position;
  // The projection's slack is for a restatement of something else — the
  // tracks (another member's track choice re-sends the position projected to
  // now). A snapshot that changes nothing but the position is somebody's
  // seek, however small.
  if (JSON.stringify(next.tracks) === JSON.stringify(prev.tracks)) return true;
  return Math.abs(positionAt(prev, next.at) - next.position) > RESTATE_SLACK_S;
}

/// What we last told the relay about ourselves, so a reconnect can restate it
/// without waiting for the next thing to change.
///
/// **False until something says otherwise**, and that default is load-bearing.
/// The relay counts a joining member as not-ready — the newcomer has a file to
/// open, and the others should wait for them — so a client whose first message
/// says "ready" undoes that freeze before it has opened anything. Measured
/// against a live relay: with `true` here the room froze at 4.70 s and thawed in
/// the same second, which is the freeze existing in the logs and nowhere else.
/// Agreeing with the relay's own assumption costs nothing, and the readiness
/// effect in `apply.svelte.ts` flips it the moment there is something to play.
let lastReady = false;
let lastReason = '';
let lastLink = '';
/// The last `progress` counter sent, and when: see `reportReady`.
let lastProgress = 0;
let progressSentAt = 0;
/// What the counter counts (`reportReady`'s `phase`).
let progressPhase = '';
/// What this player says about itself in `hello` (`setClientInfo`).
let clientApp = '';
/// `null` until `setClientInfo`: a list without the open words would read to
/// the others as a player that can open nothing (`cannotOpen`).
let clientCaps: (() => readonly string[]) | null = null;

/// The relay's clock, as well as we can tell. Whole milliseconds — see
/// `relayClock`, which is where the reason lives and where it is tested.
export function serverNow(): number {
  return relayClock(Date.now(), offset);
}

/// Where the room says playback should be, right now.
export function targetPosition(): number {
  return positionAt(wire.timeline, serverNow());
}

/**
 * Our own last change is still in flight, so the authoritative timeline is
 * behind what this viewer already did. Drift correction stands down while this
 * is true — otherwise it would drag playback back to the old position and the
 * echo would send it forward again, which reads as the film twitching.
 */
export function publishSettling(): boolean {
  const now = performance.now();
  return now < publishedUntil || now < heldUntil || holding > 0;
}

/**
 * Keep the reconciler off this player for `ms`, as an own publish does: a frame
 * step is on its way to the room (`stepFrame`), and correcting the player
 * against the timeline it is about to replace would undo it.
 */
export function holdFor(ms: number) {
  heldUntil = Math.max(heldUntil, performance.now() + ms);
}

/** Stand the reconciler down until `work` settles, however long it takes. */
export async function holdDuring<T>(work: Promise<T>): Promise<T> {
  holding += 1;
  try {
    return await work;
  } finally {
    holding -= 1;
  }
}

/**
 * Join a room, or create one when `code` is null.
 *
 * Safe to call while already connected: it leaves first, because "join this
 * other room" is a thing viewers do from a link while sitting in a room.
 */
export function joinRoom(code: string | null) {
  const wanted = code === null ? '' : normalizeCode(code);
  if (code !== null && wanted.length !== CODE_LENGTH) {
    wire.error = 'bad_message';
    return;
  }
  leaveRoom({ quiet: true });
  const url = socketUrl(relayUrl());
  if (!url) {
    wire.error = 'no_relay';
    return;
  }
  wantRoom = wanted;
  wantJoin = true;
  wantUrl = url;
  attempt = 0;
  wire.error = null;
  wire.phase = 'connecting';
  startWatch();
  open(url);
}

export function leaveRoom(opts: { quiet?: boolean } = {}) {
  leaves += 1;
  // Leaving while the connection is down: there is no socket to say goodbye
  // on, and the relay would keep the seat — and a host's controls — for the
  // whole resume window. Come back on a socket of its own just to say it.
  const live = socket !== null && socket.readyState === WebSocket.OPEN && wire.on;
  if (!live && resume && wantUrl && wantRoom === resume.room) releaseSeat(routes(wantUrl), resume.room, resume.token);
  wantJoin = false;
  wantRoom = null;
  resume = null;
  beenIn = '';
  heldForRestore = null;
  relayCaps = [];
  lastMe = '';
  clearTimeout(retryTimer);
  clearTimeout(pingTimer);
  clearTimeout(openTimer);
  stopWatch();
  const sock = socket;
  socket = null;
  if (sock && sock.readyState === WebSocket.OPEN) {
    try {
      sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
    } catch {
      // going away regardless
    }
  }
  sock?.close();
  wire.phase = 'off';
  wire.via = '';
  wire.room = '';
  wire.me = '';
  wire.host = '';
  wire.hostOnly = false;
  wire.shareAudio = true;
  wire.shareSubs = false;
  wire.members = [];
  wire.waiting = [];
  wire.timeline = emptyTimeline();
  wire.uncertainty = Infinity;
  wire.net = null;
  wire.link = null;
  wire.event = null;
  wire.caps = [];
  wire.elsewhere = false;
  wire.identifying = false;
  endRestoreWait();
  samples = [];
  pings = [];
  lastLink = '';
  lastProgress = 0;
  progressSentAt = 0;
  progressPhase = '';
  offset = 0;
  publishedUntil = 0;
  heldUntil = 0;
  if (!opts.quiet) wire.error = null;
  onRoomCb(false);
}

function open(url: string) {
  // The built-in relay's name that worked last, or its other one after a
  // failure (`noteFailed` below): each attempt asks again.
  const ways = routes(url);
  const target = ways[0];
  let sock: WebSocket;
  try {
    sock = new WebSocket(target);
  } catch {
    fail('unreachable');
    return;
  }
  socket = sock;
  openedTo = target;
  /// Whether this socket's `hello` carried a resume token (set in `onopen`).
  let resuming = false;
  clearTimeout(openTimer);
  if (ways.length > 1) {
    // A connection that never opens, or opens and never answers the `hello`,
    // is closed here, and `onclose` moves on to the other name, rather than
    // waiting out the system's own timeout. The relay's answer clears it
    // (`welcome` and `error` in `handle`).
    const ms = openTimeoutMs(attempt);
    openTimer = setTimeout(() => {
      if (socket === sock) {
        console.info(`[sync] no answer in ${ms} ms, trying the other address`);
        // A first join's `hello` may have been admitted with its `welcome`
        // still on the way: say goodbye on the same socket, which the relay
        // reads in that member's own loop, so a late admission frees its seat
        // instead of holding it beside the retry as a second member. A dead
        // socket loses it, and then there was no admission to free.
        if (!resuming || sock.readyState !== WebSocket.OPEN) {
          sayBye(sock);
          sock.close();
          return;
        }
        // A resume is decided by the relay's answer, not by the token sent: a
        // token that has expired is admitted as a new member (or a recreated
        // room's host). The retry starts now; this socket stays to hear its
        // late `welcome`, if one comes — a fresh admission is said goodbye to,
        // a real resume is left to be replaced by the retry's own resume
        // (a `bye` there would take the member, and a host's role, out of the
        // room the retry is coming back to).
        socket = null;
        sock.onclose = null;
        sock.onmessage = (ev) => {
          let msg: ServerMsg;
          try {
            msg = JSON.parse(String(ev.data)) as ServerMsg;
          } catch {
            return;
          }
          if (msg.t === 'welcome' && msg.me !== lastMe) sayBye(sock);
          if (msg.t === 'welcome' || msg.t === 'error') sock.close();
        };
        setTimeout(() => sock.close(), LATE_WELCOME_MS);
        lost(target, url);
      }
    }, ms);
  }

  sock.onopen = () => {
    if (socket !== sock) return;
    const room = wantRoom ?? '';
    // A return to the room this player was in: the token brings the same member
    // back, and a relay that restarted is asked to make the room again under
    // its code. Never on a first join — a code typed wrong must still be "no
    // such room", not a new one.
    const back = room !== '' && room === beenIn;
    sentRecreate = back && relayCaps.includes('recreate');
    resuming = back && resume?.room === room;
    send({
      t: 'hello',
      ver: PROTOCOL_VERSION,
      room,
      name: displayName(),
      // Fields an older relay ignores, which is why they need no announcement.
      ...(clientApp ? { app: clientApp } : {}),
      // `resume` beside what it can open: the relay holds a dropped member's
      // seat only for a player that says it will come back with the token.
      // The open words are known at once (`setClientInfo`); only the version
      // waits, so a join before it still says `resume`.
      ...(clientCaps ? { caps: [...clientCaps(), 'resume'] } : {}),
      ...(back && resume?.room === room ? { resume: resume.token } : {}),
      ...(sentRecreate ? { recreate: true } : {}),
    });
  };

  sock.onmessage = (ev) => {
    if (socket !== sock) return;
    let msg: ServerMsg;
    try {
      msg = JSON.parse(String(ev.data)) as ServerMsg;
    } catch {
      return;
    }
    handle(msg);
  };

  sock.onclose = () => {
    if (socket !== sock) return;
    socket = null;
    lost(target, url);
  };

  sock.onerror = () => {
    // `onclose` always follows, and it is where the retry lives — doing it here
    // too would double every backoff step.
  };
}

function retry(url: string) {
  clearTimeout(retryTimer);
  const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
  attempt += 1;
  // Only after the ladder has been walked once: a player that says
  // "unreachable" on the first blip is wrong more often than it is right.
  if (attempt > RETRY_MS.length) wire.error = 'unreachable';
  retryTimer = setTimeout(() => {
    if (wantJoin) open(url);
  }, wait);
}

/**
 * Whether a refusal before `welcome` is of this attempt rather than of the
 * seat. On the way back into a room, `rate_limited` is: the relay answers it to
 * too many joins at once and to a token presented while another resume of the
 * same member is still being welcomed, and in both cases it holds the seat and
 * the token is good on the next try. Ending the session there would send the
 * viewer back to "join" while the relay keeps their place.
 */
export function refusalIsTransient(code: SyncError, returning: boolean): boolean {
  return returning && code === 'rate_limited';
}

function fail(code: SyncError) {
  wire.error = code;
  wantJoin = false;
  wantRoom = null;
  resume = null;
  beenIn = '';
  heldForRestore = null;
  stopWatch();
  wire.phase = 'off';
}

/**
 * Close the socket and open another now, rather than at the next step of the
 * ladder: the watchdog decided this one is dead (`PING_MISSED_MS`, a wake).
 * The old socket is let go first, so whatever it says on its way out — a late
 * close, a late message — is not this session's (`socket !== sock`).
 */
function reconnectNow(why: string, lost = false) {
  if (!wantJoin || !wantUrl) return;
  console.info(`[sync] reconnecting: ${why}`);
  // A socket gone silent is how a connection cut part-way through looks: the
  // other name is tried. A wake from sleep says nothing about the address.
  if (lost && openedTo) noteFailed(openedTo);
  const sock = socket;
  socket = null;
  clearTimeout(pingTimer);
  clearTimeout(retryTimer);
  clearTimeout(openTimer);
  wire.via = '';
  try {
    sock?.close();
  } catch {
    // going regardless
  }
  wire.phase = 'connecting';
  attempt = 0;
  open(wantUrl);
}

function startWatch() {
  stopWatch();
  lastBeat = Date.now();
  wakeTimer = setInterval(() => {
    const now = Date.now();
    const gap = now - lastBeat;
    lastBeat = now;
    if (gap > WAKE_BEAT_MS + WAKE_GAP_MS) reconnectNow(`woke after ${Math.round(gap / 1000)} s`);
  }, WAKE_BEAT_MS);
}

function stopWatch() {
  clearInterval(wakeTimer);
  wakeTimer = undefined;
}

/// How long a seat release may take before its socket is simply closed.
const RELEASE_MS = 5000;

/**
 * Take back the seat a dropped connection left, after the viewer chose to
 * leave: resume it and say `bye` at once. Nothing on this socket reaches the
 * room's state — the viewer has already left as far as the player is
 * concerned — and any failure only means the relay lets the seat go when its
 * window runs out, as it would have anyway. As version 1.
 *
 * `bye` goes right behind `hello`, not after the `welcome`: the relay reads
 * the `hello` in its handshake and the next message in the member's read loop,
 * so the goodbye does not depend on the welcome reaching this player. Waiting
 * for it did: a resume whose welcome the relay wrote and the network lost
 * ended in a close without a goodbye, which the relay counts as a fresh
 * absence — the seat, and a host's controls, held for a whole new window.
 *
 * `urls` is every name the relay has (`routes`), the one tried first first.
 * The next name is tried only when this one never opened: no `hello` left, so
 * the relay cannot have resumed anything by it. A socket that opened has sent
 * both messages, and a second resume by another name could only renew the
 * hold that the first one's goodbye, if it was lost, had already renewed.
 */
function releaseSeat(urls: readonly string[], room: string, token: string) {
  const [url, ...rest] = urls;
  if (!url) return;
  const next = () => releaseSeat(rest, room, token);
  let sock: WebSocket;
  try {
    sock = new WebSocket(url);
  } catch {
    next();
    return;
  }
  let opened = false;
  const give = setTimeout(() => sock.close(), RELEASE_MS);
  sock.onopen = () => {
    opened = true;
    try {
      sock.send(
        JSON.stringify({
          t: 'hello',
          ver: PROTOCOL_VERSION,
          room,
          name: displayName(),
          ...(clientApp ? { app: clientApp } : {}),
          ...(clientCaps ? { caps: [...clientCaps(), 'resume'] } : {}),
          resume: token,
        } satisfies ClientMsg),
      );
      sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
    } catch {
      // closed below regardless
    }
  };
  // The relay's first answer — the welcome or a refusal — means both messages
  // have been read; the socket has nothing more to do.
  sock.onmessage = () => {
    clearTimeout(give);
    sock.close();
  };
  sock.onclose = () => {
    clearTimeout(give);
    if (!opened) next();
  };
}

/// How long a socket given up on during a resume waits for its late `welcome`.
const LATE_WELCOME_MS = 15_000;

function sayBye(sock: WebSocket) {
  if (sock.readyState !== WebSocket.OPEN) return;
  try {
    sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
  } catch {
    // closing regardless
  }
}

/// The current socket is gone (closed, or given up on): retry, or stop.
function lost(target: string, url: string) {
  clearTimeout(pingTimer);
  clearTimeout(openTimer);
  wire.via = '';
  // A refusal has already set the error and cleared `wantJoin`; anything else
  // is the network, and the network comes back.
  if (!wantJoin) {
    wire.phase = 'off';
    return;
  }
  wire.phase = 'connecting';
  // Lost or never made: the next attempt goes to the relay's other name, if
  // it has one. Both are the same relay, so a drop that was the relay's own
  // costs nothing by it.
  noteFailed(target);
  retry(url);
}

function send(msg: ClientMsg) {
  const sock = socket;
  if (!sock || sock.readyState !== WebSocket.OPEN) return;
  try {
    sock.send(JSON.stringify(msg));
  } catch {
    // the close handler will deal with it
  }
}

function handle(msg: ServerMsg) {
  switch (msg.t) {
    case 'welcome': {
      clearTimeout(openTimer);
      attempt = 0;
      noteWorked(openedTo);
      wire.via = openedTo.replace(/^ws/i, 'http').replace(/\/ws$/, '');
      // What this player held before the socket went: a room the relay forgot
      // and has just made again is told it (`restore` below).
      const returning = beenIn !== '' && beenIn === msg.room;
      const held = wire.timeline;
      const heldRules = { hostOnly: wire.hostOnly, shareAudio: wire.shareAudio, shareSubs: wire.shareSubs };
      const heldAt = serverNow();
      const resumed = returning && msg.me === lastMe;
      // A resume into the same room keeps what is still to be put back: the
      // relay kept the room as it was, still unrestored. Anything else drops it.
      if (!resumed) heldForRestore = null;
      wire.phase = 'joined';
      wire.room = msg.room;
      // A room this player created is the room a reconnect goes back to: the
      // `hello` of a create carries no code, and sending none again would make
      // another room.
      wantRoom = msg.room;
      beenIn = msg.room;
      recreateRetried = false;
      wire.me = msg.me;
      wire.host = msg.host;
      wire.caps = Array.isArray(msg.caps) ? msg.caps : [];
      relayCaps = wire.caps;
      resume = msg.resume ? { room: msg.room, token: msg.resume } : null;
      lastMe = msg.me;
      applyRules(msg);
      wire.members = msg.members;
      wire.waiting = msg.waiting;
      wire.error = null;
      // A usable offset immediately, replaced by the estimator's within a
      // second or two. Without it the first projected position after joining is
      // out by the whole clock difference between the two machines.
      offset = msg.now - Date.now();
      samples = [];
      pings = [];
      wire.uncertainty = Infinity;
      wire.net = null;
      pingsSent = 0;
      schedulePing();
      // A room the relay forgot and made again, which this player puts back as
      // it was (`restore`) — the host only, the first one back. Everybody's
      // welcome may say revision zero if they raced in, and a second
      // restatement would put the room back on whatever *that* member last saw.
      const restoring =
        returning && !resumed && msg.timeline.rev === 0 && !msg.timeline.content && !!held.content && wire.isHost;
      // Authoritative: a handshake describes the room as it is now, and a room
      // that has been created afresh counts revisions from zero again. Not
      // handed on when it is about to be restored: an empty room passing
      // through would close the film here, and the restore's echo open it again.
      if (restoring) wire.timeline = msg.timeline;
      else applyTimeline(msg.timeline, true);
      // Restate what the relay cannot know after a reconnect: whether we are
      // ready, and — for a room it has just made again — where the room was.
      sendReady();
      // A room made afresh at revision 0 has the relay's default rules, and a
      // host-only room would come back open to everybody: whoever is its host
      // now — the first back, guest or not before — restates the rules it
      // held, before the film, so no timeline from anybody else lands between.
      // Not on a resume as the same member: the relay kept the room and its
      // rules, and these may be older than a change of ours it applied just
      // before the drop.
      if (
        returning &&
        !resumed &&
        msg.timeline.rev === 0 &&
        wire.isHost &&
        (heldRules.hostOnly !== msg.hostOnly ||
          heldRules.shareAudio !== msg.shareAudio ||
          heldRules.shareSubs !== msg.shareSubs)
      ) {
        setRoomRules(heldRules);
      }
      if (restoring) restore(held, heldAt);
      // A guest back in a recreated room with others in it: the host restores.
      endRestoreWait();
      if (returning && !resumed && msg.timeline.rev === 0 && !msg.timeline.content && !wire.isHost && wire.members.length > 1) {
        wire.awaitingRestore = true;
        heldForRestore = { timeline: held, at: heldAt, taken: performance.now(), rules: heldRules };
        restoreWaitTimer = setTimeout(() => {
          if (!wire.awaitingRestore) return;
          wire.awaitingRestore = false;
          onRoomCb(false);
        }, RESTORE_WAIT_MS);
      }
      onRoomCb(true);
      break;
    }
    case 'timeline':
      // Somebody else put the room back (or moved on): nothing left to restore.
      // Not the relay's own change (`by` empty — a freeze for a member still
      // loading), which replaces nobody's film.
      if (msg.by !== '' && msg.by !== wire.me) heldForRestore = null;
      applyTimeline({
        content: msg.content,
        tracks: msg.tracks,
        paused: msg.paused,
        position: msg.position,
        speed: msg.speed,
        at: msg.at,
        rev: msg.rev,
        by: msg.by,
      });
      break;
    case 'members':
      noteMembership(msg.members, msg.host);
      wire.members = msg.members;
      wire.host = msg.host;
      applyRules(msg);
      wire.waiting = msg.waiting;
      // Made host before anybody put the recreated room back: nobody else
      // will, so this player does, as its own welcome would have had it been
      // host then — the rules always, the film only while the room is still
      // empty (the wait running out may already have let this player say one).
      if (heldForRestore && wire.isHost) {
        const { timeline: heldTl, at, taken, rules } = heldForRestore;
        heldForRestore = null;
        const empty = wire.timeline.rev === 0 && !wire.timeline.content;
        endRestoreWait();
        if (rules.hostOnly !== wire.hostOnly || rules.shareAudio !== wire.shareAudio || rules.shareSubs !== wire.shareSubs) {
          setRoomRules(rules);
        }
        if (empty && heldTl.content) restore(heldTl, at + (performance.now() - taken));
      }
      // Nobody else left to restore the room: what plays here may be said.
      if (wire.members.length < 2) endRestoreWait();
      onRoomCb(false);
      break;
    case 'pong': {
      const ping = pings.find((p) => p.c === msg.c);
      if (ping) ping.answered = true;
      const sample = sampleOf(msg.c, msg.s, Date.now());
      if (!sample) break;
      samples = pushSample(samples, sample);
      offset = estimateOffset(samples);
      wire.uncertainty = offsetUncertainty(samples);
      wire.net = netFigures(samples.map((x) => x.rtt));
      break;
    }
    case 'error': {
      // The relay answered: the handshake's deadline is over either way.
      clearTimeout(openTimer);
      let code: SyncError = isErrorCode(msg.code) ? msg.code : 'bad_message';
      // Going back to a room that is no longer there, on a relay that could not
      // make it again: it restarted and forgot every room. Said as it is,
      // rather than "no such room" about a code that was fine a minute ago.
      if (!wire.on && code === 'no_room' && sentRecreate && !recreateRetried) {
        recreateRetried = true;
        reconnectNow('the room closed during the handshake');
        break;
      }
      if (!wire.on && code === 'no_room' && beenIn !== '' && beenIn === wantRoom) code = 'room_gone';
      // Always logged, with whatever the relay said. This is the one class of
      // failure a viewer cannot diagnose and a developer cannot reproduce from
      // a description — and it cost a real session: a fractional `at` made every
      // publish undecodable, and all the player could say was that the server
      // had not understood something.
      console.warn(`[sync] relay refused: ${msg.code}`, msg.message);
      // **A refusal while in a room is about one message, never about the
      // session.** It used to end it: any error at all called `fail`, so a
      // single malformed publish threw the viewer back to the join dialog
      // mid-film, with an error under the code field about a code that had
      // been perfectly fine. Before we are in, an error *is* the answer to the
      // attempt; after, whether the session survives is the socket's to decide.
      if (wire.on) {
        wire.error = code;
        break;
      }
      // The socket closes after the refusal and `onclose` takes the next step
      // of the ladder, token and all.
      if (refusalIsTransient(code, beenIn !== '' && beenIn === wantRoom)) break;
      fail(code);
      break;
    }
  }
}

/**
 * Take a timeline from the relay. See `shouldApply` for what is being defended
 * against and why the comparison is the shape it is.
 */
/**
 * Notice who arrived and who left.
 *
 * Diffed here rather than announced by the relay, because the relay would have
 * to say it *to* somebody: the member list is one broadcast to everybody, and a
 * per-recipient "Anna joined" message would be a second delivery path for
 * information already in the first.
 *
 * Only ever one event, the newest. Three people arriving at once is a moment,
 * not three notifications — and the roster underneath already says who is here.
 */
function noteMembership(next: Member[], host: string) {
  const before = wire.members;
  // The first list after joining is not a stream of arrivals: everybody in it
  // was already here.
  if (before.length === 0) return;
  const had = new Set(before.map((m) => m.id));
  const has = new Set(next.map((m) => m.id));
  const at = performance.now();
  // **Every change of host is said, whoever caused it.** A handover by the host
  // and the relay's succession when the host leaves are the same field
  // changing, and the second used to be announced only as somebody leaving —
  // in a host-only room, the moment the controls moved to somebody else.
  const newHost = host && wire.host && host !== wire.host ? next.find((m) => m.id === host) : undefined;

  const arrived = next.find((m) => !had.has(m.id) && m.id !== wire.me);
  if (arrived) {
    wire.event = { kind: 'joined', name: arrived.name, at };
    return;
  }
  // Somebody's connection was lost: still in the room, coming back (`away`).
  const away = next.find((m) => m.away && m.id !== wire.me && !before.find((b) => b.id === m.id)?.away);
  if (away) {
    wire.event = { kind: 'away', name: away.name, at };
    return;
  }
  const gone = before.find((m) => !has.has(m.id));
  if (gone) {
    wire.event = newHost
      ? { kind: 'left', name: gone.name, host: newHost.name, me: newHost.id === wire.me, at }
      : { kind: 'left', name: gone.name, at };
    return;
  }
  if (newHost) {
    wire.event = { kind: 'host', name: newHost.name, me: newHost.id === wire.me, at };
    return;
  }
  // The room stopped waiting for somebody. Said once, when it happens; the
  // panel and the member's row keep saying it for as long as it is true.
  const late = next.find((m) => m.late && m.id !== wire.me && !before.find((b) => b.id === m.id)?.late);
  if (late) wire.event = { kind: 'late', name: late.name, reason: late.reason ?? '', at };
}

function applyTimeline(next: Timeline, authoritative = false) {
  if (!shouldApply(wire.timeline, next, authoritative)) return;
  const fromSelf = next.by === wire.me;
  // Our own change coming back is what ends the settling window: from here the
  // authoritative timeline and this viewer's player agree.
  if (fromSelf) publishedUntil = 0;
  if (next.content) endRestoreWait();
  if (!fromSelf && movesRoom(wire.timeline, next)) roomMoves++;
  wire.timeline = next;
  onTimelineCb(next, fromSelf);
}

// ---- saying things ----------------------------------------------------------

/** What a publisher supplies. `at`, `rev` and `by` are not the caller's. */
export type TimelinePatch = Pick<Timeline, 'content' | 'tracks' | 'paused' | 'position' | 'speed'>;

/**
 * Say that the timeline moved.
 *
 * Called from `playback`'s verbs and from the two points in `seek` where a
 * gesture *ends* — never from a preview. That is the same release-only rule the
 * cast seekbar keeps, for a related reason: a drag is a stream of positions, and
 * every one of them would be a seek on somebody else's machine.
 */
export function publish(patch: TimelinePatch) {
  publishes++;
  if (!wire.on) return;
  if (!wire.mayDrive) {
    wire.error = 'not_allowed';
    return;
  }
  const next: Timeline = {
    ...patch,
    at: serverNow(),
    // Unchanged: the relay assigns the new one. Keeping ours here is what lets
    // the echo (a strictly higher revision) still be applied.
    rev: wire.timeline.rev,
    by: wire.me,
  };
  // Optimistically ours, so the projection is right for this viewer at once and
  // the room's own arithmetic does not fight the gesture that just happened.
  wire.timeline = next;
  publishedUntil = performance.now() + PUBLISH_SETTLE_MS;
  send({ t: 'timeline', timeline: next });
}

/**
 * Convenience for the common case: keep the content and the tracks, change the
 * rest.
 *
 * Carrying them through matters because the timeline is a *snapshot*: a publish
 * that left `tracks` out would be publishing "the room has no audio preference",
 * so every pause would quietly undo somebody's track choice.
 */
export function publishState(paused: boolean, position: number, speed: number) {
  // Their own film's state is not the room's.
  if (wire.elsewhere || wire.identifying || wire.awaitingRestore) return;
  publish({ content: wire.timeline.content, tracks: wire.timeline.tracks, paused, position, speed });
}

/** Announce what this viewer is playing, and start it from `position`. */
export function publishContent(content: ContentRef | null, position: number, paused: boolean) {
  publish({
    content,
    // A new film is a new set of tracks: keeping the previous one would have the
    // matcher hunting for the last episode's dub in this one. The opener's own
    // choice is published as soon as it is made.
    tracks: null,
    paused,
    position,
    speed: wire.timeline.speed || 1,
  });
}

/**
 * Say which track the room is watching or listening to, for one kind.
 *
 * **Merged with what the room already holds, never replacing it.** The timeline
 * is a snapshot, so publishing `{audio}` alone would say "the room has no
 * subtitle preference" — and a viewer who shares audio but not subtitles would
 * silently undo the subtitle choice of everybody who does share them, every time
 * they changed the dub.
 *
 * Position and pause come from where the room already is: choosing a track is
 * not a claim about either, and reading this machine's own `timePos` here would
 * publish it as though it were a seek.
 */
export function publishTrack(kind: TrackKind, wish: SharedTracks['audio']) {
  if (!wire.shared) return;
  const tl = wire.timeline;
  // The room's choice already: nothing to say. Said anyway, it would be a
  // snapshot that changes nothing but the position — read as a seek, and
  // cancel a frame step waiting to be published.
  if (JSON.stringify(tl.tracks?.[kind] ?? null) === JSON.stringify(wish)) return;
  const tracks: SharedTracks = {
    audio: tl.tracks?.audio ?? null,
    sub: tl.tracks?.sub ?? null,
    [kind]: wish,
  };
  publish({
    content: tl.content,
    tracks,
    paused: tl.paused,
    position: positionAt(tl, serverNow()),
    speed: tl.speed || 1,
  });
}

/**
 * Whether this viewer can be played to right now.
 *
 * Reported rather than inferred, because the relay freezes the room on it: a
 * member who is buffering or still opening a file holds everyone, which is the
 * behaviour that makes a room usable over a torrent at all.
 */
export function reportReady(ready: boolean, reason = '', progress = 0, phase = '') {
  const now = performance.now();
  // **A counter of another thing starts from nothing.** A resolve's clock after
  // a stalled torrent's bytes, or a new torrent after an old one, counts up
  // from a smaller number, and measured against the old baseline it would not
  // grow — so the relay would let a member go who is getting somewhere.
  if (phase !== progressPhase) {
    progressPhase = phase;
    lastProgress = 0;
    progressSentAt = 0;
  }
  // The counter is sent only while it is worth something to the relay — not
  // ready, and grown — and at most every `PROGRESS_EVERY_MS`: it restarts a
  // 45-second grace, so a report a second would be traffic and nothing more.
  const grew = !ready && progress > lastProgress && now - progressSentAt >= PROGRESS_EVERY_MS;
  if (lastReady === ready && lastReason === reason && !grew) return;
  lastReady = ready;
  lastReason = reason;
  if (ready) lastProgress = 0;
  else if (progress > lastProgress) {
    lastProgress = progress;
    progressSentAt = now;
  }
  sendReady();
}

/// What this player last told the room about itself, for the issue report.
export function reportedReadiness(): { ready: boolean; reason: string; progress: number } {
  return { ready: lastReady, reason: lastReason, progress: lastProgress };
}

/// See `reportReady`. A quarter of the relay's grace.
const PROGRESS_EVERY_MS = 10_000;

/**
 * What this player says about itself when it joins: which build (`fp2/2.0.0`),
 * and what it can open — asked at each join, since that can change (`caps.ts`).
 * The others' players read the second to warn before publishing a film
 * somebody cannot open; the relay reads neither.
 */
export function setClientInfo(app: string | null, caps: () => readonly string[]) {
  if (app !== null) clientApp = app;
  clientCaps = caps;
}

/**
 * The host keeps the room waiting for a member it has stopped waiting for
 * (`Member.late`): their grace starts again, and the room freezes for them as
 * it did when they arrived. Only to a relay that knows the message.
 */
export function keepWaiting(id: string) {
  if (!wire.isHost || !wire.can('wait')) return;
  send({ t: 'wait', id });
}

/**
 * Hand the host's role to another member. Nothing optimistic: the new host
 * arrives in the `members` broadcast, to everybody at once, and that is also
 * what announces it (`noteMembership`).
 */
export function makeHost(id: string) {
  if (!wire.isHost || !wire.can('host') || id === wire.me) return;
  send({ t: 'host', to: id });
}

/**
 * Tell the room how well this viewer is keeping up — a word from `quality.ts`,
 * or null while there is nothing to say yet.
 *
 * On the `ready` message rather than one of its own, and that is for the relay
 * a member may be talking to: an older one ignores a field it does not know,
 * but answers a message type it does not know with an error — which this build
 * would show in the room panel for as long as the session lasted.
 */
export function reportLink(word: LinkWord | null) {
  wire.link = word;
  const next = word ?? '';
  if (lastLink === next) return;
  lastLink = next;
  sendReady();
}

/// What we are, all three answers at once — the relay takes the message as the
/// whole of it, so sending one without the others would clear them.
function sendReady() {
  if (!wire.on) return;
  send({
    t: 'ready',
    ready: lastReady,
    reason: lastReason,
    link: lastLink,
    ...(lastProgress > 0 ? { progress: lastProgress } : {}),
  });
}

/// The network half of the quality verdict, from the pings the clock loop was
/// sending anyway.
export function netStats(now = Date.now()): NetStats {
  return {
    rtts: samples.map((x) => x.rtt),
    lost: pings.filter((p) => !p.answered && now - p.c > LOST_AFTER_MS).length,
  };
}

/**
 * Change the room's rules — who may drive, and which track choices are shared.
 *
 * One function for all three because they are one kind of thing (what this room
 * does, as opposed to where it is) and because they answer to the same person.
 * The relay refuses anybody but the host; this refuses first so a guest's switch
 * does not flicker on and back.
 *
 * Nothing is applied optimistically: the rules arrive in the `members`
 * broadcast, so every member — including the one who flipped the switch — learns
 * them from the same message, and there is no window in which the host believes
 * something the room does not.
 */
export function setRoomRules(rules: RoomRules) {
  if (!wire.isHost) return;
  send({ t: 'mode', ...rules });
}

function applyRules(rules: { hostOnly: boolean; shareAudio: boolean; shareSubs: boolean }) {
  wire.hostOnly = rules.hostOnly;
  wire.shareAudio = rules.shareAudio;
  wire.shareSubs = rules.shareSubs;
}

// ---- the clock loop ---------------------------------------------------------

function schedulePing(wait = PING_FAST_MS) {
  clearTimeout(pingTimer);
  if (!socket) return;
  pingTimer = setTimeout(() => {
    if (!socket) return;
    const c = Date.now();
    const missed = missedInARow(pings, c);
    if (missed >= MISSED_TO_RECONNECT) {
      reconnectNow(`${missed} pings unanswered`, true);
      return;
    }
    pingsSent += 1;
    pings = [...pings, { c, answered: false }].slice(-PING_LOG);
    send({ t: 'ping', c });
    const next = missed > 0 ? PING_SUSPECT_MS : pingsSent < PING_FAST_COUNT ? PING_FAST_MS : PING_SLOW_MS;
    if (next <= PING_LOOK_MS) {
      schedulePing(next);
      return;
    }
    // A look once this ping has had its chance: unanswered, and the next one
    // goes at the suspect cadence rather than ten seconds later.
    pingTimer = setTimeout(() => {
      if (!socket) return;
      const answered = pings.find((p) => p.c === c)?.answered ?? true;
      schedulePing((answered ? next : PING_SUSPECT_MS) - PING_LOOK_MS);
    }, PING_LOOK_MS);
  }, wait);
}

/**
 * Pings missed in a row, newest first: unanswered and older than
 * `PING_MISSED_MS`. The youngest ones have not had their chance yet and are
 * skipped; the first answered one ends the run.
 */
export function missedInARow(log: readonly { c: number; answered: boolean }[], now: number): number {
  let n = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    const p = log[i];
    if (p.answered) break;
    if (now - p.c > PING_MISSED_MS) n += 1;
  }
  return n;
}

/**
 * A room the relay forgot and this player has just made again (`recreate`):
 * where it was — the film, paused or playing, as this player was showing it,
 * projected to now on the clock it had before the drop. The rules go first, in
 * the welcome, from whoever is host of the new room (the first back).
 */
function restore(held: Timeline, at: number) {
  wire.event = { kind: 'restored', name: '', at: performance.now() };
  publish({
    content: held.content,
    tracks: held.tracks,
    paused: held.paused,
    position: positionAt(held, at),
    speed: held.speed || 1,
  });
}
