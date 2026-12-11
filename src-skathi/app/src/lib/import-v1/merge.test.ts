import { describe, expect, it } from 'vitest';
import { FORGOTTEN_KEY, forgottenAt, markOf, noteCleared, noteForgotten, parseForgotten } from './forgotten';
import { GROUPS, PREFIX, allowed, merge, screened, takenBy, unknownKeys, type Group, type Stored } from './merge';
import { planOf } from './plan';

const all = new Set<Group>(GROUPS);
const k = (name: string) => PREFIX + name;
const json = (value: unknown) => JSON.stringify(value);

/** Merge `theirs` into `ours` and answer the stores as they would stand. */
function into(ours: Stored, theirs: Stored, groups: ReadonlySet<Group> = all) {
  const result = merge(theirs, (key) => ours[key] ?? null, groups);
  return { result, after: { ...ours, ...result.writes } };
}
const read = (stores: Stored, name: string) => JSON.parse(stores[k(name)]) as Record<string, unknown>;

describe('the keys that come over', () => {
  it('are an allowlist: an unknown key is named, and its value goes nowhere', () => {
    const theirs = { [k('volume')]: '70', [k('somethingNew')]: '/Films/secret.mkv', [k('resume')]: '{"path":"/a.mkv"}', other: '1' };
    expect(unknownKeys(theirs)).toEqual([k('resume'), k('somethingNew')]);
    expect(allowed(theirs, all)).toEqual({ [k('volume')]: '70' });
  });

  it('are cut to the groups asked for, and the privacy settings travel with any of them', () => {
    const theirs = { [k('volume')]: '70', [k('keys')]: '{}', [k('history')]: json({ enabled: true, excluded: ['/Private'] }) };
    expect(Object.keys(allowed(theirs, new Set<Group>(['keys']))).sort()).toEqual([k('history'), k('keys')]);
  });
});

describe('a setting', () => {
  it('is taken where this player still has its default, stored or not', () => {
    const { after, result } = into({ [k('normalise')]: 'off' }, { [k('volume')]: '70', [k('normalise')]: 'on', [k('loop')]: 'all' });
    expect(after[k('volume')]).toBe('70');
    expect(after[k('normalise')]).toBe('on');
    expect(after[k('loop')]).toBe('all');
    expect(takenBy(result, 'settings')).toBe(3);
  });

  it('stays the viewer’s where they chose here', () => {
    const { result } = into({ [k('volume')]: '40', [k('sdrcolor')]: 'system' }, { [k('volume')]: '70', [k('sdrcolor')]: 'mpv' });
    expect(result.writes).toEqual({});
  });

  it('is not taken when it is version 1’s default or not a value this player knows', () => {
    const { result } = into({}, { [k('volume')]: '100', [k('loop')]: 'sideways', [k('locale')]: 'de', [k('castCacheCap')]: '7' });
    expect(result.writes).toEqual({});
  });

  it('of several fields is taken field by field', () => {
    const ours = { [k('seek')]: json({ short: 3, long: 10, wheel: 'volume' }) };
    const theirs = { [k('seek')]: json({ short: 5, long: 30, wheel: 'seek', wheelStep: 5, extra: '/path' }) };
    const { after, result } = into(ours, theirs);
    // `short` was chosen here; `long` and `wheel` stood at the default; `wheelStep` is their default; `extra` is nobody's.
    expect(read(after, 'seek')).toEqual({ short: 3, long: 30, wheel: 'seek' });
    expect(result.taken.seek).toBe(2);
  });

  it('of the window is its habits: not the geometry, and the one click setting as the two', () => {
    const theirs = {
      [k('window')]: json({ v: 3, remember: true, hideDelay: 3000, videoClick: 'pause', alwaysOnTop: true, geometry: { x: 1, y: 2, w: 3, h: 4 } }),
    };
    const { after } = into({}, theirs);
    // A record made by the import carries this player's version, or its loader would pass `fitToVideo` over.
    expect(read(after, 'window')).toEqual({ v: 3, hideDelay: 3000, clickTwo: 'none' });
  });

  it('of the window’s fit is read from an older record here as this player reads it', () => {
    const { after } = into({ [k('window')]: json({ v: 2, remember: false, fitToVideo: true }) }, { [k('window')]: json({ v: 3, fitToVideo: false }) });
    expect(read(after, 'window')).toEqual({ v: 3, remember: false, fitToVideo: false });
  });

  it('of the window’s fit does not half replace the one chosen here', () => {
    // The video's size here, free in version 1: both flags stay.
    const size = into({ [k('window')]: json({ v: 3, fitToVideo: true, videoSize: true }) }, { [k('window')]: json({ v: 3, fitToVideo: false }) });
    expect(size.result.writes[k('window')]).toBeUndefined();
    // Free here, the video's size in version 1.
    const free = into({ [k('window')]: json({ v: 3, fitToVideo: false }) }, { [k('window')]: json({ v: 3, videoSize: true }) });
    expect(free.result.writes[k('window')]).toBeUndefined();
  });

  it('of the window’s fit is a choice only in a record of the version whose default it was', () => {
    const old = into({}, { [k('window')]: json({ v: 2, fitToVideo: false }) });
    expect(old.result.writes).toEqual({});
    const chosen = into({}, { [k('window')]: json({ v: 3, fitToVideo: false }) });
    expect(read(chosen.after, 'window')).toEqual({ v: 3, fitToVideo: false });
    // A record that is here keeps its own version.
    const here = into({ [k('window')]: json({ v: 3, hideDelay: 1200 }) }, { [k('window')]: json({ v: 3, hideDelay: 3000 }) });
    expect(read(here.after, 'window')).toEqual({ v: 3, hideDelay: 3000 });
  });
});

