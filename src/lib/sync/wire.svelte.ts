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

import { getVersion } from '@tauri-apps/api/app';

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

/**
 * The same relay by another road, for networks that cut a connection to the
 * default's front (Cloudflare) partway through or refuse it outright: a proxy
 * that forwards to the default under its own name, so it is **one** relay —
 * members on either road are in the same rooms, and a resume token works
 * across them.
 *
 * Only ever tried for the default. A relay of somebody's own has no mirror,
 * and a setting is never rewritten into an address the viewer did not choose.
 */
export const MIRROR_RELAY = 'relay-mirror.frameplayer.app';

/// How long a socket may take to open before the other road is tried — on the
/// first round. Every round of the retry ladder (`attempt`) allows one more
/// `DIAL_MS`, up to `DIAL_MAX_MS`, so a default that is reachable but slower
/// than this to open is not cut off on every round while the mirror refuses.
const DIAL_MS = 3000;
const DIAL_MAX_MS = 15_000;
/// How long an opened socket may take to deliver `welcome` (or a refusal).
/// The dial timer stops at the upgrade and the ping watchdog starts only at
/// `welcome`, so without this a road that upgrades and then says nothing would
/// hold the reconnect for good.
const WELCOME_MS = 10_000;
/// How many times a connection to the default may be lost after opening before
/// the session goes by the mirror first. Two, not one: a network that cuts the
/// default does it to every connection, while a Wi-Fi blip happens once, and a
/// viewer who has the default should not be moved off it by a blip.
const LOSSES_BEFORE_MIRROR = 2;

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
 * The watchdog: how this player notices a dead connection without waiting for
 * the relay to.
 *
 * A socket that has died without closing — a laptop lid, a network that
 * changed under it — looks exactly like a quiet one, and the relay only finds
 * out at its own ping, up to twenty seconds later. So a ping left unanswered
 * for `SUSPECT_MS` switches the clock loop to a ping every `PING_SUSPECT_MS`,
 * and **three unanswered in a row** close the socket and reconnect at once —
 * as the same member, with the resume token, so nobody else sees more than a
 * moment of "reconnecting".
 */
const SUSPECT_MS = 2500;
const PING_SUSPECT_MS = 1000;
const DEAD_AFTER = 3;
/// The clock loop's own wake-up arriving this much later than it asked for is
/// a machine that slept (or a page frozen for as long): whatever the socket
/// says about itself, it is reconnected rather than trusted.
const WOKE_AFTER_MS = 15_000;

/// A frame step's position goes to the room this long after the last step,
/// so holding the key down is one publish rather than thirty a second.
const STEP_PUBLISH_MS = 350;

/**
 * What this player tells a room about itself in `hello` — which build it is
 * and what it can open — so the others can see it in the member list and be
 * warned before publishing something it cannot play. The relay stores both
 * unread (`member-app`).
 */
export const APP_PREFIX = 'fp1';
/// `resume`: this player comes back with its `welcome.resume` token, so the
/// relay holds its seat after a lost connection rather than removing it.
export const CLIENT_CAPS = ['torrent', 'url', 'file', 'ready-progress', 'host-transfer', 'resume'] as const;

/// How often a not-ready report whose only news is a larger `progress` goes
/// out. The relay's grace is 45 s, so this is a sixth of it; a change of reason
/// or readiness is never held back.
const PROGRESS_EVERY_MS = 7500;

/**
 * A refusal worth showing, or a socket that will not open. `room_closed` is
 * `no_room` arriving on a *reconnect* — the viewer typed nothing, so "check
 * the code" would be blaming them for a relay that restarted.
 */
export type SyncError = ErrorCode | 'unreachable' | 'no_relay' | 'room_closed';

export type Phase = 'off' | 'connecting' | 'joined';

export interface RoomEvent {
  /// `host`: the role moved to `name` — handed over, or inherited when the
  /// host left (`left` is then whoever that was). `away`: their connection was
  /// lost and they may still come back. `late`: the room stopped waiting for
  /// them and plays on without them.
  kind: 'joined' | 'left' | 'host' | 'away' | 'late';
  name: string;
  /// For `host`: this viewer is the one who got it.
  me?: boolean;
  /// For `host`: the previous host left, rather than handed it over.
  left?: string;
  /// `performance.now()` when it happened — the chip fades it out on age.
  at: number;
}

