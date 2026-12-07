import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentRef } from './protocol';

// The way back into a room after a lost connection, driven against a fake
// socket. Worth a test because every way of getting it wrong is silent until a
// real network misbehaves: a reconnect that forgets its token is a new member
// without the host's role, a `no_room` read as a typed code blames the viewer
// for a relay restart, and a watchdog that never fires leaves a dead socket
// looking like a quiet one.

vi.mock('@tauri-apps/api/app', () => ({ getVersion: () => Promise.resolve('1.0.0') }));

class FakeSocket {
  static all: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  close() {
    this.readyState = 3;
  }
  // test side
  async open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
    await vi.advanceTimersByTimeAsync(0);
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  last(t: string) {
    return [...this.sent].reverse().find((m) => m.t === t);
  }
}

const welcome = (over: Record<string, unknown> = {}) => ({
  t: 'welcome',
  ver: 1,
  room: 'ABC123',
  me: 'm1',
  host: 'm1',
  hostOnly: false,
  shareAudio: true,
  shareSubs: false,
  members: [{ id: 'm1', name: 'a', ready: true }],
  timeline: { content: null, tracks: null, paused: true, position: 0, speed: 1, at: 0, rev: 0, by: '' },
  waiting: [],
  caps: ['resume', 'recreate'],
  resume: 'TOKEN',
  now: Date.now(),
  ...over,
});

let w: typeof import('./wire.svelte');

beforeEach(async () => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  localStorage.setItem('frameplayer.relay', 'ws://127.0.0.1:1');
  vi.resetModules();
  w = await import('./wire.svelte');
});

afterEach(() => {
  w.leaveRoom();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.removeItem('frameplayer.relay');
});

async function joined() {
  w.joinRoom('ABC123');
  const sock = FakeSocket.all.at(-1)!;
  await sock.open();
  sock.receive(welcome());
  return sock;
}

describe('a lost connection', () => {
  it('comes back as the same member, into the same code', async () => {
    const first = await joined();
    expect(first.last('hello')).not.toHaveProperty('resume');

    first.drop();
    expect(w.wire.reconnecting).toBe(true);
    expect(w.wire.present).toBe(true);
    expect(w.wire.on).toBe(false);

    await vi.advanceTimersByTimeAsync(600);
    const second = FakeSocket.all.at(-1)!;
    expect(second).not.toBe(first);
    await second.open();
    expect(second.last('hello')).toMatchObject({ room: 'ABC123', resume: 'TOKEN', recreate: true });

    second.receive(welcome());
    expect(w.wire.reconnecting).toBe(false);
    expect(w.wire.on).toBe(true);
  });

  it('says the room closed, not "check the code", when it is gone', async () => {
    const first = await joined();
    first.drop();
    await vi.advanceTimersByTimeAsync(600);
    const second = FakeSocket.all.at(-1)!;
    await second.open();
    second.receive({ t: 'error', code: 'no_room', message: '' });
    expect(w.wire.error).toBe('room_closed');
    expect(w.wire.present).toBe(false);
  });

  it('a join refused as too many is tried again, with the token', async () => {
    const first = await joined();
    first.drop();
    await vi.advanceTimersByTimeAsync(600);
    const second = FakeSocket.all.at(-1)!;
    await second.open();
    second.receive({ t: 'error', code: 'rate_limited', message: '' });
    second.drop();
    expect(w.wire.present).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    const third = FakeSocket.all.at(-1)!;
    expect(third).not.toBe(second);
    await third.open();
    expect(third.last('hello')).toMatchObject({ room: 'ABC123', resume: 'TOKEN' });
  });

  it('a created room is asked for by its code on the way back', async () => {
    w.joinRoom(null);
    const first = FakeSocket.all.at(-1)!;
    await first.open();
    expect(first.last('hello')).toMatchObject({ room: '' });
    first.receive(welcome({ room: 'NEW777' }));
    first.drop();
    await vi.advanceTimersByTimeAsync(600);
    const second = FakeSocket.all.at(-1)!;
    await second.open();
    expect(second.last('hello')).toMatchObject({ room: 'NEW777', resume: 'TOKEN', recreate: true });
  });

  it('after a relay restart, restates the film it was showing, not the one it last published', async () => {
    const sock = await joined();
    const film = (url: string): ContentRef => ({ kind: 'url', url, title: url, duration: 100 });
    w.publishContent(film('a'), 10, false);
    expect(sock.last('timeline')).toMatchObject({ timeline: { content: { url: 'a' } } });
    // Somebody else moves the room on to film B, paused at 30 s.
    sock.receive({
      t: 'timeline',
      content: film('b'),
      tracks: null,
      paused: true,
      position: 30,
      speed: 1,
      at: Date.now(),
      rev: 5,
      by: 'm2',
    });
    sock.drop();
    await vi.advanceTimersByTimeAsync(600);
    const second = FakeSocket.all.at(-1)!;
    await second.open();
    second.receive(welcome());
    expect(second.last('timeline')).toMatchObject({
      timeline: { content: { url: 'b' }, paused: true, position: 30 },
    });
  });

  it('a room the relay forgot comes back with its rules', async () => {
    w.joinRoom('ABC123');
    const first = FakeSocket.all.at(-1)!;
    await first.open();
    first.receive(welcome({ hostOnly: true }));
    first.drop();
    await vi.advanceTimersByTimeAsync(600);
    const second = FakeSocket.all.at(-1)!;
    await second.open();
    second.receive(welcome());
    expect(second.last('mode')).toMatchObject({ hostOnly: true, shareAudio: true, shareSubs: false });
  });

  it('leaving while reconnecting gives the seat back', async () => {
    const first = await joined();
    first.drop();
    w.leaveRoom();
    const release = FakeSocket.all.at(-1)!;
    expect(release).not.toBe(first);
    await release.open();
    expect(release.last('hello')).toMatchObject({ room: 'ABC123', resume: 'TOKEN' });
    release.receive(welcome());
    expect(release.last('bye')).toBeTruthy();
    expect(w.wire.present).toBe(false);
  });

  it('a typed code that is not there is still the code', async () => {
    w.joinRoom('ZZZZZZ');
    const sock = FakeSocket.all.at(-1)!;
    await sock.open();
    expect(sock.last('hello')).not.toHaveProperty('recreate');
    sock.receive({ t: 'error', code: 'no_room', message: '' });
    expect(w.wire.error).toBe('no_room');
  });
});

