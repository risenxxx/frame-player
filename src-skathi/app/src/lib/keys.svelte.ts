/**
 * Player key bindings — the one place that knows what they are.
 *
 * Bindings stay on `e.code`, the *physical* key, so they work in any keyboard
 * layout; that rule predates this module and the editor must not weaken it.
 * What changes is that the code is no longer written into a `switch`: an action
 * is a row in `ACTIONS`, its chord is looked up here, and everything that
 * *displays* a hotkey reads the same table instead of spelling the key out in
 * markup. There were twenty-two places doing the latter — twelve in markup and
 * eight with the key baked into a translated sentence.
 *
 * Three properties moved here with it, because all three used to be lists of
 * key codes and none of them is a property of a *key* once the user can move it:
 *
 *   - `noRepeat` — a held key must not re-fire a toggle. Seeks, volume and the
 *     delay nudges deliberately do repeat, which is why this is per action and
 *     not a blanket rule.
 *   - `quiet` — the action raises a popup of its own, so lighting up the whole
 *     OSC on top of it is noise.
 *   - the default chord, which differs per platform for two families: chapter
 *     navigation (plain Ctrl+arrow is Mission Control on macOS and never
 *     reaches the webview) and the two Ctrl/Cmd actions.
 *
 * **Modifier overloads are separate actions, not one action reading a flag.**
 * `KeyS` used to be `saveScreenshot(e.shiftKey)` and `ArrowRight` used to be
 * three different things depending on modifiers. Under an editor that is
 * unanswerable — "rebind screenshot" would have to mean rebinding a key *and* a
 * modifier convention — so each ended up a row of its own. That is also what
 * makes conflict detection possible at all.
 *
 * **Labels are US-QWERTY and identical on both platforms.** `e.code` names a
 * physical key and the badge names it back; `navigator.keyboard.getLayoutMap()`
 * would give the active layout's label (Я for `KeyZ` on ЙЦУКЕН) but it is a
 * Blink API with no WebKit implementation, so using it would make the same
 * build show different badges on Windows and macOS. mpv, IINA and VLC all print
 * the US name for the same reason.
 */

import { t, type MessageKey } from './i18n.svelte';
import { IS_MAC } from './platform';
import { seekSteps } from './seek-steps.svelte';

export type ActionId =
  | 'pause'
  | 'seek_back'
  | 'seek_fwd'
  | 'seek_back_precise'
  | 'seek_fwd_precise'
  | 'seek_back_10'
  | 'seek_fwd_10'
  | 'seek_start'
  | 'seek_end'
  | 'frame_prev'
  | 'frame_next'
  | 'chapter_prev'
  | 'chapter_next'
  | 'playlist_prev'
  | 'playlist_next'
  | 'speed_down'
  | 'speed_up'
  | 'speed_reset'
  | 'loop'
  | 'ab_loop'
  | 'ab_clear'
  | 'volume_up'
  | 'volume_down'
  | 'mute'
  | 'normalize'
  | 'audio_delay_down'
  | 'audio_delay_up'
  | 'sub_delay_down'
  | 'sub_delay_up'
  | 'subs_toggle'
  | 'subs_next'
  | 'subs_prev'
  | 'subs2_toggle'
  | 'sub_scale_up'
  | 'sub_scale_down'
  | 'fullscreen'
  | 'mini'
  | 'info'
  | 'show_time'
  | 'open_settings'
  | 'reset_zoom'
  | 'win_fit'
  | 'picture_menu'
  | 'brightness_down'
  | 'brightness_up'
  | 'contrast_down'
  | 'contrast_up'
  | 'saturation_down'
  | 'saturation_up'
  | 'gamma_down'
  | 'gamma_up'
  | 'hue_down'
  | 'hue_up'
  | 'adjust_reset'
  | 'upscale_cycle'
  | 'open_file'
  | 'back_to_start'
  | 'quit'
  | 'open_link'
  | 'screenshot'
  | 'screenshot_subs'
  | 'copy_frame'
  | 'trash_file';

