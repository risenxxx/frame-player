/**
 * Short interface texts break where a reader would (frontend.md, "Two generations"): a second sentence
 * that would leave one or two words on the line above starts a line of its own, by a line break in the
 * dictionary, and the last words of a sentence are held together by a no-break space where they would
 * otherwise stand alone on a line. Skathi has no `text-wrap: balance`, so this is the dictionary's.
 *
 * What a test can see is the dictionary: a break that leaves a word alone after it, a break inside a
 * sentence, and a break in a string whose element does not draw it (`white-space: pre-line`).
 */
import { describe, expect, it } from 'vitest';

import { DICTS, type MessageKey } from './i18n.svelte';

/// The strings with a line break of their own, each drawn by an element with `white-space: pre-line`
/// (RoomEntry.svelte `.entry-sub.lines`, the settings' notes
/// `.settings-foot.lines` in LookTab; ConfFoot splits its string at the break). A break added to another string goes here with its element.
const BROKEN: readonly MessageKey[] = ['sync.lead', 'set.conf_foot', 'look.hint', 'set.preview_place_hint'];

/// The short texts the rule was applied to (onboarding, the home screen, the room's entry, the end
/// screen): none may leave a word alone after a break.
const SHORT: readonly MessageKey[] = [
  ...BROKEN,
  'onb.import_privacy',
  'onb.import_one_way',
  'onb.import_torrents_stay',
  'onb.habits_history_note',
  'onb.done_drop',
  'onb.done_keys',
  'onb.done_look',
  'onb.done_menu',
  'onb.done_menu_mac',
  'start.hint',
  'start.empty_hint',
  'start.empty_private',
  'start.off_title',
  'start.off_text',
  'start.drop_title',
  'start.drop_text',
  'start.locate_private',
  'sync.create_hint',
  'sync.invited',
];

const LANGS = ['ru', 'en', 'zh'] as const;
const NBSP = '\u00a0';

/// Words of a line: separated by spaces of either kind, a mark like an arrow or a dash not counted.
const words = (line: string) => line.split(/[ \u00a0]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
/// Han characters, which a Chinese line is counted in.
const han = (line: string) => [...line].filter((c) => /\p{Script=Han}/u.test(c)).length;
/// Markdown templates (the issue report) carry their own breaks for another reader.
const markdown = (s: string) => s.includes('**');

describe('short texts', () => {
  it('leave no word alone after a break', () => {
    const alone: string[] = [];
    for (const lang of LANGS) {
      for (const key of SHORT) {
        const lines = DICTS[lang][key].split('\n');
        for (const line of lines.slice(1)) {
          if (lang === 'zh' ? han(line) < 4 : words(line).length < 3) alone.push(`${lang} ${key}: "${line}"`);
        }
      }
    }
    expect(alone).toEqual([]);
  });

  it('break between sentences only', () => {
    const inside: string[] = [];
    for (const lang of LANGS) {
      for (const key of SHORT) {
        const lines = DICTS[lang][key].split('\n');
        for (const line of lines.slice(0, -1)) if (!/[.!?:。！？：]$/.test(line)) inside.push(`${lang} ${key}`);
      }
    }
    expect(inside).toEqual([]);
  });

  it('hold words together with a no-break space, never at an end or doubled', () => {
    const bad: string[] = [];
    for (const lang of LANGS) {
      for (const key of SHORT) {
        const s = DICTS[lang][key];
        if (s.startsWith(NBSP) || s.endsWith(NBSP) || s.includes(`${NBSP} `) || s.includes(` ${NBSP}`)) bad.push(`${lang} ${key}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('a line break in a dictionary', () => {
  it('is in a string whose element draws it', () => {
    const undrawn: string[] = [];
    for (const lang of LANGS) {
      for (const [key, s] of Object.entries(DICTS[lang])) {
        if (s.includes('\n') && !markdown(s) && !BROKEN.includes(key as MessageKey)) undrawn.push(`${lang} ${key}`);
      }
    }
    expect(undrawn).toEqual([]);
  });
});
