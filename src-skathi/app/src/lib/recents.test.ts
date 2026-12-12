/**
 * The arithmetic behind the start screen's cards: what is one series, what
 * stands where, what a search finds, where a moved file's neighbours are.
 */

import { describe, expect, it } from 'vitest';

import {
  episodeName,
  episodeRows,
  groupRecents,
  groupTitle,
  homeOrder,
  linkHost,
  marked,
  neighbours,
  ofTorrent,
  pinnedFirst,
  searchGroups,
  seriesOf,
  type RecentItem,
  nextWorthOffering,
  seenCards,
} from './recents';

const HASH = 'a'.repeat(40);

function item(path: string, ts: number, more: Partial<RecentItem> = {}): RecentItem {
  return {
    id: path,
    path,
    name: more.title ?? path.split('/').pop()!,
    title: null,
    pos: 100,
    dur: 1000,
    ts,
    poster: null,
    pinned: false,
    missing: false,
    ...more,
  };
}

const series = (path: string, id = path) => seriesOf({ id, path });

describe('seriesOf', () => {
  it('reads the show out of the file name, without the release group', () => {
    expect(series('/tv/Night.Shift.S01E04.1080p.mkv')).toMatchObject({
      title: 'Night Shift',
      episode: { season: 1, episode: 4 },
    });
    expect(series('/tv/[Group] Night Shift S01E04.mkv')?.title).toBe('Night Shift');
  });

  it('is nothing for a film, and nothing for a link', () => {
    expect(series('/films/Heat.1995.1080p.mkv')).toBeNull();
    expect(series('https://x.test/Night.Shift.S01E04.mkv')).toBeNull();
  });

  it('takes the name of the folder when the file name opens with the number', () => {
    expect(series('/tv/Night Shift/S01E04.mkv')?.title).toBe('Night Shift');
    expect(series('/tv/Night Shift/Season 1/S01E04.mkv')?.title).toBe('Night Shift');
    expect(series('/tv/Ночная смена/Сезон 2/S02E01.mkv')?.title).toBe('Ночная смена');
  });

  it('puts the seasons of a show kept a folder to a season together', () => {
    const one = series('/tv/Show/Season 1/Show.S01E01.mkv');
    const two = series('/tv/Show/Season 2/Show.S02E01.mkv');
    expect(one?.key).toBe(two?.key);
  });

  it('keeps one name in two folders apart, and is blind to the spelling of a folder', () => {
    expect(series('/a/Show.S01E01.mkv')?.key).not.toBe(series('/b/Show.S01E01.mkv')?.key);
    expect(series('E:\\TV\\Show.S01E01.mkv')?.key).toBe(series('e:/tv/Show.S01E02.mkv')?.key);
  });

  it('takes a torrent by its hash, not by the address it is served from', () => {
    const at = (port: number, n: number) =>
      series(`http://127.0.0.1:${port}/t/${HASH}/${n}/Night%20Shift.S01E0${n}.mkv`, `torrent:${HASH}/${n}`);
    expect(at(5000, 1)?.title).toBe('Night Shift');
    expect(at(5000, 1)?.key).toBe(at(6000, 2)?.key);
  });
});

describe('groupRecents', () => {
  it('makes one card of a series, opening the episode watched last', () => {
    const groups = groupRecents([
      item('/tv/Show.S01E01.mkv', 10),
      item('/f/Heat.mkv', 20),
      item('/tv/Show.S01E02.mkv', 30),
    ]);
    expect(groups.map(groupTitle)).toEqual(['Show', 'Heat.mkv']);
    expect(groups[0].head.path).toBe('/tv/Show.S01E02.mkv');
    expect(groups[0].items).toHaveLength(2);
    expect(groups[0].episode).toMatchObject({ season: 1, episode: 2 });
  });

  it('opens the newest that is there, and is missing only when none is', () => {
    const [gone] = groupRecents([
      item('/tv/Show.S01E01.mkv', 10),
      item('/tv/Show.S01E02.mkv', 30, { missing: true }),
    ]);
    expect(gone.missing).toBe(false);
    expect(gone.head.path).toBe('/tv/Show.S01E01.mkv');
    expect(gone.episode?.episode).toBe(1);
    const [all] = groupRecents([item('/f/a.mkv', 1, { missing: true })]);
    expect(all.missing).toBe(true);
  });

  it('is pinned when any of it is', () => {
    const [group] = groupRecents([
      item('/tv/Show.S01E01.mkv', 10, { pinned: true }),
      item('/tv/Show.S01E02.mkv', 30),
    ]);
    expect(group.pinned).toBe(true);
  });
});

