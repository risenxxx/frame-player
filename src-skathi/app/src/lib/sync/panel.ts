/**
 * What the room's panel says, decided apart from how it is drawn.
 *
 * Everything here is made of what the wire already carries and of what this
 * player knows about itself. Nothing is said about another member's file beyond
 * the two verdicts they send themselves (`failed`, `unopenable`): how well a
 * member's copy matches is their own knowledge, and there is no field for it.
 */

import { capFor } from './caps';
import { CODE_ALPHABET, CODE_LENGTH, normalizeCode, type ContentRef, type Member } from './protocol';
import { levelOf, type LinkWord, type QualityLevel } from './quality';

// ---- which face -------------------------------------------------------------

export type Face = 'entry' | 'room' | 'lost';

/**
 * A dropped connection is still the room: the code and the members stay where
 * they were, with a line saying it is being got back to. It used to fall back to
 * the entry form, which read as having been thrown out.
 */
export function faceOf(phase: 'off' | 'connecting' | 'joined', room: string): Face {
  if (phase === 'joined') return 'room';
  return phase === 'connecting' && room !== '' ? 'lost' : 'entry';
}

// ---- the code ---------------------------------------------------------------

/**
 * What a text put into the code's cells comes to: up to six characters of the
 * alphabet, the look-alikes folded, everything else dropped. A pasted
 * invitation, `https://relay/j/ABC123?v=2` or `frameplayer2://join/ABC123`, gives its
 * code, because the link is what people have at hand.
 */
