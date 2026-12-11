/**
 * What the settings are made of: the sections of the menu, and every row of
 * every page, for the search.
 *
 * A row's id is the dictionary key of its label. The page's markup names the
 * same id (`SettingRow id="…"`, `SETTINGS` in mpv-settings), which is what the
 * search scrolls to; `sections.test.ts` holds the table and the markup to each
 * other, so a row added to a page and not here fails there.
 *
 * Nothing here is translated: the keys are, at the moment of searching, so the
 * index is always in the language the interface is in.
 */

import type { MessageKey } from '$lib/i18n.svelte';

export type SectionId =
  | 'general'
  | 'look'
  | 'playback'
  | 'video'
  | 'audio'
  | 'subs'
  | 'torrents'
  | 'tv'
  | 'keys'
  | 'history'
  | 'about';

export const SECTION_LABEL: Record<SectionId, MessageKey> = {
  general: 'set.tab_general',
  look: 'set.tab_look',
  playback: 'set.tab_playback',
  video: 'set.tab_video',
  audio: 'set.tab_audio',
  subs: 'set.tab_subs',
  torrents: 'set.tab_torrents',
  tv: 'set.tab_tv',
  keys: 'set.tab_keys',
  history: 'set.tab_history',
  about: 'set.tab_about',
};

export const SECTION_GROUPS: readonly { label: MessageKey; sections: readonly SectionId[] }[] = [
  { label: 'set.nav_player', sections: ['general', 'look', 'playback'] },
  { label: 'set.nav_media', sections: ['video', 'audio', 'subs'] },
  { label: 'set.nav_sources', sections: ['torrents', 'tv'] },
  { label: 'set.nav_more', sections: ['keys', 'history', 'about'] },
];

/** In the menu's own order. */
export const SECTIONS: readonly SectionId[] = SECTION_GROUPS.flatMap((g) => g.sections);

/** What a row may need to be on its page at all. */
export type Need = 'mac' | 'win' | 'space' | 'panel' | 'onboarding' | 'catalog' | 'handler';

export interface RowDef {
  id: MessageKey;
  section: SectionId;
  /// The heading over the row's card.
  group: MessageKey;
  /// Text the row is found by besides its label: hints, names of its values.
  also?: readonly MessageKey[];
  needs?: Need;
}

type Short = [id: MessageKey, also?: readonly MessageKey[], needs?: Need];

function card(section: SectionId, group: MessageKey, rows: readonly Short[]): RowDef[] {
  return rows.map(([id, also, needs]) => ({ id, section, group, also, needs }));
}