describe('the history', () => {
  const theirs = {
    [k('history')]: json({ enabled: true, excluded: ['/Private'] }),
    [k('positions')]: json({
      '/Films/a.mkv': { pos: 10, dur: 100, ts: 500 },
      '/Films/b.mkv': { pos: 20, dur: 100, ts: 500 },
      '/Private/c.mkv': { pos: 30, dur: 100, ts: 500 },
      'torrent:abc/0': { pos: 40, dur: 100, ts: 500 },
    }),
    [k('titles')]: json({ '/Films/a.mkv': 'A', '/Private/c.mkv': 'C' }),
    [k('subs')]: json(['/Films/a.ru.srt', '/Private/c.srt']),
    [k('links')]: json(['https://example.org/1', 'https://example.org/2']),
    [k('tracks')]: json({ '/Films/a.mkv': { audio: 'no', ts: 500 }, '/Private/c.mkv': { ts: 500 } }),
  };

  it('takes no record that is not one', () => {
    const { result, after } = into({}, { [k('positions')]: json({ '/Films/a.mkv': null, '/Films/b.mkv': 'x', '/Films/c.mkv': { pos: 1, dur: 2, ts: 3 } }) });
    expect(Object.keys(read(after, 'positions'))).toEqual(['/Films/c.mkv']);
    expect(result.taken.positions).toBe(1);
  });

  it('takes no position whose fields the start screen could not read', () => {
    const { after } = into({}, { [k('positions')]: json({ '/Films/a.mkv': { pos: 10, dur: 100, ts: 500, src: 42 }, '/Films/b.mkv': { pos: '1', dur: 2, ts: 3 }, '/Films/c.mkv': { pos: 1, dur: 2, ts: 3 } }) });
    expect(Object.keys(read(after, 'positions'))).toEqual(['/Films/c.mkv']);
  });

  it('counts no position beyond what the store keeps', () => {
    const many = (from: number, ts: number) => Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`/Films/${from + i}.mkv`, { pos: 1, dur: 2, ts: ts + i }]));
    const { result, after } = into({ [k('positions')]: json(many(0, 10_000)) }, { [k('positions')]: json(many(1000, 100)) });
    expect(result.taken.positions).toBeUndefined();
    expect(after[k('positions')]).toBe(json(many(0, 10_000)));
  });

  it('names the folders it excluded, for the frames cached under them to go', () => {
    const theirs = { [k('history')]: json({ excluded: ['/Private', '/Known'] }), [k('positions')]: json({ '/Films/a.mkv': { pos: 1, dur: 2, ts: 3 } }) };
    expect(into({ [k('history')]: json({ excluded: ['/Known'] }) }, theirs).result.excluded).toEqual(['/Private']);
  });

  it('comes over entry by entry, the newer one winning', () => {
    const ours = { [k('positions')]: json({ '/Films/a.mkv': { pos: 99, dur: 100, ts: 900 }, '/Films/b.mkv': { pos: 1, dur: 100, ts: 100 } }) };
    const { after, result } = into(ours, theirs);
    const positions = read(after, 'positions') as Record<string, { pos: number }>;
    expect(positions['/Films/a.mkv'].pos).toBe(99);
    expect(positions['/Films/b.mkv'].pos).toBe(20);
    expect(positions['torrent:abc/0'].pos).toBe(40);
    expect(result.taken.positions).toBe(2);
  });

  it('keeps a folder excluded there excluded here, in every store', () => {
    const { after } = into({}, theirs);
    expect(read(after, 'history').excluded).toEqual(['/Private']);
    for (const name of ['positions', 'titles', 'tracks']) expect(Object.keys(read(after, name))).not.toContain('/Private/c.mkv');
    expect(read(after, 'subs')).toEqual({ '/Films/a.ru.srt': null });
  });

  it('takes what this player had under a folder version 1 excluded, as excluding it here would', () => {
    const ours = {
      [k('positions')]: json({ '/Private/a.mkv': { pos: 1, dur: 2, ts: 3 }, '/Films/c.mkv': { pos: 1, dur: 2, ts: 3 } }),
      [k('titles')]: json({ '/Private/a.mkv': 'A', '/Films/c.mkv': 'C' }),
      [k('pins')]: json({ '/Private/a.mkv': 1, '/Films/c.mkv': 2 }),
    };
    const { result, after } = into(ours, { [k('history')]: json({ excluded: ['/Private'] }) });
    expect(Object.keys(read(after, 'pins'))).toEqual(['/Films/c.mkv']);
    expect(Object.keys(read(after, 'positions'))).toEqual(['/Films/c.mkv']);
    expect(Object.keys(read(after, 'titles'))).toEqual(['/Films/c.mkv']);
    // Nothing was brought: a promise kept is not counted.
    expect(result.taken).toEqual({});
  });

  it('takes no recent link that is a file under an excluded folder', () => {
    const ours = { [k('history')]: json({ excluded: ['/Private', 'C:\\Private'] }) };
    const theirs = { [k('links')]: json(['file:///Private/a%20b.mkv', 'file:///C:/Private/a.mkv', 'file:///Films/a.mkv', 'https://example.org/1']) };
    expect(JSON.parse(into(ours, theirs).after[k('links')])).toEqual(['file:///Films/a.mkv', 'https://example.org/1']);
    expect(JSON.parse(screened(theirs, (key) => ours[key] ?? null)[k('links')])).toEqual(['file:///Films/a.mkv', 'https://example.org/1']);
  });

  it('is filtered by a folder excluded here too', () => {
    const { after } = into({ [k('history')]: json({ enabled: true, excluded: ['/Films'] }) }, theirs);
    expect(Object.keys(read(after, 'positions'))).toEqual(['torrent:abc/0']);
    expect(read(after, 'history').excluded).toEqual(['/Films', '/Private']);
  });

  it('does not come over while the history is off here', () => {
    const { result } = into({ [k('history')]: json({ enabled: false, excluded: [] }) }, theirs);
    for (const name of ['positions', 'titles', 'subs', 'links', 'tracks']) expect(result.writes[k(name)]).toBeUndefined();
  });

  it('does not come over when it was off in version 1, and the switch comes with the settings', () => {
    const off = { ...theirs, [k('history')]: json({ enabled: false, excluded: [] }) };
    const { after, result } = into({}, off);
    expect(result.writes[k('positions')]).toBeUndefined();
    expect(read(after, 'history').enabled).toBe(false);
  });

  it('joins the recent links after this player’s, up to the list’s length', () => {
    const ours = { [k('links')]: json(['https://example.org/2', 'https://example.org/9']) };
    const { after, result } = into(ours, theirs);
    expect(JSON.parse(after[k('links')])).toEqual(['https://example.org/2', 'https://example.org/9', 'https://example.org/1']);
    expect(result.taken.links).toBe(1);
  });
});

