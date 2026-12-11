import { describe, expect, it } from 'vitest';

import {
  WHO_COLORS,
  awaited,
  codeFrom,
  contentKey,
  faceOf,
  initialOf,
  inviteLink,
  appVersion,
  cannotOpen,
  lateMembers,
  lengths,
  memberActions,
  memberState,
  whoColor,
} from './panel';
import type { Member } from './protocol';

const member = (over: Partial<Member> = {}): Member => ({ id: 'a', name: 'Anna', ready: true, ...over });

describe('the face of the panel', () => {
  it('is the entry until a room answers', () => {
    expect(faceOf('off', '')).toBe('entry');
    expect(faceOf('connecting', '')).toBe('entry');
    expect(faceOf('joined', 'ABC123')).toBe('room');
  });

  it('stays the room while a dropped connection is got back', () => {
    expect(faceOf('connecting', 'ABC123')).toBe('lost');
  });

  it('is the entry again once the room refused to be got back to', () => {
    expect(faceOf('off', 'ABC123')).toBe('entry');
  });
});

describe('the code in its cells', () => {
  it('drops what is not of the alphabet and folds the look-alikes', () => {
    expect(codeFrom('kvt-4o2')).toBe('KVT402');
    expect(codeFrom(' i l u ! ')).toBe('11');
    expect(codeFrom('')).toBe('');
  });

  it('keeps six characters and no more', () => {
    expect(codeFrom('ABC-12345')).toBe('ABC123');
  });

  it('is found in a pasted invitation', () => {
    expect(codeFrom('https://relay.example/j/abc123')).toBe('ABC123');
    expect(codeFrom('frameplayer://join/ABC-123?x=1')).toBe('ABC123');
    expect(codeFrom('come: https://relay.example/j/KVT482 at nine')).toBe('KVT482');
  });
});

describe('the link', () => {
  it('is the page of the relay in use', () => {
    expect(inviteLink('relay.example', 'ABC123')).toBe('https://relay.example/j/ABC123?v=2');
    expect(inviteLink('http://127.0.0.1:8080/', 'ABC123')).toBe('http://127.0.0.1:8080/j/ABC123?v=2');
    expect(inviteLink('wss://relay.example', 'ABC123')).toBe('https://relay.example/j/ABC123?v=2');
    // The link pasted back into the code's cells is still its code.
    expect(codeFrom(inviteLink('relay.example', 'ABC123'))).toBe('ABC123');
  });

  it('is nothing without a room or an address', () => {
    expect(inviteLink('relay.example', '')).toBe('');
    expect(inviteLink(' ', 'ABC123')).toBe('');
  });
});

describe('a member', () => {
  it('has a colour of their own that does not change', () => {
    expect(whoColor('abc')).toBe(whoColor('abc'));
    for (const id of ['', 'a', 'b', 'f3c1', '参加者']) {
      expect(whoColor(id)).toBeGreaterThanOrEqual(1);
      expect(whoColor(id)).toBeLessThanOrEqual(WHO_COLORS);
    }
  });

  it('is marked by the first letter or digit of the name', () => {
    expect(initialOf('  анна')).toBe('А');
    expect(initialOf('小明')).toBe('小');
    expect(initialOf('«7»')).toBe('7');
    expect(initialOf('')).toBe('');
    expect(initialOf('***')).toBe('');
  });

  it('has the tick when ready, and the dot of the connection', () => {
    expect(memberState(member(), null)).toEqual({ tag: null, holding: false, late: false, dot: 'good' });
    expect(memberState(member(), 'fair-net').dot).toBe('fair');
    expect(memberState(member(), 'poor-play').dot).toBe('poor');
  });

  it('says what it is doing while the room waits', () => {
    expect(memberState(member({ ready: false, reason: 'opening' }), null).tag).toBe('opening');
    expect(memberState(member({ ready: false, reason: 'buffering' }), 'good')).toEqual({
      tag: 'loading',
      holding: true,
      late: false,
      dot: 'fair',
    });
  });

  it('is loading for a relay that sends no reason and for an unknown one', () => {
    expect(memberState(member({ ready: false }), null).tag).toBe('loading');
    expect(memberState(member({ ready: false, reason: 'dreaming' as never }), null).tag).toBe('loading');
    expect(memberState(member({ reason: 'dreaming' as never }), null).tag).toBe(null);
  });

  it('keeps the verdict the room has stopped waiting for', () => {
    expect(memberState(member({ reason: 'unopenable' }), 'good')).toEqual({
      tag: 'unopenable',
      holding: false,
      late: false,
      dot: 'poor',
    });
    expect(memberState(member({ reason: 'failed' }), null).tag).toBe('failed');
  });
});