describe('the order of the home screen', () => {
  const groups = groupRecents([
    item('/f/gone.mkv', 50, { missing: true }),
    item('/f/last.mkv', 40),
    item('/f/b.mkv', 30),
    item('/f/pinned.mkv', 20, { pinned: true }),
    item('/f/c.mkv', 10),
  ]);
  const names = (list: { head: RecentItem }[]) => list.map((g) => g.head.name);

  it('puts the pinned first and what is missing last', () => {
    expect(names(homeOrder(groups))).toEqual(['pinned.mkv', 'last.mkv', 'b.mkv', 'c.mkv', 'gone.mkv']);
  });

  it('keeps a pinned one first though it is missing', () => {
    const list = groupRecents([item('/f/a.mkv', 2), item('/f/b.mkv', 1, { pinned: true, missing: true })]);
    expect(names(homeOrder(list))).toEqual(['b.mkv', 'a.mkv']);
  });

  it('puts the pinned ones first in the whole list', () => {
    expect(names(pinnedFirst(groups))).toEqual(['pinned.mkv', 'gone.mkv', 'last.mkv', 'b.mkv', 'c.mkv']);
  });
});

describe('ofTorrent', () => {
  it('is the newest entry of that torrent, whatever the case of its hash', () => {
    const items = [
      item('http://127.0.0.1:1/t/x/1/a.mkv', 10, { id: `torrent:${HASH}/1` }),
      item('http://127.0.0.1:1/t/x/2/b.mkv', 20, { id: `torrent:${HASH}/2` }),
      item('/f/a.mkv', 30),
    ];
    expect(ofTorrent(items, HASH.toUpperCase())?.id).toBe(`torrent:${HASH}/2`);
    expect(ofTorrent(items, 'b'.repeat(40))).toBeNull();
    expect(ofTorrent(items, null)).toBeNull();
  });
});

describe('the search', () => {
  const groups = groupRecents([
    item('/tv/Night.Shift.S01E04.mkv', 30, { title: 'Third floor' }),
    item('/f/Тёплый прилив.mkv', 20, { title: 'Тёплый прилив' }),
    item('/f/after.midnight.mkv', 10, { title: 'Out' }),
  ]);
  const found = (q: string) => searchGroups(groups, q).map(groupTitle);

  it('finds by the series, an episode, a file name, and puts a title first', () => {
    expect(found('shift')).toEqual(['Night Shift']);
    expect(found('third')).toEqual(['Night Shift']);
    expect(found('s01e04')).toEqual(['Night Shift']);
    expect(found('night')).toEqual(['Night Shift', 'Out']);
  });

  it('takes е for ё, wants every word, and finds nothing for nothing', () => {
    expect(found('теплый прил')).toEqual(['Тёплый прилив']);
    expect(found('теплый third')).toEqual([]);
    expect(found('  ')).toEqual([]);
  });

  it('marks what was found, every time it is there', () => {
    expect(marked('Night Shift', 'ni sh')).toEqual([
      { text: 'Ni', hit: true },
      { text: 'ght ', hit: false },
      { text: 'Sh', hit: true },
      { text: 'ift', hit: false },
    ]);
    expect(marked('Тёплый', 'те')[0]).toEqual({ text: 'Тё', hit: true });
    expect(marked('Heat', '')).toEqual([{ text: 'Heat', hit: false }]);
  });
});