export type ActionGroup = 'playback' | 'seek' | 'audio' | 'subs' | 'view' | 'picture' | 'file';

export interface ActionDef {
  id: ActionId;
  group: ActionGroup;
  /** Default chords. More than one only where a second is idiomatic (J/K/L). */
  def: string[];
  /** Replaces `def` entirely on macOS, where a modifier is unavailable. */
  defMac?: string[];
  /** Holding the key must not re-fire this. */
  noRepeat?: boolean;
  /** Raises a popup of its own — do not also wake the OSC. */
  quiet?: boolean;
  /**
   * Accelerator the macOS menu bar provides for this action. Not a binding of
   * ours and not editable here: the system swallows it before the webview sees
   * it, and `macos_menu.rs` is where it is declared. Listed so the editor does
   * not look as though it is missing something the menu plainly does.
   */
  menuMac?: string;
  /**
   * A line the editor prints under the row — for the one action whose cost has
   * to be read before a key is given to it.
   */
  note?: MessageKey;
}

/**
 * Order is the order of the editor, and it is also the tie-break when two
 * actions somehow claim one chord — `assign()` prevents that, but a hand-edited
 * localStorage entry can still produce it and the dispatcher must be
 * deterministic rather than dependent on object key order.
 */
export const ACTIONS: ActionDef[] = [
  // Playback
  { id: 'pause', group: 'playback', def: ['Space', 'KeyK'], noRepeat: true },
  { id: 'speed_down', group: 'playback', def: ['BracketLeft'] },
  { id: 'speed_up', group: 'playback', def: ['BracketRight'] },
  // VLC's key for it, and free: Ctrl+= is the audio delay, not this.
  { id: 'speed_reset', group: 'playback', def: ['Equal'], noRepeat: true },
  { id: 'loop', group: 'playback', def: ['shift+KeyL'], noRepeat: true, quiet: true },
  { id: 'ab_loop', group: 'playback', def: ['KeyA'], noRepeat: true },
  { id: 'ab_clear', group: 'playback', def: ['shift+KeyA'], noRepeat: true },
  { id: 'playlist_prev', group: 'playback', def: ['PageUp'], noRepeat: true },
  { id: 'playlist_next', group: 'playback', def: ['PageDown'], noRepeat: true },

  // Seeking
  { id: 'seek_back', group: 'seek', def: ['ArrowLeft'], quiet: true },
  { id: 'seek_fwd', group: 'seek', def: ['ArrowRight'], quiet: true },
  { id: 'seek_back_precise', group: 'seek', def: ['shift+ArrowLeft'], quiet: true },
  { id: 'seek_fwd_precise', group: 'seek', def: ['shift+ArrowRight'], quiet: true },
  { id: 'seek_back_10', group: 'seek', def: ['KeyJ'], quiet: true },
  { id: 'seek_fwd_10', group: 'seek', def: ['KeyL'], quiet: true },
  { id: 'seek_start', group: 'seek', def: ['Home'], quiet: true },
  { id: 'seek_end', group: 'seek', def: ['End'], quiet: true },
  { id: 'frame_prev', group: 'seek', def: ['Comma'], quiet: true },
  { id: 'frame_next', group: 'seek', def: ['Period'], quiet: true },
  {
    id: 'chapter_prev',
    group: 'seek',
    def: ['ctrl+ArrowLeft'],
    defMac: ['ctrl+meta+ArrowLeft'],
    noRepeat: true,
    quiet: true,
  },
  {
    id: 'chapter_next',
    group: 'seek',
    def: ['ctrl+ArrowRight'],
    defMac: ['ctrl+meta+ArrowRight'],
    noRepeat: true,
    quiet: true,
  },

  // Audio
  { id: 'volume_up', group: 'audio', def: ['ArrowUp'], quiet: true },
  { id: 'volume_down', group: 'audio', def: ['ArrowDown'], quiet: true },
  { id: 'mute', group: 'audio', def: ['KeyM'], noRepeat: true },
  // Raises its own OSD, which says which way it went.
  { id: 'normalize', group: 'audio', def: ['KeyN'], noRepeat: true, quiet: true },
  { id: 'audio_delay_down', group: 'audio', def: ['ctrl+Minus'], quiet: true },
  { id: 'audio_delay_up', group: 'audio', def: ['ctrl+Equal'], quiet: true },

  // Subtitles
  { id: 'sub_delay_down', group: 'subs', def: ['KeyZ'], quiet: true },
  { id: 'sub_delay_up', group: 'subs', def: ['shift+KeyZ'], quiet: true },
  // V and Shift+V as in VLC: on/off, and round the tracks with "off" as one
  // step. Previous and the size are unbound — there to be given a key.
  { id: 'subs_toggle', group: 'subs', def: ['KeyV'], noRepeat: true, quiet: true },
  { id: 'subs_next', group: 'subs', def: ['shift+KeyV'], quiet: true },
  { id: 'subs_prev', group: 'subs', def: [], quiet: true },
  // The second line hidden without forgetting its track — for a stretch of
  // listening without the crib. Alt+V beside V, because it is V's companion.
  { id: 'subs2_toggle', group: 'subs', def: ['alt+KeyV'], noRepeat: true, quiet: true },
  { id: 'sub_scale_up', group: 'subs', def: [], quiet: true },
  { id: 'sub_scale_down', group: 'subs', def: [], quiet: true },

  // View
  { id: 'fullscreen', group: 'view', def: ['KeyF'], noRepeat: true, menuMac: 'ctrl+meta+KeyF' },
  { id: 'mini', group: 'view', def: ['KeyP'], noRepeat: true, menuMac: 'shift+meta+KeyM' },
  { id: 'info', group: 'view', def: ['KeyI'], noRepeat: true, menuMac: 'meta+KeyI' },
  // The position and what is left, in real time at the current speed. T as in
  // VLC; `quiet` because it is a popup of its own.
  { id: 'show_time', group: 'view', def: ['KeyT'], noRepeat: true, quiet: true },
  { id: 'open_settings', group: 'view', def: ['ctrl+Comma'], defMac: [], noRepeat: true, menuMac: 'meta+Comma' },
  { id: 'reset_zoom', group: 'view', def: ['ctrl+Digit0'], quiet: true },
  // The window keeps the video's shape, on or off (V2-20). Unbound: the
  // context menu has it beside the aspect rows; a key is for who wants one.
  // `quiet`: the OSD says which way it went.
  { id: 'win_fit', group: 'view', def: [], noRepeat: true, quiet: true },
  // The picture panel is the only one with a default key: the ten steps below
  // are for somebody who adjusts often enough to want them, and mpv's own keys
  // for them (1–8) are the digit jumps here.
  { id: 'picture_menu', group: 'picture', def: ['KeyC'], noRepeat: true },
  { id: 'brightness_down', group: 'picture', def: [], quiet: true },
  { id: 'brightness_up', group: 'picture', def: [], quiet: true },
  { id: 'contrast_down', group: 'picture', def: [], quiet: true },
  { id: 'contrast_up', group: 'picture', def: [], quiet: true },
  { id: 'saturation_down', group: 'picture', def: [], quiet: true },
  { id: 'saturation_up', group: 'picture', def: [], quiet: true },
  { id: 'gamma_down', group: 'picture', def: [], quiet: true },
  { id: 'gamma_up', group: 'picture', def: [], quiet: true },
  { id: 'hue_down', group: 'picture', def: [], quiet: true },
  { id: 'hue_up', group: 'picture', def: [], quiet: true },
  { id: 'adjust_reset', group: 'picture', def: [], noRepeat: true, quiet: true },
  { id: 'upscale_cycle', group: 'picture', def: [], noRepeat: true, quiet: true },

  // File and frames
  { id: 'open_file', group: 'file', def: ['KeyO'], noRepeat: true, menuMac: 'meta+KeyO' },
  // Closing the file is Ctrl+W on Windows, as a tab is; on macOS ⌘W is the
  // menu's Close Window, so nothing is taken from it by default.
  { id: 'back_to_start', group: 'file', def: ['ctrl+KeyW'], defMac: [], noRepeat: true },
  { id: 'quit', group: 'file', def: ['ctrl+KeyQ'], defMac: [], noRepeat: true, menuMac: 'meta+KeyQ' },
  {
    id: 'open_link',
    group: 'file',
    def: ['ctrl+KeyL'],
    // ⌘L is the menu accelerator, so on macOS the menu delivers this and the
    // frontend binding never fires — which is why the default *is* ⌘L there:
    // the hint then reads what actually works, and Ctrl+L on a Mac is a
    // combination nobody reaches for while the item sits in the File menu.
    defMac: ['meta+KeyL'],
    quiet: true,
  },
  { id: 'screenshot', group: 'file', def: ['KeyS'], noRepeat: true },
  { id: 'screenshot_subs', group: 'file', def: ['shift+KeyS'], noRepeat: true },
  // ⌘C is deliberately absent from the Edit menu (it is this player's copy-frame
  // key, and a menu item would swallow it), so it is ours to bind on macOS.
  { id: 'copy_frame', group: 'file', def: ['ctrl+KeyC'], defMac: ['meta+KeyC'], noRepeat: true },
  // **Unbound by default, and that is the design.** A key that removes the
  // file on screen is one nobody should find by accident: a stray press costs a
  // trip to the Trash at best, and the viewer who wants it binds it once. It is
  // also not `quiet` — the OSD it raises names the file, and that popup is the
  // only receipt of what just left the disk.
  {
    id: 'trash_file',
    group: 'file',
    def: [],
    noRepeat: true,
    note: IS_MAC ? 'keys.trash_file_note_mac' : 'keys.trash_file_note_win',
  },
];