describe('what was forgotten here', () => {
  const theirs = {
    [k('positions')]: json({ '/Films/a.mkv': { pos: 10, dur: 100, ts: 500 }, '/Films/b.mkv': { pos: 20, dur: 100, ts: 500 } }),
    [k('titles')]: json({ '/Films/a.mkv': 'A', '/Films/b.mkv': 'B', '/Films/untimed.mkv': 'U' }),
    [k('links')]: json(['https://example.org/1']),
  };

  it('stays forgotten, video by video, unless version 1’s entry is newer', () => {
    const ours = { [FORGOTTEN_KEY]: json({ cleared: 0, ids: { [markOf('/Films/a.mkv')]: 600, [markOf('/Films/b.mkv')]: 400 } }) };
    const { after } = into(ours, theirs);
    expect(Object.keys(read(after, 'positions'))).toEqual(['/Films/b.mkv']);
    // A title has no time of its own: it follows its video's position, and comes where nothing was forgotten.
    expect(read(after, 'titles')).toEqual({ '/Films/b.mkv': 'B', '/Films/untimed.mkv': 'U' });
  });

  it('stays forgotten after a clear: only what version 1 wrote later comes', () => {
    const { after, result } = into({ [FORGOTTEN_KEY]: json({ cleared: 550, ids: {} }) }, { ...theirs, [k('positions')]: json({ '/Films/a.mkv': { ts: 500 }, '/Films/new.mkv': { ts: 700 } }) });
    expect(Object.keys(read(after, 'positions'))).toEqual(['/Films/new.mkv']);
    expect(result.writes[k('titles')]).toBeUndefined();
    expect(result.writes[k('links')]).toBeUndefined();
  });

  it('is not kept to wait for the next start, in version 1’s old list of subtitles either', () => {
    const waiting = screened(
      { [k('positions')]: json({ '/Films/b.mkv': { pos: 1, dur: 2, ts: 700 } }), [k('subs')]: json(['/Films/a.srt', '/Films/b.srt']) },
      (key) => (key === FORGOTTEN_KEY ? json({ cleared: 550, ids: {} }) : null),
    );
    expect(JSON.parse(waiting[k('subs')])).toEqual([]);
  });

  it('is kept as a mark, never as the path', () => {
    expect(markOf('/Films/a.mkv')).toMatch(/^[0-9a-f]{16}$/);
    expect(markOf('/Films/a.mkv')).not.toBe(markOf('/Films/b.mkv'));
  });
});