export const ROWS: readonly RowDef[] = [
  ...card('general', 'sec.interface', [['set.language']]),
  ...card('general', 'sec.window', [
    ['ctx.win_remember'],
    ['ctx.win_fit', ['set.win_fit_hint', 'ctx.win_fit_shape', 'ctx.win_fit_size']],
    ['ctx.win_ontop'],
    ['ctx.win_snap'],
    ['set.fs_mask', ['set.fs_mask_hint'], 'win'],
    ['set.fs_space', ['set.fs_space_hint'], 'space'],
  ]),
  ...card('general', 'sec.chrome', [
    ['set.autohide', ['set.autohide_hint']],
    ['set.hide_delay', ['set.hide_delay_hint']],
    ['set.fade', ['set.fade_hint', 'set.fade_off', 'set.fade_fast', 'set.fade_normal', 'set.fade_slow']],
    ['set.fade_mini', ['set.fade_mini_hint']],
    ['set.cursor_hide', ['set.cursor_hide_hint']],
    ['set.pause_shows_bar', ['set.pause_shows_bar_hint']],
    ['set.bar_on_open', ['set.bar_on_open_hint']],
  ]),
  ...card('general', 'sec.pointer', [
    ['set.video_click', ['set.video_click_hint', 'set.click_one', 'set.click_two', 'set.click_pause', 'set.click_fullscreen', 'set.click_none']],
    ['set.pinch', ['set.pinch_hint', 'set.pinch_resize', 'set.pinch_zoom'], 'mac'],
  ]),
  ...card('general', 'sec.files', [
    ['set.default_app', ['set.default_app_win_hint', 'ctx.make_default']],
    ['set.default_app_audio', ['set.default_app_audio_hint'], 'mac'],
    ['set.handler', ['set.handler_hint'], 'handler'],
  ]),
  ...card('general', 'sec.import_v1', [['set.import_v1', ['set.import_v1_hint', 'set.import_v1_open'], 'onboarding']]),

  ...card('look', 'sec.onboarding', [['set.onboarding_again', ['set.onboarding_again_hint'], 'onboarding']]),
  ...card('look', 'sec.look', [
    ['look.theme', ['look.style_glass', 'look.style_matte', 'look.style_minimal'], 'panel'],
    ['look.accent', ['accent.system', 'accent.own', 'accent.violet', 'accent.orange', 'accent.blue', 'accent.cyan', 'accent.emerald', 'accent.red', 'accent.fuchsia', 'accent.white'], 'panel'],
    ['look.bar', ['look.style_glass', 'look.style_matte', 'look.style_minimal'], 'panel'],
    ['look.preview', ['set.preview_place_hint'], 'panel'],
    ['look.preview_text', ['look.preview_text_stacked', 'look.preview_text_row'], 'panel'],
    ['look.drag_preview', [], 'panel'],
    ['look.transport', ['look.transport_centered', 'look.transport_left'], 'panel'],
    ['look.compact', [], 'panel'],
  ]),
  ...card('look', 'sec.look_seekbar', [
    ['set.seekbar_thickness', ['set.seekbar_thickness_hint']],
    ['set.time_left', ['set.time_left_hint']],
    ['set.precise_window', ['set.precise_window_hint', 'set.precise_start']],
    ['set.precise_mini', ['set.precise_mini_hint', 'set.precise_start']],
  ]),
  ...card('look', 'sec.look_type', [
    ['set.font', ['set.font_hint']],
    ['set.digits', ['set.digits_hint', 'set.digits_auto']],
  ]),
  ...card('look', 'sec.look_home', [
    ['set.home_layout', ['set.home_layout_hint', 'set.home_layout_center', 'set.home_layout_columns', 'set.home_layout_classic']],
  ]),

  ...card('playback', 'sec.seek', [
    ['set.seek_short'],
    ['set.seek_long'],
    ['set.wheel', ['set.wheel_volume', 'set.wheel_seek']],
    ['set.wheel_step', ['set.wheel_step_hint']],
    ['set.speed_wheel', ['set.speed_wheel_hint']],
    ['set.wheel_sens_y', ['set.wheel_sens_y_hint']],
    ['set.wheel_sens_x', ['set.wheel_sens_x_hint']],
    ['set.wheel_reverse_y', ['set.wheel_reverse_hint_mac', 'set.wheel_reverse_hint_win']],
    ['set.wheel_reverse_x'],
    ['set.thumb_exact', ['set.thumb_exact_hint']],
    ['set.thumb_wait', ['set.thumb_wait_hint']],
  ]),
  ...card('playback', 'sec.queue', [
    ['set.queue', ['set.queue_hint']],
    ['set.autoadvance', ['set.autoadvance_hint']],
    ['set.autoskip_intro', ['set.autoskip_intro_hint']],
  ]),

  ...card('video', 'sec.picture', [
    ['vset.hdr', ['vset.hdr_sdr', 'vset.hdr_auto']],
    ['vset.tonemap', ['vset.tonemap_hint']],
    ['vset.sdr_color', ['vset.sdr_color_hint'], 'mac'],
  ]),
  ...card('video', 'vset.adjust', [
    ['adj.brightness'],
    ['adj.contrast'],
    ['adj.saturation'],
    ['adj.gamma'],
    ['adj.hue'],
  ]),
  ...card('video', 'sec.decode', [
    ['vset.hwdec', ['vset.hwdec_auto', 'vset.hwdec_sw']],
    ['vset.fast_backstep', ['vset.fast_backstep_hint']],
  ]),
  ...card('video', 'sec.online', [['vset.quality', ['vset.quality_hint']]]),

  ...card('audio', 'sec.audio_out', [
    ['vset.device', ['vset.device_hint']],
    ['vset.spdif', ['vset.spdif_hint']],
  ]),
  ...card('audio', 'sec.audio_volume', [
    ['set.amplify', ['set.amplify_hint']],
    ['set.normalize', ['set.normalize_hint']],
    ['vset.replaygain', ['vset.replaygain_hint']],
  ]),
  ...card('audio', 'sec.audio_track', [['vset.alang', ['vset.lang_hint']]]),

  ...card('subs', 'sec.sub_choice', [
    ['vset.slang', ['vset.lang_hint']],
    ['vset.subs_matching', ['vset.subs_matching_hint', 'vset.subs_matching_forced']],
    ['vset.subs_default'],
  ]),
  ...card('subs', 'sec.sub_look', [
    ['vset.sub_scale'],
    ['vset.sub_pos', ['vset.sub_pos_hint']],
    ['vset.sub_border'],
    ['vset.sub_style', ['vset.sub_style_hint', 'vset.sub_style_outline', 'vset.sub_style_box']],
    ['vset.sub_text_opacity'],
    ['vset.sub_back_opacity', ['vset.sub_back_opacity_hint']],
    ['set.sub_lift', ['set.sub_lift_hint']],
  ]),
  ...card('subs', 'sec.sub_fonts', [
    ['vset.sub_font', ['vset.sub_font_hint']],
    ['vset.fonts', ['vset.fonts_hint', 'vset.font_add']],
  ]),

  ...card('torrents', 'sec.catalog', [
    ['catalog.setting', ['catalog.setting_hint']],
    ['catalog.tmdb_label', ['catalog.tmdb_hint'], 'catalog'],
    ['catalog.indexer_label', ['catalog.indexer_hint', 'catalog.indexer_key'], 'catalog'],
  ]),
  ...card('torrents', 'sec.network', [
    ['torrent.seed', ['torrent.seed_hint']],
    ['torrent.enc', ['torrent.enc_hint']],
    ['torrent.port', ['torrent.port_hint']],
    ['torrent.route', ['torrent.route_hint', 'torrent.route_direct']],
    ['torrent.vpn_ask_setting', ['torrent.vpn_ask_setting_hint']],
    ['torrent.proxy', ['torrent.proxy_hint']],
  ]),
  ...card('torrents', 'sec.storage', [
    ['torrent.dir', ['torrent.dir_hint']],
    ['torrent.cache_clear', ['torrent.cache_hint']],
  ]),

  ...card('tv', 'sec.cast', [
    ['cast.set_cache', ['cast.cache_hint', 'cast.cache_clear']],
    ['cast.set_convert_allowed', ['cast.convert_allowed_hint', 'cast.convert_allowed_forget']],
  ]),

  ...card('history', 'sec.history', [
    ['set.history', ['set.history_hint']],
    ['set.excluded', ['set.excluded_hint', 'set.excluded_add']],
    ['set.link_posters', ['set.link_posters_hint']],
    ['set.seen_limit', ['set.seen_limit_hint']],
  ]),
  ...card('history', 'sec.clear', [
    ['set.clear_recent', ['set.clear_recent_hint', 'set.clear_recent_btn']],
    ['set.clear', ['set.clear_hint', 'set.clear_btn']],
  ]),
  ...card('history', 'sec.together', [['sync.relay_label', ['sync.relay_hint']]]),

  ...card('about', 'sec.about', [
    ['set.update_check', ['set.update_check_btn']],
    ['set.update_auto', ['set.update_auto_hint']],
    ['lic.title', ['set.licenses_foot']],
  ]),
  ...card('about', 'sec.report', [
    ['report.verbose', ['report.verbose_hint']],
    ['report.row', ['report.foot']],
  ]),
];