export function codeFrom(raw: string): string {
  const link = /(?:\/j|\bjoin)\/+([^/?#\s]+)/i.exec(raw);
  if (link) {
    const code = normalizeCode(link[1]);
    if (code) return code;
  }
  let out = '';
  for (const ch of raw.toUpperCase()) {
    const folded = ch === 'I' || ch === 'L' ? '1' : ch === 'O' ? '0' : ch;
    if (CODE_ALPHABET.includes(folded)) out += folded;
    if (out.length === CODE_LENGTH) break;
  }
  return out;
}

/**
 * The link a friend can be sent: the relay's page, which opens the player. `v=2` says which
 * player made it, so the page can offer that one first; a relay that does not know the parameter
 * serves the page it always has.
 */
export function inviteLink(relay: string, room: string): string {
  const base = relay.trim().replace(/\/+$/, '');
  if (!base || !room) return '';
  const withScheme = /^[a-z]+:\/\//i.test(base) ? base : `https://${base}`;
  return `${withScheme.replace(/^ws/i, 'http')}/j/${room}?v=2`;
}

// ---- the members ------------------------------------------------------------

/** How many `--who-N` there are in app.css. */
export const WHO_COLORS = 6;

/** The same colour for the same member on every look at the panel. */
export function whoColor(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return (h % WHO_COLORS) + 1;
}

/** The letter in a member's circle. */
export function initialOf(name: string): string {
  for (const ch of name.trim()) if (/[\p{L}\p{N}]/u.test(ch)) return ch.toUpperCase();
  return '';
}

/**
 * The word at a member's row's end. Each not-ready reason has its own, because
 * each asks something different of whoever is waiting: a release nobody seeds,
 * a network that lets no peer in and a download slower than the film are three
 * conversations, and "loading" was all of them.
 */
export type MemberTag =
  | 'loading'
  | 'opening'
  | 'resolving'
  | 'no-peers'
  | 'no-connect'
  | 'slow'
  | 'failed'
  | 'unopenable'
  | 'elsewhere'
  /// Their connection was lost and the relay keeps their place (`Member.away`).
  | 'away'
  | null;

/** The reasons sent while not ready that have a word of their own. */
const WAIT_TAGS: ReadonlySet<string> = new Set(['opening', 'resolving', 'no-peers', 'no-connect', 'slow']);

export interface MemberState {
  /// The word at the row's end; null is the tick.
  tag: MemberTag;
  /// The room is standing still for this member, as opposed to one it has
  /// stopped waiting for.
  holding: boolean;
  /// Not ready, and the room went on without them (`Member.late`): the row
  /// says so, and the host may ask the room to wait again.
  late: boolean;
  /// The dot on the circle: the worse of readiness and the connection.
  dot: QualityLevel;
}

/**
 * A relay older than this build sends no reason at all, and a member running a
 * newer one may send a word this build has never heard of: an unready member is
 * then `loading`, and a ready one has the tick.
 */
export function memberState(member: Member, link: LinkWord | null): MemberState {
  const reason = member.reason ?? '';
  const late = member.late === true;
  const holding = !member.ready;
  // Coming back: not left, and not waited for. Whatever they last said about
  // themselves is from before the connection went.
  if (member.away === true) return { tag: 'away', holding: false, late: false, dot: 'fair' };
  if (reason === 'failed' || reason === 'unopenable') return { tag: reason, holding, late: false, dot: 'poor' };
  const level: QualityLevel = link ? levelOf(link) : 'good';
  // Watching something else is not a fault: the dot is still their connection.
  if (reason === 'elsewhere') return { tag: 'elsewhere', holding: false, late: false, dot: level };
  if (member.ready && !late) return { tag: null, holding, late, dot: level };
  return {
    tag: WAIT_TAGS.has(reason) ? (reason as MemberTag) : 'loading',
    holding,
    late,
    dot: level === 'poor' || late ? 'poor' : 'fair',
  };
}

/**
 * The members the room has stopped waiting for, for the line that says it is
 * playing without them.
 */
export function lateMembers(members: readonly Member[], me: string): Member[] {
  return members.filter((m) => m.late === true && m.id !== me);
}

/**
 * Who in the room could not open this, as far as their players said
 * (`Member.caps`). A member whose player said nothing — an older build — is not
 * counted: not knowing is not a reason to warn.
 */
export function cannotOpen(ref: ContentRef | null, members: readonly Member[], me: string): Member[] {
  const need = capFor(ref);
  if (!need) return [];
  return members.filter((m) => m.id !== me && Array.isArray(m.caps) && !m.caps.includes(need));
}

/**
 * What the host may do about a member, from the "⋯" beside their row: hand them
 * the host's role, or keep the room waiting for one it went on without. Only
 * the host has any, never about themselves, and each only where the relay
 * understands the message. The order is the menu's.
 */
export type MemberAction = 'host' | 'wait';

export function memberActions(
  member: Member,
  me: { id: string; host: boolean },
  can: (cap: 'host' | 'wait') => boolean,
): MemberAction[] {
  if (!me.host || member.id === me.id) return [];
  const out: MemberAction[] = [];
  if (can('host') && member.away !== true) out.push('host');
  if (can('wait') && member.late === true) out.push('wait');
  return out;
}

/**
 * A member's player as a person reads it: `fp2/2.0.0-beta.84` is version
 * 2.0.0-beta.84 of this player. Anything else is shown as it came, which is
 * what a third-party client named itself.
 */
export function appVersion(app: string | undefined): { version: string } | { other: string } | null {
  const raw = (app ?? '').trim();
  if (!raw) return null;
  const ours = /^fp\d+\/(.+)$/.exec(raw);
  return ours ? { version: ours[1] } : { other: raw };
}

/** Whom the room waits for besides this viewer: the first names, and how many more. */
export function awaited(
  waiting: readonly Member[],
  me: string,
  show = 3,
): { me: boolean; names: string[]; more: number } {
  const others = waiting.filter((m) => m.id !== me);
  return {
    me: others.length !== waiting.length,
    names: others.slice(0, show).map((m) => m.name),
    more: Math.max(0, others.length - show),
  };
}

// ---- this viewer's own file --------------------------------------------------

/** A content as one string: what "watch anyway" was said about. */
export function contentKey(ref: ContentRef | null): string {
  if (!ref) return '';
  switch (ref.kind) {
    case 'torrent':
      return `torrent:${ref.infoHash.toLowerCase()}/${ref.index}`;
    case 'url':
      return `url:${ref.url}`;
    case 'file':
      return `file:${ref.hash || ref.title}/${Math.round(ref.duration)}`;
    case 'hidden':
      return 'hidden';
  }
}

/** The two lengths, when they are known and are what differs. */
export function lengths(
  ref: ContentRef | null,
  mine: number,
): { room: number; mine: number } | null {
  if (!ref || ref.kind === 'hidden') return null;
  if (!ref.duration || !mine || Math.abs(ref.duration - mine) < 1) return null;
  return { room: ref.duration, mine };
}