describe('an import run twice', () => {
  it('brings nothing the second time', () => {
    const theirs = {
      [k('volume')]: '70',
      [k('keys')]: json({ pause: ['KeyP'] }),
      [k('positions')]: json({ '/Films/a.mkv': { pos: 10, dur: 100, ts: 500 } }),
      [k('seek')]: json({ long: 30 }),
      [k('tv-hosts')]: json(['192.0.2.1']),
    };
    const first = into({}, theirs);
    expect(Object.keys(first.result.writes).length).toBe(5);
    const second = into(first.after, theirs);
    expect(second.result.writes).toEqual({});
    const files = { fonts: 0, fontBytes: 0, options: 0, apiKey: false };
    expect(planOf(theirs, files, (key) => first.after[key] ?? null)).toEqual({ history: 0, tracks: 0, keys: 0, settings: 0, fonts: 0 });
  });
});

describe('what the screen counts', () => {
  it('is what would be taken, with the files’ options and key among the settings', () => {
    const theirs = {
      [k('volume')]: '70',
      [k('keys')]: json({ pause: ['KeyP'], mute: ['KeyN'] }),
      [k('positions')]: json({ '/a.mkv': { ts: 1 }, '/b.mkv': { ts: 1 } }),
      [k('titles')]: json({ '/a.mkv': 'A' }),
      [k('tracks')]: json({ '/a.mkv': { ts: 1 } }),
    };
    const files = { fonts: 3, fontBytes: 1000, options: 2, apiKey: true };
    expect(planOf(theirs, files, () => null)).toEqual({ history: 2, tracks: 1, keys: 2, settings: 4, fonts: 3 });
  });
});