export const GROUP_ORDER: ActionGroup[] = ['playback', 'seek', 'audio', 'subs', 'view', 'picture', 'file'];

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

/** Default chords for this platform. */
function defaultChords(def: ActionDef): string[] {
  return IS_MAC && def.defMac ? def.defMac : def.def;
}

// ---------------------------------------------------------------------------
// Chords
// ---------------------------------------------------------------------------

/**
 * A chord is `ctrl+alt+shift+meta+<code>` with the modifiers in that fixed
 * order and only the ones held. The order is canonical rather than the order
 * they were pressed in, so the string can be compared and used as a map key.
 */
export function chordOf(e: KeyboardEvent): string {
  let mods = '';
  if (e.ctrlKey) mods += 'ctrl+';
  if (e.altKey) mods += 'alt+';
  if (e.shiftKey) mods += 'shift+';
  if (e.metaKey) mods += 'meta+';
  return mods + e.code;
}

/** The physical key of a chord, without its modifiers. */
export function codeOf(chord: string): string {
  return chord.slice(chord.lastIndexOf('+') + 1);
}

/** Pressing a modifier on its own is not a chord — the recorder waits. */
export function isModifierCode(code: string): boolean {
  return (
    code === 'ShiftLeft' ||
    code === 'ShiftRight' ||
    code === 'ControlLeft' ||
    code === 'ControlRight' ||
    code === 'AltLeft' ||
    code === 'AltRight' ||
    code === 'MetaLeft' ||
    code === 'MetaRight' ||
    code === 'CapsLock'
  );
}