describe('the watchdog', () => {
  it('reconnects after three pings go unanswered', async () => {
    const first = await joined();
    // Answer the fast pings while the clock settles, then go silent.
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(500);
      const ping = first.last('ping') as { c: number } | undefined;
      if (ping) first.receive({ t: 'pong', c: ping.c, s: Date.now() });
    }
    const before = FakeSocket.all.length;
    // A slow ping goes out and is never answered; the watchdog speeds up and
    // gives up after three.
    await vi.advanceTimersByTimeAsync(10_000 + 2_600 + 3 * 1_000 + 2_600);
    expect(FakeSocket.all.length).toBeGreaterThan(before);
    expect(w.wire.reconnecting).toBe(true);
  });

  it('leaves an answering connection alone', async () => {
    const first = await joined();
    for (let i = 0; i < 60; i++) {
      await vi.advanceTimersByTimeAsync(500);
      const ping = first.last('ping') as { c: number } | undefined;
      if (ping) first.receive({ t: 'pong', c: ping.c, s: Date.now() });
    }
    expect(FakeSocket.all.length).toBe(1);
    expect(w.wire.on).toBe(true);
  });
});

describe('what the chip announces', () => {
  it('a dropped member is reconnecting, not gone; a let-go member is played without', async () => {
    const sock = await joined();
    const base = { t: 'members', host: 'm1', hostOnly: false, shareAudio: true, shareSubs: false, waiting: [] };
    sock.receive({ ...base, members: [{ id: 'm1', name: 'a', ready: true }, { id: 'm2', name: 'b', ready: true }] });
    sock.receive({ ...base, members: [{ id: 'm1', name: 'a', ready: true }, { id: 'm2', name: 'b', ready: true, away: true }] });
    expect(w.wire.event).toMatchObject({ kind: 'away', name: 'b' });
    sock.receive({ ...base, members: [{ id: 'm1', name: 'a', ready: true }, { id: 'm2', name: 'b', ready: true, late: true }] });
    expect(w.wire.event).toMatchObject({ kind: 'late', name: 'b' });
  });
});