describe('a member the room waits for, or stopped waiting for', () => {
  it('has a word for each swarm reason', () => {
    for (const reason of ['resolving', 'no-peers', 'no-connect', 'slow'] as const) {
      expect(memberState(member({ ready: false, reason }), null).tag).toBe(reason);
    }
  });

  it('is late when the relay went on without them, and still says why', () => {
    // Ready by the relay's answer, not by theirs.
    expect(memberState(member({ ready: true, late: true, reason: 'no-peers' }), null)).toEqual({
      tag: 'no-peers',
      holding: false,
      late: true,
      dot: 'poor',
    });
    expect(lateMembers([member({ id: 'a', late: true }), member({ id: 'b' }), member({ id: 'me', late: true })], 'me').map((m) => m.id)).toEqual(['a']);
  });

  it('is watching something else without being a fault', () => {
    expect(memberState(member({ reason: 'elsewhere' }), 'good')).toEqual({ tag: 'elsewhere', holding: false, late: false, dot: 'good' });
  });

  it('is reconnecting, not gone and not late, while the relay keeps their place', () => {
    // What they said before the connection went is not what they are doing.
    expect(memberState(member({ away: true, ready: true, late: false, reason: 'no-peers' }), 'good')).toEqual({
      tag: 'away',
      holding: false,
      late: false,
      dot: 'fair',
    });
  });
});

describe('what the host may do about a member', () => {
  const all = () => true;
  const host = { id: 'me', host: true };
  it('is nothing for a guest, and nothing about oneself', () => {
    expect(memberActions(member({ id: 'a', late: true }), { id: 'me', host: false }, all)).toEqual([]);
    expect(memberActions(member({ id: 'me', late: true }), host, all)).toEqual([]);
  });

  it('hands the role over, and keeps waiting only for somebody the room went on without', () => {
    expect(memberActions(member({ id: 'a' }), host, all)).toEqual(['host']);
    expect(memberActions(member({ id: 'a', late: true }), host, all)).toEqual(['host', 'wait']);
  });

  it('asks only a relay that understands the message', () => {
    expect(memberActions(member({ id: 'a', late: true }), host, (c) => c === 'wait')).toEqual(['wait']);
    expect(memberActions(member({ id: 'a', late: true }), host, () => false)).toEqual([]);
  });

  it('does not hand the role to somebody whose connection is lost', () => {
    expect(memberActions(member({ id: 'a', away: true }), host, all)).toEqual([]);
  });
});

describe('who could not open it', () => {
  const torrentRef = { kind: 'torrent' as const, magnet: 'magnet:?', infoHash: 'ab', index: 0, file: '', title: 'T', duration: 1 };
  it('counts only the players that said what they open', () => {
    const ms = [member({ id: 'a', caps: ['url'] }), member({ id: 'b', caps: ['torrent'] }), member({ id: 'c' }), member({ id: 'me', caps: [] })];
    expect(cannotOpen(torrentRef, ms, 'me').map((m) => m.id)).toEqual(['a']);
    expect(cannotOpen({ kind: 'hidden' }, ms, 'me')).toEqual([]);
    // A page needs yt-dlp; a file on a server does not.
    const url = (u: string) => ({ kind: 'url' as const, url: u, title: 'T', duration: 1 });
    expect(cannotOpen(url('https://video.test/watch?v=1'), ms, 'me').map((m) => m.id)).toEqual(['b']);
    expect(cannotOpen(url('https://cdn.test/film.mp4?sig=1'), ms, 'me')).toEqual([]);
    expect(cannotOpen(null, ms, 'me')).toEqual([]);
  });

  it('reads a version out of our own players only', () => {
    expect(appVersion('fp2/2.0.0-beta.84')).toEqual({ version: '2.0.0-beta.84' });
    expect(appVersion('fp1/1.53.0')).toEqual({ version: '1.53.0' });
    expect(appVersion('other/3')).toEqual({ other: 'other/3' });
    expect(appVersion('')).toBeNull();
  });
});

describe('whom the room waits for', () => {
  const m = (id: string) => member({ id, name: id.toUpperCase(), ready: false });

  it('is told apart from this viewer', () => {
    expect(awaited([m('a'), m('b')], 'a')).toEqual({ me: true, names: ['B'], more: 0 });
    expect(awaited([], 'a')).toEqual({ me: false, names: [], more: 0 });
  });

  it('is three names and a number', () => {
    expect(awaited(['a', 'b', 'c', 'd', 'e'].map(m), 'z')).toEqual({
      me: false,
      names: ['A', 'B', 'C'],
      more: 2,
    });
  });
});

describe('this viewer against what the room watches', () => {
  const file = { kind: 'file', title: 'Lake', duration: 6667, size: 1, hash: '' } as const;

  it('gives both lengths only when they differ', () => {
    expect(lengths(file, 6380)).toEqual({ room: 6667, mine: 6380 });
    expect(lengths(file, 6667.4)).toBe(null);
    expect(lengths(file, 0)).toBe(null);
    expect(lengths({ kind: 'hidden' }, 100)).toBe(null);
    expect(lengths(null, 100)).toBe(null);
  });

  it('knows the same content in another message', () => {
    expect(contentKey({ ...file })).toBe(contentKey(file));
    expect(contentKey({ ...file, title: 'Sea' })).not.toBe(contentKey(file));
    expect(contentKey(null)).toBe('');
  });
});