/**
 * US-QWERTY labels for the keys that are not simply their own letter. Anything
 * absent falls through to the code with its `Key`/`Digit` prefix removed, which
 * covers A–Z and 0–9 exactly.
 */
const LABELS: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  IntlBackslash: '\\',
  IntlRo: '\\',
  IntlYen: '¥',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num −',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
  NumpadEnter: IS_MAC ? '⌤' : 'Num Enter',
};

/** Keys Apple prints as a glyph and Windows prints as a word. */
const PLATFORM_LABELS: Record<string, [mac: string, win: string]> = {
  Enter: ['⏎', 'Enter'],
  Escape: ['⎋', 'Esc'],
  Backspace: ['⌫', 'Backspace'],
  Delete: ['⌦', 'Del'],
  Tab: ['⇥', 'Tab'],
  Home: ['↖', 'Home'],
  End: ['↘', 'End'],
  PageUp: ['⇞', 'PgUp'],
  PageDown: ['⇟', 'PgDn'],
};

/** Label of one physical key. `Space` is the only one worth translating. */
export function keyLabel(code: string): string {
  if (code === 'Space') return t('key.space');
  const platform = PLATFORM_LABELS[code];
  if (platform) return IS_MAC ? platform[0] : platform[1];
  const label = LABELS[code];
  if (label) return label;
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

/**
 * A chord as the user reads it: Apple's own modifier glyphs in Apple's own
 * order (⌃⌥⇧⌘) and no separator on macOS, spelled-out and `+`-joined elsewhere.
 */
export function chordLabel(chord: string): string {
  const code = codeOf(chord);
  const has = (m: string) => chord.includes(`${m}+`);
  if (IS_MAC) {
    let out = '';
    if (has('ctrl')) out += '⌃';
    if (has('alt')) out += '⌥';
    if (has('shift')) out += '⇧';
    if (has('meta')) out += '⌘';
    return out + keyLabel(code);
  }
  const parts: string[] = [];
  if (has('ctrl')) parts.push('Ctrl');
  if (has('alt')) parts.push('Alt');
  if (has('shift')) parts.push('Shift');
  if (has('meta')) parts.push('Win');
  parts.push(keyLabel(code));
  return parts.join('+');
}

// ---------------------------------------------------------------------------
// What the editor may not take
// ---------------------------------------------------------------------------

/**
 * Accelerators the macOS menu bar owns, from `macos_menu.rs` plus AppKit's own
 * predefined items. The system swallows every one of these before the webview
 * sees a keydown, so binding one here would produce a shortcut that silently
 * never fires — the single trap most likely to make this feature look broken.
 * Keep in sync with `macos_menu::build`.
 */
const MAC_MENU_ACCELERATORS = new Set([
  'meta+Comma',
  'meta+KeyH',
  'alt+meta+KeyH',
  'meta+KeyQ',
  'meta+KeyO',
  'meta+KeyL',
  'meta+KeyI',
  'meta+KeyW',
  'meta+KeyM',
  'meta+KeyZ',
  'shift+meta+KeyZ',
  'meta+KeyX',
  'meta+KeyV',
  'meta+KeyA',
  'ctrl+meta+KeyF',
  'shift+meta+KeyM',
  'meta+Digit1',
  'meta+Digit2',
  'meta+Digit3',
]);

export function isMenuAccelerator(chord: string): boolean {
  return IS_MAC && MAC_MENU_ACCELERATORS.has(chord);
}

/**
 * Chords the player answers on its own terms and will not hand over.
 *
 *   - `digits` — a bare 0–9 jumps to that tenth of the file. Ten keys for one
 *     parameterised action; exposing them as ten rows would say nothing, and
 *     letting one be taken would silently punch a hole in the family.
 *   - `contextual` — Escape unwinds whichever dialog is open and Enter takes
 *     whatever the player is currently offering. Neither is a player action, so
 *     neither has a row to rebind.
 *   - `menu` — see `MAC_MENU_ACCELERATORS`.
 */
export type ReservedReason = 'digits' | 'contextual' | 'menu';

export function reservedReason(chord: string): ReservedReason | null {
  const code = codeOf(chord);
  if (chord === code && /^Digit[0-9]$/.test(code)) return 'digits';
  if (chord === code && (code === 'Escape' || code === 'Enter' || code === 'NumpadEnter'))
    return 'contextual';
  if (code === 'Tab') return 'contextual';
  if (isMenuAccelerator(chord)) return 'menu';
  return null;
}

/** True for the bare digits the player keeps for percentage jumps. */
export function isDigitJump(e: KeyboardEvent): boolean {
  return (
    !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && /^Digit[0-9]$/.test(e.code)
  );
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'frameplayer.keys';

/**
 * Only what the user changed, never the whole table. A full snapshot would
 * freeze this build's defaults into every profile, so a default corrected in a
 * later version would reach nobody who had ever opened the editor. Same shape
 * as `frameplayer.loop` and `frameplayer.normalize`: state that is ours, written
 * and never read back from anywhere else.
 */
type Overrides = Partial<Record<ActionId, string[]>>;

function load(): Overrides {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Overrides = {};
    for (const [id, chords] of Object.entries(parsed as Record<string, unknown>)) {
      if (!BY_ID.has(id as ActionId)) continue;
      if (!Array.isArray(chords)) continue;
      // Deduplicated, not merely filtered: the editor keys its chord badges by
      // the chord string, and Svelte throws on a duplicate key — so one
      // hand-edited `["KeyF","KeyF"]` would take the whole panel down rather
      // than render a repeated badge.
      const clean = new Set(
        chords.filter((c): c is string => typeof c === 'string' && c.length > 0),
      );
      out[id as ActionId] = [...clean];
    }
    return out;
  } catch {
    return {};
  }
}

class KeyBindings {
  overrides = $state<Overrides>(load());

  /**
   * chord → action, built once per change rather than per keypress. Table order
   * wins a duplicate, which `assign()` makes unreachable but a hand-edited
   * store does not.
   */
  map = $derived.by(() => {
    const out = new Map<string, ActionId>();
    for (const def of ACTIONS) {
      for (const chord of this.overrides[def.id] ?? defaultChords(def)) {
        if (!out.has(chord)) out.set(chord, def.id);
      }
    }
    return out;
  });
}

const state = new KeyBindings();

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.overrides));
  } catch {
    // not critical: the bindings simply will not survive a restart
  }
}