describe('the episodes of a series', () => {
  it('lists the history and the folder once each, in order, and nothing else of it', () => {
    const [group] = groupRecents([
      item('/tv/Show.S01E02.mkv', 30),
      item('/tv/Show.S01E10.mkv', 20, { missing: true }),
    ]);
    const rows = episodeRows(group, ['/tv/Show.S01E01.mkv', '/tv/Show.S01E02.mkv', '/tv/Other.S01E03.mkv', '/tv/a film.mkv']);
    expect(rows.map((r) => r.episode.episode)).toEqual([1, 2, 10]);
    expect(rows.map((r) => !!r.item)).toEqual([false, true, true]);
    expect(rows[2].missing).toBe(true);
  });

  it('names an episode only by a title that says something', () => {
    const name = (title: string | null) => episodeName({ path: '/tv/Show.S01E02.mkv', title }, 'Show');
    expect(name('Third floor')).toBe('Third floor');
    expect(name('Show.S01E02.mkv')).toBe('');
    expect(name('Show')).toBe('');
    expect(name(null)).toBe('');
  });
});

describe('a file that was moved', () => {
  it('looks for its neighbours under their names in the new folder', () => {
    expect(
      neighbours(['/old/a.mkv', '/old/b.mkv', '/old/sub/c.mkv', 'https://x.test/old/d'], '/old/a.mkv', '/new/place/A (1).mkv'),
    ).toEqual([['/old/b.mkv', '/new/place/b.mkv']]);
    expect(neighbours(['X:\\old\\a.mkv', 'X:\\old\\b.mkv'], 'X:\\old\\a.mkv', 'D:\\new\\a.mkv')).toEqual([
      ['X:\\old\\b.mkv', 'D:\\new\\b.mkv'],
    ]);
  });

  it('has none to look for when the file was renamed in its folder', () => {
    expect(neighbours(['/old/a.mkv', '/old/b.mkv'], '/old/a.mkv', '/old/z.mkv')).toEqual([]);
  });
});

it('names a link by its site', () => {
  expect(linkHost('https://www.example.com/watch?v=1')).toBe('example.com');
  expect(linkHost('not an address')).toBe('');
});

describe('the next file of a queue', () => {
  const f = (path: string) => ({ id: path, path });

  it('follows a queue the viewer chose as it is', () => {
    expect(nextWorthOffering(f('/a/Film One.mkv'), f('/b/Other Film.mkv'), false)).toBe(true);
  });

  it('takes only the next episode of the same series from a folder the player queued', () => {
    expect(nextWorthOffering(f('/tv/Show/Show S01E01.mkv'), f('/tv/Show/Show S01E02.mkv'), true)).toBe(true);
    expect(nextWorthOffering(f('/dl/Film One.mkv'), f('/dl/Film Two.mkv'), true)).toBe(false);
    expect(nextWorthOffering(f('/dl/Show S01E09.mkv'), f('/dl/Other S03E01.mkv'), true)).toBe(false);
  });
});

describe('"Recently watched"', () => {
  it('is one card per file, newest first, with the series read for its name', () => {
    const cards = seenCards(
      [
        item('/tv/Show/Show S01E01.mkv', 1, { seen: 10 }),
        item('/tv/Show/Show S01E02.mkv', 2, { seen: 30 }),
        item('/f/Film.mkv', 3, { seen: 20 }),
        item('/f/Never.mkv', 4),
      ],
      30,
    );
    expect(cards.map((c) => c.head.path)).toEqual(['/tv/Show/Show S01E02.mkv', '/f/Film.mkv', '/tv/Show/Show S01E01.mkv']);
    expect(cards[0]).toMatchObject({ series: 'Show', key: 'seen:/tv/Show/Show S01E02.mkv' });
    expect(cards[0].items).toHaveLength(1);
  });

  it('keeps to its limit', () => {
    const many = Array.from({ length: 12 }, (_, i) => item(`/f/${i}.mkv`, i, { seen: i }));
    expect(seenCards(many, 10)).toHaveLength(10);
  });
});