describe('the indexer', () => {
  const theirs = { [k('indexer')]: 'https://indexer.example', [k('indexerApiKey')]: 'theirs' };

  it('comes as an address with its key', () => {
    const { after } = into({}, theirs);
    expect(after[k('indexer')]).toBe('https://indexer.example');
    expect(after[k('indexerApiKey')]).toBe('theirs');
  });

  it('does not bring an address to a key entered here, or a key to an address entered here', () => {
    expect(into({ [k('indexerApiKey')]: 'mine' }, theirs).result.writes).toEqual({});
    expect(into({ [k('indexer')]: 'https://mine.example' }, theirs).result.writes).toEqual({});
  });
  it('does not bring a key without the address it is for', () => {
    expect(into({}, { [k('indexerApiKey')]: 'theirs' }).result.writes).toEqual({});
    // An address this player would not take is no address.
    const long = { [k('indexer')]: `https://${'a'.repeat(2100)}.example`, [k('indexerApiKey')]: 'theirs' };
    expect(into({}, long).result.writes).toEqual({});
  });
});

describe('a store with a limit', () => {
  it('counts only what stays after it: an entry older than everything kept here has not come', () => {
    const mine = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`/Films/${i}.mkv`, { aid: 1, ts: 1000 + i }]));
    const { result } = into({ [k('tracks')]: json(mine) }, { [k('tracks')]: json({ '/Old/x.mkv': { aid: 2, ts: 5 } }) });
    expect(result.taken.tracks).toBeUndefined();
    expect(result.writes[k('tracks')]).toBeUndefined();
  });
});

describe('a clear with the clock set back', () => {
  it('does not bring back what was forgotten before it', () => {
    localStorage.clear();
    noteCleared(600);
    noteForgotten('/Films/a.mkv', 700);
    noteCleared(400);
    expect(parseForgotten(localStorage.getItem(FORGOTTEN_KEY)).cleared).toBe(700);
  });
});

describe('more forgotten videos than are remembered by name', () => {
  it('leave a time before which nothing comes back', () => {
    localStorage.clear();
    // As 2000 removals left it; the one after them is what makes room.
    const ids = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [markOf(`/Films/${i}.mkv`), 1000 + i]));
    localStorage.setItem(FORGOTTEN_KEY, json({ cleared: 0, ids, before: 0 }));
    noteForgotten('/Films/2000.mkv', 3000);
    const forgotten = parseForgotten(localStorage.getItem(FORGOTTEN_KEY));
    expect(Object.keys(forgotten.ids)).toHaveLength(2000);
    // The first one's mark went for room: it is still forgotten, as of its time.
    expect(forgottenAt(forgotten, '/Films/0.mkv')).toBe(1000);
    expect(forgottenAt(forgotten, '/Films/2000.mkv')).toBe(3000);
  });
});