/** Chords currently bound to an action. */
export function chordsOf(id: ActionId): string[] {
  const def = BY_ID.get(id);
  if (!def) return [];
  return state.overrides[id] ?? defaultChords(def);
}

/** True when this action no longer carries its shipped default. */
export function isCustom(id: ActionId): boolean {
  return id in state.overrides;
}

/** Which action a chord runs, if any. */
export function actionFor(chord: string): ActionDef | null {
  const id = state.map.get(chord);
  return id ? (BY_ID.get(id) ?? null) : null;
}

/** Which action holds this chord — for the editor's conflict line. */
export function holderOf(chord: string): ActionId | null {
  return state.map.get(chord) ?? null;
}

/**
 * Typed rather than cast on purpose: `keys.${ActionId}` is a union of 37
 * literals, so this only compiles while the dictionary names every action. A
 * cast here would have turned a missing translation into an `undefined` in the
 * middle of the panel, found by looking at it.
 */
export function actionLabel(id: ActionId): string {
  // The one label that names a place the platform names differently: the
  // Trash is the Recycle Bin on Windows.
  if (id === 'trash_file' && !IS_MAC) return t('keys.trash_file_win');
  // The two seek pairs jump as far as the settings say, and the label has to
  // say the same thing.
  if (id === 'seek_back' || id === 'seek_fwd') return t(`keys.${id}`, { s: seekSteps.short });
  if (id === 'seek_back_10' || id === 'seek_fwd_10') return t(`keys.${id}`, { s: seekSteps.long });
  const key: MessageKey = `keys.${id}`;
  return t(key);
}