describe('a frame step', () => {
  const timelines = (sock: FakeSocket) => sock.sent.filter((m) => m.t === 'timeline');

  it('is said, paused, once the stepping stops', async () => {
    const sock = await joined();
    w.publishStep(() => 12);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sock.last('timeline')).toMatchObject({ timeline: { paused: true, position: 12 } });
  });

  it('is not said after Play pressed within the delay', async () => {
    const sock = await joined();
    w.publishStep(() => 12);
    w.publishState(false, 12, 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(timelines(sock)).toHaveLength(1);
    expect(sock.last('timeline')).toMatchObject({ timeline: { paused: false } });
  });

  // Through timelines arriving from another member, as the relay delivers them.
  const url = (u: string, title = u): ContentRef => ({ kind: 'url', url: u, title, duration: 100 });
  const file = (title: string): ContentRef => ({ kind: 'file', title, duration: 100, size: 7, hash: '' });
  const byUrl = (a: ContentRef | null, b: ContentRef | null) =>
    a?.kind === 'url' && b?.kind === 'url' ? a.url === b.url : a === b;
  let rev = 0;
  const from = (sock: FakeSocket, content: ContentRef) =>
    sock.receive({ t: 'timeline', content, tracks: null, paused: true, position: 30, speed: 1, at: Date.now(), rev: ++rev, by: 'm2' });
  const stepSaid = (sock: FakeSocket) =>
    timelines(sock).some((m) => (m.timeline as { position: number }).position === 12);

  async function steppedOn(content: ContentRef) {
    const sock = await joined();
    w.initWire({ sameFilm: byUrl });
    from(sock, content);
    w.publishStep(() => 12);
    return sock;
  }

  it('is not said after the room went to another film and back', async () => {
    const sock = await steppedOn(url('a'));
    from(sock, url('b'));
    from(sock, url('a'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(false);
  });

  it('is not said after another member pressed Play within the delay', async () => {
    const sock = await steppedOn(url('a'));
    sock.receive({ t: 'timeline', content: url('a'), tracks: null, paused: false, position: 30, speed: 1, at: Date.now(), rev: ++rev, by: 'm2' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(false);
  });

  it('is still said when the same film is re-stated with a late title', async () => {
    const sock = await steppedOn(url('a'));
    from(sock, url('a', 'A, with its title'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(true);
  });

  it('is still said over the same file without a hash, which is known by its size', async () => {
    const sock = await steppedOn(file('a'));
    from(sock, file('a, renamed'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(true);
  });

  it('over a file with no hash and no size, is not said: it has no identity', async () => {
    const unread: ContentRef = { kind: 'file', title: 'a', duration: 100, size: 0, hash: '' };
    const sock = await steppedOn(unread);
    from(sock, { ...unread });
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(false);
  });

  // A playing room: another member's track change restates the position
  // projected to its own moment, which is not a seek.
  const playing = (sock: FakeSocket, position: number, at: number, tracks: unknown = null) =>
    sock.receive({ t: 'timeline', content: url('a'), tracks, paused: false, position, speed: 1, at, rev: ++rev, by: 'm2' });

  it('in a playing room, is still said after another member changes a track', async () => {
    const sock = await joined();
    w.initWire({ sameFilm: byUrl });
    const t0 = Date.now();
    playing(sock, 30, t0);
    w.publishStep(() => 12);
    playing(sock, 30.2, t0 + 200, { audio: { lang: 'en', title: '', codec: '', ord: 1 }, sub: null });
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(true);
  });

  it('in a playing room, is not said after another member seeks', async () => {
    const sock = await joined();
    w.initWire({ sameFilm: byUrl });
    const t0 = Date.now();
    playing(sock, 30, t0);
    w.publishStep(() => 12);
    playing(sock, 75, t0 + 200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(false);
  });

  it('in a playing room, is not said after another member seeks by a fraction of a second', async () => {
    const sock = await joined();
    w.initWire({ sameFilm: byUrl });
    const t0 = Date.now();
    playing(sock, 30, t0);
    w.publishStep(() => 12);
    // Projected 30.2: a seek to 30.4 is inside the restatement slack, but
    // nothing else changed, so it is a seek.
    playing(sock, 30.4, t0 + 200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(false);
  });

  it('is still said after the already shared track is chosen again', async () => {
    const sock = await steppedOn(url('a'));
    w.publishTrack('audio', null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(true);
    expect(timelines(sock).filter((m) => (m.timeline as { position: number }).position !== 12)).toHaveLength(0);
  });

  it('is not said once somebody else publishes over a hidden film', async () => {
    const sock = await steppedOn({ kind: 'hidden' });
    from(sock, { kind: 'hidden' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSaid(sock)).toBe(false);
  });
});
