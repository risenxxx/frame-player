/**
 * The settings' index against the pages, and the search over it. The pages are
 * read as text: what matters is that a row on a page can be found, and that
 * what is found is somewhere to go.
 */

import { describe, expect, it } from 'vitest';

import AboutTab from '../components/settings/AboutTab.svelte?raw';
import GeneralTab from '../components/settings/GeneralTab.svelte?raw';
import HistoryTab from '../components/settings/HistoryTab.svelte?raw';
import LookTab from '../components/settings/LookTab.svelte?raw';
import PlaybackTab from '../components/settings/PlaybackTab.svelte?raw';
import SubsTab from '../components/settings/SubsTab.svelte?raw';
import TorrentsTab from '../components/settings/TorrentsTab.svelte?raw';
import TvTab from '../components/settings/TvTab.svelte?raw';
import AudioTab from '../components/settings/AudioTab.svelte?raw';
import VideoTab from '../components/settings/VideoTab.svelte?raw';
import LookChoices from '../components/LookChoices.svelte?raw';
import MPV from './mpv-settings.svelte.ts?raw';

import { DICTS, setLocale, t } from '$lib/i18n.svelte';
import { ADJUST_PARAMS } from '$lib/picture-adjust.svelte';
import { ROWS, SECTIONS, SECTION_GROUPS, rowTexts, searchRows, type SectionId } from './sections';

const PAGES: Partial<Record<SectionId, string>> = {
  general: GeneralTab,
  look: LookTab + LookChoices,
  playback: PlaybackTab,
  video: VideoTab,
  audio: AudioTab,
  subs: SubsTab,
  torrents: TorrentsTab,
  tv: TvTab,
  history: HistoryTab,
  about: AboutTab,
};

/// The rows a page's markup names, by whichever of the ways it has.
function named(source: string): string[] {
  return [
    ...[...source.matchAll(/<(?:SettingRow|SwitchRow)\s+id="([^"]+)"/g)].map((m) => m[1]),
    ...[...source.matchAll(/windowSwitch\('\w+', '([^']+)'/g)].map((m) => m[1]),
    ...[...source.matchAll(/data-set="((?!key:)[^"{]+)"/g)].map((m) => m[1]),
    ...(source.includes('id={`adj.${k}`}') ? ADJUST_PARAMS.map((k) => `adj.${k}`) : []),
  ];
}

/// mpv's rows, each on the page its definition says.
const mpvRows = [...MPV.matchAll(/tab: '(\w+)',\s+key: '[\w-]+',\s+group: '(\w+)',\s+id: '([\w.]+)'/g)];

describe('the index', () => {
  it('has every row of every page, and no other', () => {
    for (const [section, source] of Object.entries(PAGES)) {
      const onPage = [...named(source), ...mpvRows.filter((m) => m[1] === section).map((m) => m[3])];
      const inIndex = ROWS.filter((r) => r.section === section).map((r) => r.id);
      expect([...inIndex].sort(), section).toEqual([...onPage].sort());
    }
  });

  it("reads mpv's rows whole, and every group of them is drawn", () => {
    expect(mpvRows.length).toBe(MPV.match(/^ {6}kind: '/gm)?.length);
    for (const [, tab, group] of mpvRows) {
      expect(PAGES[tab as SectionId], `${tab}/${group}`).toContain(`group="${group}"`);
    }
  });

  it('files a row under a heading its page has', () => {
    for (const row of ROWS) {
      expect(PAGES[row.section], row.id).toContain(`<div class="set-group">{t('${row.group}')}</div>`);
    }
  });

  it('names a row once', () => {
    expect(new Set(ROWS.map((r) => r.id)).size).toBe(ROWS.length);
  });

  it('has one place in the menu for each section', () => {
    expect(SECTION_GROUPS.flatMap((g) => g.sections)).toEqual([...new Set(SECTIONS)]);
  });

  it('has words for every key it names, in every language', () => {
    for (const dict of Object.values(DICTS)) {
      for (const row of ROWS) for (const key of [row.id, row.group, ...(row.also ?? [])]) expect(dict[key]).toBeTruthy();
    }
  });
});

describe('the search', () => {
  const find = (query: string, has = true) =>
    searchRows(rowTexts(ROWS, (k) => t(k), () => has), query).map((r) => r.def.id);

  it('finds nothing for nothing', () => {
    expect(find('')).toEqual([]);
    expect(find('   ')).toEqual([]);
    expect(find('zzzz')).toEqual([]);
  });

  it('puts the label before the hint', () => {
    setLocale('ru');
    expect(find('громкость')[0]).toBe('set.amplify');
    expect(find('прокси')).toEqual(['torrent.proxy']);
  });

  it('finds by a heading, a section and a value', () => {
    setLocale('ru');
    expect(find('шрифты')).toContain('vset.sub_font');
    expect(find('раздачи')).toContain('torrent.dir');
    expect(find('плашка')[0]).toBe('vset.sub_style');
  });

  it('wants every word, in any order and any case', () => {
    setLocale('en');
    const a = find('OUTPUT device');
    expect(a[0]).toBe('vset.device');
    expect(find('device output')).toEqual(a);
    expect(find('device zzzz')).toEqual([]);
  });

  it('reads ё and е as one letter', () => {
    setLocale('ru');
    expect(find('учёт')).toEqual(find('учет'));
    expect(find('актёр')).toEqual(find('актер'));
    expect(find('щелчок по времени').length).toBeGreaterThan(0);
  });

  it('speaks the language of the interface', () => {
    setLocale('zh');
    expect(find('代理')).toEqual(['torrent.proxy']);
    expect(find('прокси')).toEqual([]);
    setLocale('en');
    expect(find('proxy')).toContain('torrent.proxy');
  });

  it('leaves out what is not on its page here', () => {
    setLocale('en');
    expect(find('pinch', true)).toContain('set.pinch');
    expect(find('pinch', false)).not.toContain('set.pinch');
  });
});