/**
 * Whether a row of the editor answers the search field: by its name, by its
 * group's name ("playback" lists the whole group) or by a key it is on ("["
 * finds the speed). Case does not matter; an empty query matches everything.
 */
export function actionMatches(id: ActionId, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const def = BY_ID.get(id);
  if (!def) return false;
  if (actionLabel(id).toLowerCase().includes(q)) return true;
  if (t(`kgroup.${def.group}`).toLowerCase().includes(q)) return true;
  const chords = [...chordsOf(id), ...(IS_MAC && def.menuMac ? [def.menuMac] : [])];
  return chords.some((c) => chordLabel(c).toLowerCase().includes(q));
}

/**
 * Give a chord to an action, taking it off whoever had it. Returns the action
 * it was taken from so the editor can say so: a silently stolen binding is how
 * a rebind ends up looking like two features breaking at once.
 */
export function assign(id: ActionId, chord: string): ActionId | null {
  const previous = state.map.get(chord) ?? null;
  const next: Overrides = { ...state.overrides };
  // Strip the chord from every other action, not merely from the one `map`
  // named. Two actions can only end up holding one chord through a hand-edited
  // store, and then `map` reports the table-order winner — taking it off only
  // that one leaves the loser's row still showing a chord it does not answer,
  // which is precisely what an editor exists to make impossible.
  for (const def of ACTIONS) {
    if (def.id === id) continue;
    const held = chordsOf(def.id);
    if (held.includes(chord)) next[def.id] = held.filter((c) => c !== chord);
  }
  const own = chordsOf(id);
  next[id] = own.includes(chord) ? own : [...own, chord];
  state.overrides = next;
  persist();
  return previous === id ? null : previous;
}

