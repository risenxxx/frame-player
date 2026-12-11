/**
 * The announcement feed's frontend half against the shared vectors — the same
 * files `announce.rs` tests the signature and the targeting with.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import KEYS from '../../../shared/announce/keys.json';
import { verifyFeed } from '../../../scripts/announce/sign-lib';
import { readEntries, readEntry, units, localise, thumbnail, type Entry, type Problem } from './feed';
import { linkAllowed, mediaAllowed, resolveMedia } from './hosts';
import { parseMd } from './md';
import { forAuto, forStart, forTitlebar, launchTriggers, quiet, type Memory, type Moment } from './pick';

const VECTORS = join(import.meta.dirname, '../../../shared/announce/vectors');
const BASE = 'https://updates.frameplayer.app/announce/feed.json';
const vector = (name: string) => ({
  body: readFileSync(join(VECTORS, `${name}.json`)),
  sig: readFileSync(join(VECTORS, `${name}.json.sig`), 'utf8'),
});
const expected = JSON.parse(readFileSync(join(VECTORS, 'expect.json'), 'utf8'));

describe('signatures (the tools side)', () => {
  it('verifies every vector as expect.json says', () => {
    for (const name of ['valid', 'tampered', 'lower-serial', 'unknown-format', 'unknown-block']) {
      const { body, sig } = vector(name);
      expect(verifyFeed(body, sig, [KEYS.test]), name).toBe(expected[name].verified);
    }
  });

  it('trusts no live key for a test-signed feed', () => {
    const { body, sig } = vector('valid');
    expect(verifyFeed(body, sig, KEYS.live)).toBe(false);
  });
});

describe('reading entries', () => {
  const feed = JSON.parse(vector('valid').body.toString());

  it('reads the invitation whole, media resolved against the feed', () => {
    const problems: Problem[] = [];
    const entry = readEntry(feed.entries.find((e: { id: string }) => e.id === 'frame-player-2'), { base: BASE, problems });
    expect(problems).toEqual([]);
    expect(entry?.label.en).toBe('Frame Player 2');
    expect(entry?.tag?.ru).toBe('Бета');
    expect(entry?.show.auto).toEqual({ as: 'notification', when: 'launch', delay: 4, autoClose: 15, times: 1 });
    expect(entry?.post.blocks.map((b) => b.type)).toEqual(['image', 'text', 'list']);
    expect(thumbnail(entry!)?.src).toBe('https://updates.frameplayer.app/announce/media/frame-player-2.aaaaaa.webp');
    const open = entry!.post.actions[0];
    expect(open.kind === 'open' && localise(open.url, 'zh')).toBe('https://frameplayer.app/zh/blog/frame-player-2');
  });

  it('skips an unknown block and keeps the rest', () => {
    const feed = JSON.parse(vector('unknown-block').body.toString());
    const problems: Problem[] = [];
    const [entry] = readEntries(feed.entries, { base: BASE, problems });
    expect(entry.post.blocks.map((b) => b.type)).toEqual(expected['unknown-block'].blockTypes);
    expect(problems.map((p) => p.message)).toEqual(['unknown block "poll" (skipped)']);
  });

  it('drops media and links off the allow-list', () => {
    const problems: Problem[] = [];
    const entry = readEntry(
      {
        ...feed.entries[3],
        post: {
          title: { en: 'x' },
          blocks: [
            { type: 'image', src: 'https://elsewhere.example/a.webp', sha256: 'a'.repeat(64), alt: { en: 'a' } },
            { type: 'image', src: '//elsewhere.example/a.webp', sha256: 'a'.repeat(64), alt: { en: 'a' } },
            { type: 'text', md: { en: 'see [here](https://elsewhere.example/)' } },
          ],
          actions: [{ kind: 'open', label: { en: 'Go' }, url: 'https://elsewhere.example/' }, { kind: 'dismiss' }],
        },
      },
      { base: BASE, problems },
    );
    expect(entry?.post.blocks.map((b) => b.type)).toEqual(['text']);
    expect(entry?.post.actions.map((a) => a.kind)).toEqual(['dismiss']);
    expect(problems.length).toBeGreaterThan(0);
  });

  it('refuses an entry with no surface, no label or no post', () => {
    const base = feed.entries[3];
    expect(readEntry({ ...base, show: {} }, { base: BASE })).toBeNull();
    expect(readEntry({ ...base, label: undefined }, { base: BASE })).toBeNull();
    expect(readEntry({ ...base, post: undefined }, { base: BASE })).toBeNull();
    expect(readEntry({ ...base, id: 'Not An Id' }, { base: BASE })).toBeNull();
  });

  it('reports lengths over the limits, in units', () => {
    expect(units('Frame Player 2')).toBe(14);
    expect(units('测试版')).toBe(6);
    const problems: Problem[] = [];
    readEntry({ ...feed.entries[3], label: { en: 'x'.repeat(23), ru: 'x', zh: 'x' } }, { base: BASE, problems });
    expect(problems.some((p) => p.path.endsWith('label.en'))).toBe(true);
  });

  it('falls back to English', () => {
    expect(localise({ en: 'a' }, 'zh')).toBe('a');
  });
});

describe('hosts', () => {
  it('opens only the allowed pages, over https', () => {
    expect(linkAllowed('https://frameplayer.app/blog/frame-player-2')).toBe(true);
    expect(linkAllowed('https://github.com/frameplayer/frame-player')).toBe(true);
    expect(linkAllowed('http://frameplayer.app/')).toBe(false);
    expect(linkAllowed('https://frameplayer.app.example/')).toBe(false);
    expect(linkAllowed('https://user@frameplayer.app/')).toBe(false);
    expect(linkAllowed('javascript:alert(1)')).toBe(false);
  });

  it('fetches media only from the product domain', () => {
    expect(mediaAllowed('https://updates.frameplayer.app/a')).toBe(true);
    expect(mediaAllowed('https://evilframeplayer.app/a')).toBe(false);
    expect(resolveMedia('media/a.webp', BASE)).toBe('https://updates.frameplayer.app/announce/media/a.webp');
    expect(resolveMedia('https://elsewhere.example/a', BASE)).toBeNull();
    expect(resolveMedia('media/a.webp', 'http://127.0.0.1:8787/feed.json', 'http://127.0.0.1:8787')).toBe(
      'http://127.0.0.1:8787/media/a.webp',
    );
    expect(resolveMedia('media/a.webp', 'http://127.0.0.1:8787/feed.json')).toBeNull();
  });
});

describe('limited Markdown', () => {
  it('bold, italic, links and paragraphs; HTML stays text', () => {
    expect(parseMd('A **b** *c* [d](https://frameplayer.app/x)\n\n<b>e</b>')).toEqual([
      [{ text: 'A ' }, { text: 'b', bold: true }, { text: ' ' }, { text: 'c', italic: true }, { text: ' ' }, { text: 'd', href: 'https://frameplayer.app/x' }],
      [{ text: '<b>e</b>' }],
    ]);
  });

  it('a link off the list keeps its text only', () => {
    expect(parseMd('[x](https://elsewhere.example)')).toEqual([[{ text: 'x' }]]);
  });

  it('a lone star and an escape are text', () => {
    expect(parseMd('2 * 3 = 6 \\*not\\*')).toEqual([[{ text: '2 * 3 = 6 *not*' }]]);
  });

  it('a single newline is a space', () => {
    expect(parseMd('a\nb')).toEqual([[{ text: 'a b' }]]);
  });
});

describe('when a surface shows', () => {
  const feed = JSON.parse(vector('valid').body.toString());
  const entries = readEntries(
    feed.entries.filter((e: { id: string }) => expected.valid.selected.includes(e.id)),
    { base: BASE },
  ).sort((a, b) => b.priority - a.priority);
  const calm: Moment = { firstStart: false, fullscreen: false, mini: false, casting: false, inRoom: false, startScreen: true, covered: false };
  const fresh: Memory = { shown: {}, dismissed: [] };

  it('never on the first start, in fullscreen, mini, casting or a room', () => {
    for (const k of ['firstStart', 'fullscreen', 'mini', 'casting', 'inRoom'] as const) {
      const m = { ...calm, [k]: true };
      expect(quiet(m)).toBe(true);
      expect(forTitlebar(entries, m)).toBeNull();
      expect(forStart(entries, fresh, m)).toBeNull();
      expect(forAuto(entries, fresh, m, ['launch'], [])).toBeNull();
    }
  });

  it('the highest priority wins each surface', () => {
    expect(forTitlebar(entries, calm)?.id).toBe('frame-player-2');
    expect(forStart(entries, fresh, calm)?.id).toBe('frame-player-2');
  });

  it('a dismissal takes the badge and the notification, not the button', () => {
    const memory = { shown: {}, dismissed: ['frame-player-2'] };
    expect(forTitlebar(entries, calm)?.id).toBe('frame-player-2');
    expect(forStart(entries, memory, calm)?.id).toBe('whats-next');
    expect(forAuto(entries, memory, calm, ['launch'], [])).toBeNull();
  });

  it('the automatic one: over the start screen, its trigger, `times` in all, once per launch', () => {
    const auto = (memory: Memory, m: Moment, t: Entry['show']['auto'] extends infer A ? A extends { when: infer W } ? W[] : never : never, already: string[] = []) =>
      forAuto(entries, memory, m, t, already)?.id ?? null;
    expect(auto(fresh, calm, ['launch'])).toBe('frame-player-2');
    expect(auto(fresh, { ...calm, startScreen: false }, ['launch'])).toBeNull();
    expect(auto(fresh, { ...calm, covered: true }, ['launch'])).toBeNull();
    expect(auto(fresh, calm, ['start-screen'])).toBeNull();
    expect(auto({ shown: { 'frame-player-2': 1 }, dismissed: [] }, calm, ['launch'])).toBeNull();
    expect(auto(fresh, calm, ['launch'], ['frame-player-2'])).toBeNull();
  });

  it('after an update is a launch whose version changed', () => {
    expect(launchTriggers(null, '1.52.0')).toEqual(['launch', 'start-screen']);
    expect(launchTriggers('1.52.0', '1.52.0')).toEqual(['launch', 'start-screen']);
    expect(launchTriggers('1.51.0', '1.52.0')).toEqual(['launch', 'start-screen', 'after-update']);
  });
});

describe('the title-bar button gives way to the title', async () => {
  const { foldAnnouncement, titleRoom } = await import('./fit');
  const base = { window: 1280, brand: 140, chrome: 300, drawn: 170, full: 170, title: 300, gap: 16 };

  it('stays whole while the title fits', () => {
    expect(foldAnnouncement(base)).toBe(false);
  });

  it('folds when the title would be cut, and stays folded at the same widths', () => {
    const long = { ...base, title: 700 };
    expect(foldAnnouncement(long)).toBe(true);
    // Folded: drawn is the mark now, the chrome narrower — same answer.
    expect(foldAnnouncement({ ...long, drawn: 36, chrome: 166 })).toBe(true);
  });

  it('no title, no fold', () => {
    expect(foldAnnouncement({ ...base, window: 480, title: 0 })).toBe(false);
  });

  it('the room is the same bound the title uses', () => {
    expect(titleRoom(1000, 100)).toBe(460);
    expect(titleRoom(1000, 400)).toBe(200);
    expect(titleRoom(400, 300)).toBe(0);
  });
});