class Wire {
  phase = $state<Phase>('off');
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
  /// (`welcome.caps`). Empty for an older relay, which sends no such field —
  /// and is why a button that needs `wait` or `host` is not drawn there.
  relayCaps = $state<string[]>([]);
  /**
   * This viewer has a film of their own open, not the room's — set from
   * `apply.svelte.ts`, read here and by `playback`/`seek`.
   *
   * While it is true **that film is theirs**: its controls are not refused in a
   * host-only room (they are not the room's controls), and its position is not
   * published as the room's (`publishState`, `publishTrack`) — a pause pressed
   * on somebody's own film used to move the room's to wherever theirs was.
   */
  elsewhere = $state(false);
  /**
   * The connection to the room was lost and is being re-established.
   *
   * Not `on` — nothing can be published into a socket that is not there — but
   * still in the room as far as the viewer is concerned: the chip and the
   * panel keep the room on screen and say "reconnecting", instead of the panel
   * falling back to "create or join" while the player is about to be back in
   * the same room as the same member.
   */
  reconnecting = $state(false);

  /// In a room at all — what every publisher checks before doing anything.
  get on(): boolean {
    return this.phase === 'joined';
  }

  /// In a room, or on the way back into it — what the room's *surfaces* check.
  get present(): boolean {
    return this.on || this.reconnecting;
  }

  /// Somebody is holding the room up.
  get waitingFor(): Member[] {
    return this.members.filter((m) => this.waiting.includes(m.id));
  }

  /// Members the room stopped waiting for while they were still not ready —
  /// "playing without them". Never ourselves: our own state is told otherwise.
  get late(): Member[] {
    return this.members.filter((m) => m.late && m.id !== this.me);
  }