export function unassign(id: ActionId, chord: string) {
  state.overrides = { ...state.overrides, [id]: chordsOf(id).filter((c) => c !== chord) };
  persist();
}

/** Back to this build's default for one action. */
export function resetAction(id: ActionId) {
  const next: Overrides = { ...state.overrides };
  delete next[id];
  state.overrides = next;
  persist();
}

export function resetAll() {
  state.overrides = {};
  persist();
}

/** Whether anything at all has been changed — gates the reset button. */
export function hasCustomBindings(): boolean {
  return Object.keys(state.overrides).length > 0;
}

/**
 * The hotkey to advertise for an action: its first chord, or nothing at all.
 *
 * Callers put it in a tooltip or a menu hint, so an unbound action has to yield
 * an empty string rather than a placeholder — a menu row reading "Полный экран
 * —" is worse than one reading nothing.
 */
export function hint(id: ActionId): string {
  const [first] = chordsOf(id);
  return first ? chordLabel(first) : '';
}

/**
 * Two opposite actions as one badge — `⌃⌘←/→` rather than `⌃⌘← / ⌃⌘→`, which is
 * how the chapter and other paired hints have always read. Collapses only while
 * the two chords share their modifiers; rebind one of them apart from the other
 * and it falls back to spelling both out, because a shared prefix that is no
 * longer shared would print a key combination that does not exist.
 */
export function hintPair(a: ActionId, b: ActionId): string {
  const [first] = chordsOf(a);
  const [second] = chordsOf(b);
  if (!first || !second) return hint(a) || hint(b);
  const modsA = first.slice(0, first.lastIndexOf('+') + 1);
  const modsB = second.slice(0, second.lastIndexOf('+') + 1);
  if (modsA !== modsB) return `${chordLabel(first)} / ${chordLabel(second)}`;
  return `${chordLabel(first)}/${keyLabel(codeOf(second))}`;
}

/**
 * A label with its current hotkey after it, for tooltips.
 *
 * An unbound action yields the bare label: "Полный экран ()" is worse than a
 * tooltip that simply says what the button does, and every action here can be
 * unbound now.
 */
export function withKey(label: string, id: ActionId): string {
  const key = hint(id);
  return key ? t('osc.with_key', { label, key }) : label;
}