/** A row with its words, in the language of the interface. */
export interface RowText {
  def: RowDef;
  label: string;
  section: string;
  group: string;
  also: string;
}

export function rowTexts(
  rows: readonly RowDef[],
  t: (key: MessageKey) => string,
  has: (need: Need) => boolean,
): RowText[] {
  return rows
    .filter((def) => !def.needs || has(def.needs))
    .map((def) => ({
      def,
      label: t(def.id),
      section: t(SECTION_LABEL[def.section]),
      group: t(def.group),
      also: (def.also ?? []).map(t).join(' '),
    }));
}

/// Case and the two letters Russian writes as one.
function fold(s: string): string {
  return s.toLowerCase().replaceAll('ё', 'е');
}

/// How well one word of the query is answered by a row: the label's beginning,
/// the beginning of a word in it, anywhere in it, the heading or the section's
/// name, the rest. 0 is not at all.
function score(row: RowText, word: string): number {
  const label = fold(row.label);
  if (label.startsWith(word)) return 5;
  if (label.split(/[\s«“"(/]+/).some((w) => w.startsWith(word))) return 4;
  if (label.includes(word)) return 3;
  if (fold(row.group).includes(word) || fold(row.section).includes(word)) return 2;
  return fold(row.also).includes(word) ? 1 : 0;
}

/**
 * The rows that answer a query, best first; rows that answer equally well stay
 * in the order of the pages. Every word of the query has to be in the row.
 */
export function searchRows(rows: readonly RowText[], query: string): RowText[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return rows
    .map((row) => {
      const scores = words.map((w) => score(row, w));
      return { row, total: scores.includes(0) ? 0 : scores.reduce((a, b) => a + b, 0) };
    })
    .filter((hit) => hit.total > 0)
    .sort((a, b) => b.total - a.total)
    .map((hit) => hit.row);
}