  /// The relay this room is on understands `cap`.
  relayHas(cap: RelayCap): boolean {
    return this.relayCaps.includes(cap);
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
type RoomHandler = () => void;

type FilmComparator = (a: ContentRef | null, b: ContentRef | null) => boolean;

let onTimelineCb: TimelineHandler = () => {};
let onRoomCb: RoomHandler = () => {};
/// Film identity (`content.ts`'s `sameContent`), handed in for the same reason
/// the callbacks are: that module reaches the player, and this one is a leaf.
let sameFilmCb: FilmComparator = (a, b) => a === b;

export function initWire(handlers: { timeline?: TimelineHandler; room?: RoomHandler; sameFilm?: FilmComparator }) {
  if (handlers.timeline) onTimelineCb = handlers.timeline;
  if (handlers.room) onRoomCb = handlers.room;
  if (handlers.sameFilm) sameFilmCb = handlers.sameFilm;
}

// ---- the connection ---------------------------------------------------------

let socket: WebSocket | null = null;
/// The room we mean to be in. Kept across a drop, which is what makes a
/// reconnect land in the same room rather than opening a new one.
let wantRoom: string | null = null;
let wantJoin = false;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let welcomeTimer: ReturnType<typeof setTimeout> | undefined;
let pingTimer: ReturnType<typeof setTimeout> | undefined;
let pingsSent = 0;
/// When the clock loop expects to wake next, by the wall clock — the sleep
/// detector (`WOKE_AFTER_MS`).
let pingDueAt = 0;
/// The relay setting the current room was joined under.
let roomRelay = '';
/// The socket address that last opened for the current room — the default's
/// or its mirror's — for a seat release that does not wait.
let roomUrl = '';
/// The road to the default relay for this session: the mirror first once the
/// default has been lost `LOSSES_BEFORE_MIRROR` times or refused to open while
/// the mirror did. In memory only — a network that changes is a new session's
/// question, and asking it costs one `DIAL_MS`.
let viaMirror = false;
let defaultLosses = 0;
/**
 * This member's way back after a lost connection (`welcome.resume`), for the
 * room in `wantRoom` only. In memory and nowhere else: it lets a connection
 * *become* this member, so it is not worth keeping past the session — a
 * player that restarts is a new member, which is what everybody else would
 * expect anyway.
 */
let resumeToken = '';
let stepTimer: ReturnType<typeof setTimeout> | undefined;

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
let lastProgress = 0;
let progressSentAt = 0;
let appVersion: string | null = null;
let lastLink = '';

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
  return performance.now() < publishedUntil;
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
  const setting = relayUrl();
  const urls = relayTargets(setting, viaMirror);
  if (!urls.length) {
    wire.error = 'no_relay';
    return;
  }
  wantRoom = wanted;
  wantJoin = true;
  roomRelay = setting;
  roomUrl = urls[0];
  attempt = 0;
  wire.error = null;
  wire.phase = 'connecting';
  open();
}

/**
 * The socket addresses to try for a relay setting, in order: the setting's own,
 * and for the default its mirror too — first when `mirrorFirst`.
 */
export function relayTargets(setting: string, mirrorFirst: boolean): string[] {
  const own = socketUrl(setting);
  if (!own) return [];
  if (own !== socketUrl(DEFAULT_RELAY)) return [own];
  const mirror = socketUrl(MIRROR_RELAY) as string;
  return mirrorFirst ? [mirror, own] : [own, mirror];
}

/// A connection to the default relay that had opened was lost by the network.
function noteLost(url: string) {
  if (url !== socketUrl(DEFAULT_RELAY)) return;
  defaultLosses += 1;
  if (defaultLosses >= LOSSES_BEFORE_MIRROR && !viaMirror) {
    viaMirror = true;
    console.warn('[sync] the default relay keeps dropping; going by its mirror');
  }
}

export function leaveRoom(opts: { quiet?: boolean } = {}) {
  // Leaving while the connection is down: there is no socket to say goodbye
  // on, and the relay would keep the seat — and a host's controls — for the
  // whole resume window. Come back on a socket of its own just to say it.
  if (wire.reconnecting && resumeToken && roomUrl && wantRoom) releaseSeat(roomUrl, wantRoom, resumeToken);
  wantJoin = false;
  wantRoom = null;
  resumeToken = '';
  roomUrl = '';
  roomRelay = '';
  wire.reconnecting = false;
  clearTimeout(retryTimer);
  clearTimeout(pingTimer);
  clearTimeout(stepTimer);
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
  wire.relayCaps = [];
  wire.elsewhere = false;
  samples = [];
  pings = [];
  lastLink = '';
  lastProgress = 0;
  progressSentAt = 0;
  offset = 0;
  publishedUntil = 0;
  if (!opts.quiet) wire.error = null;
  onRoomCb();
}

/**
 * Open a socket to the room's relay, by the `index`-th road of
 * `relayTargets`. A road that has not opened within `DIAL_MS`, or that closes
 * before opening, hands over to the next one at once; only when every road
 * has failed does the backoff (`retry`) take over.
 */
function open(index = 0) {
  const urls = relayTargets(roomRelay, viaMirror);
  const url = urls[index];
  if (url === undefined) {
    fail('unreachable');
    return;
  }
  const next = index + 1 < urls.length ? () => open(index + 1) : null;
  let sock: WebSocket;
  try {
    sock = new WebSocket(url);
  } catch {
    if (next) next();
    else fail('unreachable');
    return;
  }
  socket = sock;
  let opened = false;
  // Every road of a pair gets the deadline, the last one too: a last road that
  // stalls instead of refusing would otherwise hold the retry for as long as
  // the system's own connect timeout. A relay of one's own (one road) keeps
  // the system's timeout, as it always had.
  const dial =
    urls.length > 1
      ? setTimeout(() => {
          if (socket !== sock || opened) return;
          socket = null;
          try {
            sock.close();
          } catch {
            // never opened
          }
          if (!wantJoin) return;
          if (next) {
            next();
            return;
          }
          if (wire.phase === 'joined') wire.reconnecting = true;
          wire.phase = 'connecting';
          retry();
        }, Math.min(DIAL_MS * (attempt + 1), DIAL_MAX_MS))
      : undefined;

  sock.onopen = async () => {
    clearTimeout(dial);
    if (socket !== sock) return;
    opened = true;
    roomUrl = url;
    // The mirror opening where the default had to be passed over settles the
    // road for the session; the default opening after the mirror failed to
    // settles it the other way.
    if (index > 0) viaMirror = url !== socketUrl(DEFAULT_RELAY);
    clearTimeout(welcomeTimer);
    welcomeTimer = setTimeout(() => {
      if (socket !== sock) return;
      // Upgraded and then silent. A mirror that does this must not stay the
      // road the session prefers; closing hands over to `onclose`'s retry.
      if (url !== socketUrl(DEFAULT_RELAY)) viaMirror = false;
      console.warn('[sync] the relay opened but said nothing; reconnecting');
      sock.close();
    }, WELCOME_MS);
    // The version is an IPC away, and asked once per session at most: a socket
    // that opened in the meantime simply waits that long for its `hello`.
    appVersion ??= await getVersion().catch(() => '');
    if (socket !== sock) return;
    send({
      t: 'hello',
      ver: PROTOCOL_VERSION,
      room: wantRoom ?? '',
      name: displayName(),
      app: appVersion ? `${APP_PREFIX}/${appVersion}` : APP_PREFIX,
      caps: [...CLIENT_CAPS],
      // Coming back to a room this player was in: as the same member, and —
      // if the relay restarted and forgot it — into the same code. Both are
      // fields, which an older relay ignores.
      ...(wire.reconnecting && resumeToken ? { resume: resumeToken } : {}),
      ...(wire.reconnecting && wantRoom ? { recreate: true } : {}),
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
    clearTimeout(dial);
    if (socket !== sock) return;
    clearTimeout(welcomeTimer);
    socket = null;
    clearTimeout(pingTimer);
    if (opened && wantJoin) noteLost(url);
    // A refusal has already set the error and cleared `wantJoin`; anything else
    // is the network, and the network comes back.
    if (!wantJoin) {
      wire.phase = 'off';
      return;
    }
    // Said at once rather than after the retry ladder: the room is still
    // there, this player is on its way back into it, and for the first thirty
    // seconds the honest word is "reconnecting", not nothing.
    // Refused before it opened: the next road, now rather than after a backoff.
    if (!opened && next) {
      wire.phase = 'connecting';
      next();
      return;
    }
    if (wire.phase === 'joined') wire.reconnecting = true;
    wire.phase = 'connecting';
    retry();
  };

  sock.onerror = () => {
    // `onclose` always follows, and it is where the retry lives — doing it here
    // too would double every backoff step.
  };
}

/// How long a seat release may take before its socket is simply closed.
const RELEASE_MS = 5000;

/**
 * Take back the seat a dropped connection left, after the viewer chose to
 * leave: resume it and say `bye` at once. Nothing on this socket reaches the
 * room's state here — the viewer has already left as far as the player is
 * concerned — and any failure only means the relay lets the seat go when its
 * window runs out, as it would have anyway.
 */
function releaseSeat(url: string, room: string, token: string) {
  let sock: WebSocket;
  try {
    sock = new WebSocket(url);
  } catch {
    return;
  }
  const give = setTimeout(() => sock.close(), RELEASE_MS);
  sock.onopen = () => {
    sock.send(
      JSON.stringify({
        t: 'hello',
        ver: PROTOCOL_VERSION,
        room,
        name: displayName(),
        app: APP_PREFIX,
        caps: [...CLIENT_CAPS],
        resume: token,
      } satisfies ClientMsg),
    );
  };
  sock.onmessage = (ev) => {
    try {
      if ((JSON.parse(String(ev.data)) as ServerMsg).t === 'welcome') {
        sock.send(JSON.stringify({ t: 'bye' } satisfies ClientMsg));
      }
    } catch {
      // closed below regardless
    }
    clearTimeout(give);
    sock.close();
  };
  sock.onclose = () => clearTimeout(give);
}

function retry() {
  clearTimeout(retryTimer);
  const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
  attempt += 1;
  // Only after the ladder has been walked once: a player that says
  // "unreachable" on the first blip is wrong more often than it is right.
  if (attempt > RETRY_MS.length) wire.error = 'unreachable';
  retryTimer = setTimeout(() => {
    if (wantJoin) open();
  }, wait);
}

function fail(code: SyncError) {
  // On the way back into a room, a refusal ends the room for this viewer: the
  // panel goes back to "create or join", and the reason is said rather than
  // left to a code nobody typed.
  if (wire.reconnecting) {
    // Too many joins from here for the moment: a refusal of the attempt, not of
    // the seat, which the relay still holds. The socket closes after it and the
    // backoff tries again, with the token.
    if (code === 'rate_limited') return;
    // Refused: there is no seat left to release.
    resumeToken = '';
    leaveRoom({ quiet: true });
    wire.error = code === 'no_room' ? 'room_closed' : code;
    onRoomCb();
    return;
  }
  wire.error = code;
  wantJoin = false;
  wantRoom = null;
  wire.phase = 'off';
}

/**
 * Close the socket and open a new one now, without waiting for the backoff.
 *
 * What the watchdog does with a connection it has stopped trusting. Safe when
 * the socket was in fact alive: the relay closes the older connection of a
 * member who comes back (`resume`), and a close frame is not a goodbye there.
 */
function reconnectNow() {
  const sock = socket;
  if (!sock || !wantJoin || !roomUrl) return;
  console.warn('[sync] connection stopped answering; reconnecting');
  // A connection that stops answering is how a network that cuts the default
  // partway through looks from here: the bytes stop, nothing closes.
  if (sock.readyState === WebSocket.OPEN) noteLost(roomUrl);
  socket = null;
  clearTimeout(pingTimer);
  clearTimeout(retryTimer);
  try {
    sock.close();
  } catch {
    // it was dead already
  }
  if (wire.phase === 'joined') wire.reconnecting = true;
  wire.phase = 'connecting';
  open();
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
      // What this player was showing when the connection went, projected to
      // now with the clock it was stamped by — before the offset is reset and
      // the welcome replaces the timeline. Not the last snapshot *we*
      // published: a member who published film A and then followed somebody
      // else to film B would put the room back on A after a relay restart.
      const held =
        wire.reconnecting && wire.timeline.content !== null
          ? { ...wire.timeline, position: positionAt(wire.timeline, serverNow()) }
          : null;
      // The room's rules, for the same case: a relay that forgot the room
      // makes it afresh with the defaults, and a host-only room would come
      // back open to everybody.
      const heldRules = wire.reconnecting
        ? { hostOnly: wire.hostOnly, shareAudio: wire.shareAudio, shareSubs: wire.shareSubs }
        : null;
      clearTimeout(welcomeTimer);
      attempt = 0;
      wire.reconnecting = false;
      // Absent from a relay without `resume`, which simply means a reconnect
      // is a new member there, as it always was.
      resumeToken = typeof msg.resume === 'string' ? msg.resume : '';
      wire.phase = 'joined';
      wire.room = msg.room;
      // The code a reconnect asks for. A created room had none until now, and
      // without it the way back would make a new room under a new code.
      wantRoom = msg.room;
      wire.me = msg.me;
      wire.host = msg.host;
      applyRules(msg);
      wire.members = msg.members;
      wire.waiting = msg.waiting;
      wire.relayCaps = Array.isArray(msg.caps) ? msg.caps : [];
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
      pingDueAt = 0;
      schedulePing();
      // Authoritative: a handshake describes the room as it is now, and a room
      // that has been created afresh counts revisions from zero again.
      applyTimeline(msg.timeline, true);
      // Restate what the relay cannot know after a reconnect: whether we are
      // ready, and what the room was playing. Without the second, a relay
      // restart would leave everybody in an empty room. Only into a room that
      // has nothing yet (revision zero): the first member back restates it,
      // and the rest follow that.
      sendReady();
      if (msg.timeline.rev === 0) {
        if (
          heldRules &&
          wire.isHost &&
          (heldRules.hostOnly !== msg.hostOnly ||
            heldRules.shareAudio !== msg.shareAudio ||
            heldRules.shareSubs !== msg.shareSubs)
        ) {
          setRoomRules(heldRules);
        }
        // The host only — the first one back. Everybody's welcome may say
        // revision zero if they raced in, and a second restatement would put
        // the room back on whatever *that* member last saw.
        if (held && wire.isHost) publish(held);
      }
      onRoomCb();
      break;
    }
    case 'timeline':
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
      onRoomCb();
      break;
    case 'pong': {
      const ping = pings.find((p) => p.c === msg.c);
      if (ping) ping.answered = true;
      // Back to the ordinary pace if the watchdog had sped it up.
      if (ping) schedulePing();
      const sample = sampleOf(msg.c, msg.s, Date.now());
      if (!sample) break;
      samples = pushSample(samples, sample);
      offset = estimateOffset(samples);
      wire.uncertainty = offsetUncertainty(samples);
      wire.net = netFigures(samples.map((x) => x.rtt));
      break;
    }
    case 'error': {
      const code: SyncError = isErrorCode(msg.code) ? msg.code : 'bad_message';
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

  const arrived = next.find((m) => !had.has(m.id) && m.id !== wire.me);
  if (arrived) {
    wire.event = { kind: 'joined', name: arrived.name, at: performance.now() };
    return;
  }
  // **A new host is said whichever way it happened**: handed over, or
  // inherited because the host left. It used to be announced only when nobody
  // came or went, so the automatic handover — the one nobody chose — showed as
  // "Anna left" and the room's controls changed hands in silence.
  if (host !== wire.host && host && wire.host) {
    const who = next.find((m) => m.id === host);
    const previous = before.find((m) => m.id === wire.host);
    const leftRoom = !!previous && !has.has(previous.id);
    if (who) {
      wire.event = {
        kind: 'host',
        name: who.name,
        me: who.id === wire.me,
        left: leftRoom ? previous.name || '' : undefined,
        at: performance.now(),
      };
      return;
    }
  }
  const gone = before.find((m) => !has.has(m.id));
  if (gone) {
    wire.event = { kind: 'left', name: gone.name, at: performance.now() };
    return;
  }
  // Somebody's connection dropped: not "left" — they are still in the room,
  // and with the resume token will be back as themselves.
  const was = new Map(before.map((m) => [m.id, m]));
  const dropped = next.find((m) => m.away && !was.get(m.id)?.away && m.id !== wire.me);
  if (dropped) {
    wire.event = { kind: 'away', name: dropped.name, at: performance.now() };
    return;
  }
  // The room stopped waiting for somebody — the one change in readiness that
  // is news, because from now on the film plays without them.
  const letGo = next.find((m) => m.late && !was.get(m.id)?.late && m.id !== wire.me);
  if (letGo) {
    wire.event = { kind: 'late', name: letGo.name, at: performance.now() };
  }
}

function applyTimeline(next: Timeline, authoritative = false) {
  if (!shouldApply(wire.timeline, next, authoritative)) return;
  const fromSelf = next.by === wire.me;
  // Our own change coming back is what ends the settling window: from here the
  // authoritative timeline and this viewer's player agree.
  if (fromSelf) publishedUntil = 0;
  // Somebody else moved the room to another film, or played or moved it, while
  // a step of ours waited: publishing the step now would pause it again over
  // their change. A restatement that changes neither (tracks, a late echo)
  // leaves the step alone.
  if (
    !fromSelf &&
    stepTimer !== undefined &&
    (!stepFilmStays(stepFilm, next.content) ||
      next.paused !== wire.timeline.paused ||
      movedFrom(wire.timeline, next) ||
      next.speed !== wire.timeline.speed)
  )
    cancelStepPublish();
  wire.timeline = next;
  onTimelineCb(next, fromSelf);
}

/// How far a restated position of a playing room may sit from the previous
/// snapshot's projection and still be the same playback: the publisher read
/// its clock offset and the relay stamped the arrival, so the two never agree
/// to the millisecond.
const RESTATE_SLACK_S = 0.25;

/**
 * Whether `next` puts the playhead somewhere other than where `prev` was
 * heading. A paused room has to be at the very same position. A playing one
 * gets the projection's slack only when the snapshot is a restatement of
 * something else — its tracks or its film's description changed (another
 * member's track choice re-sends the position projected to now). A snapshot
 * that changes nothing but the position is somebody's seek, however small.
 */
function movedFrom(prev: Timeline, next: Timeline): boolean {
  if (prev.paused || next.paused) return next.position !== prev.position;
  const restates =
    JSON.stringify(next.tracks) !== JSON.stringify(prev.tracks) ||
    JSON.stringify(next.content) !== JSON.stringify(prev.content);
  if (!restates) return true;
  return Math.abs(positionAt(prev, next.at) - next.position) > RESTATE_SLACK_S;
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
  // A later state supersedes a step still waiting to be said: Play pressed
  // within the delay would otherwise be followed by the step's pause.
  cancelStepPublish();
  if (wire.elsewhere) return;
  publish({ content: wire.timeline.content, tracks: wire.timeline.tracks, paused, position, speed });
}

/**
 * A frame step happened here: the room is paused on this frame.
 *
 * A step used to be this machine's alone, and the reconciler undid it within a
 * second — a few steps add up past the paused tolerance, and the room still
 * said where the film had been. Now the position goes to the room, paused,
 * once the stepping stops (`STEP_PUBLISH_MS`), and the reconciler stands down
 * from the first step — the same settling window our own publish gets.
 *
 * `position` is read when the publish goes out, not when the step happened:
 * the last of a run of steps is the one the room should land on.
 */
export function publishStep(position: () => number) {
  if (!wire.on || wire.elsewhere || !wire.mayDrive) return;
  publishedUntil = performance.now() + PUBLISH_SETTLE_MS + STEP_PUBLISH_MS;
  clearTimeout(stepTimer);
  // The room changing film within the delay cancels it (`applyTimeline`, by
  // film identity): this pause must not land on the new film at the old one's
  // position — nor on the old film again after A → B → A, over what the room
  // did on it meanwhile. The same film re-stated with a late title does not.
  stepFilm = wire.timeline.content;
  stepTimer = setTimeout(() => {
    if (!wire.on || wire.elsewhere) return;
    publishState(true, position(), wire.timeline.speed || 1);
  }, STEP_PUBLISH_MS);
}

/** Drop a step publication still waiting: the film or the state it described has moved on. */
export function cancelStepPublish() {
  clearTimeout(stepTimer);
  stepTimer = undefined;
}

/// The film a pending step was made on.
let stepFilm: ContentRef | null = null;

/**
 * Whether a timeline arriving while a step waits is still the step's film.
 * Identity where there is one (`sameFilmCb`). A file without a hash has none,
 * so its size stands in — the one thing a re-statement does not change — and
 * without a size either it has no identity at all and counts as a change. A
 * hidden film cannot be told from another hidden film by design, so any other
 * member's timeline over one counts as a change: their state is newer anyway.
 */
function stepFilmStays(a: ContentRef | null, b: ContentRef | null): boolean {
  if (a?.kind === 'hidden' || b?.kind === 'hidden') return false;
  if (a?.kind === 'file' && b?.kind === 'file' && !a.hash && !b.hash) {
    // Nothing read at all (no hash, no size): no identity, so treated as a
    // hidden film is — another member's timeline over it cancels. That can cost
    // a step on the same film; it never lands a pause on another one.
    return a.size > 0 && a.size === b.size;
  }
  return sameFilmCb(a, b);
}

/**
 * In a room where moving on to the next file is somebody else's call.
 *
 * The end screen's countdown used to run on every member's screen, and each
 * moved on to *their* next file on their own — in a host-only room, a guest's
 * queue overriding the host's. Now only a member who may drive the room moves
 * it on; the rest wait at the end and follow the room's next film when it is
 * published. Not for a film of the viewer's own, nor alone in a room.
 */
export function roomHoldsAdvance(): boolean {
  // `present`, not `on`: a guest whose connection dropped at the end is still
  // in the room, and moving on to their own next film then is the same wrong.
  return (
    wire.present && !wire.elsewhere && wire.timeline.content !== null && wire.members.length > 1 && !wire.mayDrive
  );
}

/** Announce what this viewer is playing, and start it from `position`. */
export function publishContent(content: ContentRef | null, position: number, paused: boolean) {
  cancelStepPublish();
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
  if (!wire.on || wire.elsewhere) return;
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
export function reportReady(ready: boolean, reason = '', progress = 0) {
  const changed = lastReady !== ready || lastReason !== reason;
  // Progress is news only while not ready, and only when it grew — and it is
  // sent at most every `PROGRESS_EVERY_MS`: the relay needs a sign of life
  // inside its grace, not a byte count every second.
  const grew = !ready && progress > lastProgress && performance.now() - progressSentAt >= PROGRESS_EVERY_MS;
  if (!changed && !grew) return;
  lastReady = ready;
  lastReason = reason;
  lastProgress = ready ? 0 : progress;
  sendReady();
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
  progressSentAt = performance.now();
  send({
    t: 'ready',
    ready: lastReady,
    reason: lastReason,
    link: lastLink,
    // Ignored by an older relay, so sent whatever it announced.
    ...(lastReady ? {} : { progress: lastProgress }),
  });
}

/**
 * Keep waiting for a member the room has gone on without (`late`).
 *
 * The host's, as the relay insists, and only on a relay that announced `wait`:
 * an older one answers an unknown message type with an error this player would
 * show for the rest of the session.
 */
export function keepWaitingFor(id: string) {
  if (!wire.isHost || !wire.relayHas('wait')) return;
  send({ t: 'wait', id });
}

/**
 * Hand the host's role to another member.
 *
 * Nothing changes here until the relay's `members` says so, for the reason
 * `setRoomRules` waits: every member, the old host included, learns the new
 * host from the same message.
 */
export function transferHost(to: string) {
  if (!wire.isHost || !wire.relayHas('host') || to === wire.me) return;
  send({ t: 'host', to });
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

function schedulePing() {
  clearTimeout(pingTimer);
  if (!socket) return;
  const now = Date.now();
  const last = pings.at(-1);
  let due = (last ? last.c : now) + pingInterval(now);
  // A ping still out is looked at again the moment it should have come back,
  // rather than at the next slow ping ten seconds on: that is what makes the
  // watchdog seconds rather than half a minute.
  if (last && !last.answered) due = Math.min(due, last.c + SUSPECT_MS + 50);
  due = Math.max(due, now + 50);
  pingDueAt = due;
  pingTimer = setTimeout(pingTick, due - now);
}

function pingInterval(now: number): number {
  if (unanswered(now) > 0) return PING_SUSPECT_MS;
  return pingsSent < PING_FAST_COUNT ? PING_FAST_MS : PING_SLOW_MS;
}

function pingTick() {
  if (!socket) return;
  const at = Date.now();
  // Woke up far later than asked: the machine slept, and a socket that slept
  // through it is not to be trusted however it looks. Not while the page is
  // hidden, where a browser may legitimately run timers late.
  const overslept = at - pingDueAt > WOKE_AFTER_MS && !document.hidden;
  if (overslept || unanswered(at) >= DEAD_AFTER) {
    reconnectNow();
    return;
  }
  const last = pings.at(-1);
  if (!last || at - last.c >= pingInterval(at) - 20) {
    pingsSent += 1;
    pings = [...pings, { c: at, answered: false }].slice(-PING_LOG);
    send({ t: 'ping', c: at });
  }
  schedulePing();
}

/// Pings at the end of the log that went unanswered, counting only the ones
/// old enough to have been answered by now (`SUSPECT_MS`).
function unanswered(now: number): number {
  let n = 0;
  for (let i = pings.length - 1; i >= 0; i--) {
    const p = pings[i];
    if (p.answered) break;
    if (now - p.c >= SUSPECT_MS) n += 1;
  }
  return n;
}

/**
 * Check the connection now: the window came back into view, and whatever
 * happened while it was away (the lid, the network) has not been looked at.
 * One ping, and the watchdog takes it from there.
 */
export function checkConnection() {
  if (!socket || !wire.on) return;
  const c = Date.now();
  pings = [...pings, { c, answered: false }].slice(-PING_LOG);
  send({ t: 'ping', c });
  schedulePing();
}
