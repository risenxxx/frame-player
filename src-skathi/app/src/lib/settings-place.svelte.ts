/**
 * Where the settings are while they are open, and what the viewer left their window at.
 *
 * `settings-place.ts` is the arithmetic; this is its state. `overlays.svelte.ts` decides the place
 * as the settings open (`openSettings`, the one way in), `SettingsHost.svelte` draws it and reports
 * the window's size and key state here, and whoever must know that the settings are not a layer of
 * the player's window (the surface stack, the bars, `SettingsDialog`'s own layout) reads it.
 *
 * No imports of the page's other state: it is read from `overlays`, which everything imports.
 */

import { canHostWindow, forcedSettingsPlace, windowFrame } from '$host/settings-window';

import { parseSaved, type Rect, type SettingsPlace } from './settings-place';

/** A viewer's (or a tester's) own choice: `sheet` or `window`, with no control in the settings. */
const PLACE_KEY = 'fp.settingsPlace';
/** The window's content rectangle by display (`displayKey`). */
const GEOMETRY_KEY = 'fp.settingsWindow';

class SettingsAt {
  /** The place of this opening. Written by `openSettings`; means nothing while they are closed. */
  place = $state<SettingsPlace>('sheet');
  /** The width of the settings' own window, CSS px; null while they are the sheet. `innerWidth` is
   *  the player's whichever window asks, so a layout that depends on the width reads this. */
  width = $state<number | null>(null);
  /** The settings' window is the one with the keyboard. */
  key = $state(false);
  /** Counts the requests to open: one made while the settings are open brings their window to the
   *  front and leads to the section it names. */
  asked = $state(0);
  /** The root of the settings' window, while it is open. */
  root: HTMLElement | null = null;
  /** The content's rectangle last asked of the window, for the driver's `state` line. */
  askedBounds: Rect | null = null;
  /** The window could not be opened in this run: the sheet from then on. */
  failed = false;
  /** The section the settings show, as `SettingsDialog` last said: where the sheet opens when the
   *  settings leave their window for it (`SettingsHost`, fullscreen on macOS). */
  section: string | null = null;
  /** What the open dialogs show besides the section, as they last said: the settings' search and
   *  page scroll (`SettingsDialog`), the notices' search and open notice (`LicensesDialog`). */
  shows: Shown = { query: '', scroll: 0, noticesQuery: '', notice: null };
  /** Set as the settings leave their window for the sheet (`SettingsHost`), which makes new dialogs:
   *  what they start from. Each takes its own part once, so a later opening starts afresh. */
  carry: Partial<Shown> | null = null;
  /** The settings were asked for while the player was in the Dock (macOS), and the player is coming
   *  back for them (`openSettings`): their window, hidden meanwhile, takes the keyboard as it shows. */
  bringing = false;
}

interface Shown {
  query: string;
  scroll: number;
  noticesQuery: string;
  notice: string | null;
}

/** The part of a carried state that `keys` name, taken out of it: null when nothing is carried. */
export function takeCarried<K extends keyof Shown>(...keys: K[]): Pick<Shown, K> | null {
  const c = settingsAt.carry;
  if (!c || !keys.every((k) => k in c)) return null;
  const part = {} as Pick<Shown, K>;
  for (const k of keys) {
    part[k] = c[k] as Shown[K];
    delete c[k];
  }
  if (Object.keys(c).length === 0) settingsAt.carry = null;
  return part;
}

export const settingsAt = new SettingsAt();

/** A request to open: its place, when it is the one that opens them, and its count. */
export function requested(place: SettingsPlace | null): void {
  if (place) settingsAt.place = place;
  settingsAt.asked++;
}

/** What the settings' window says of itself; `null` for the width when it is gone. */
export function windowReports(now: { width?: number | null; key?: boolean; root?: HTMLElement | null }): void {
  if (now.width !== undefined) settingsAt.width = now.width;
  if (now.key !== undefined) settingsAt.key = now.key;
  if (now.root !== undefined) settingsAt.root = now.root;
}

/** The window did not come: this opening and the later ones are the sheet. */
export function windowFailed(): void {
  settingsAt.failed = true;
  settingsAt.place = 'sheet';
  windowReports({ width: null, key: false, root: null });
}

/** What forces the place: a run's switch first, then the stored key. */
export function forcedPlace(): SettingsPlace | null {
  const run = forcedSettingsPlace();
  if (run) return run;
  try {
    const v = localStorage.getItem(PLACE_KEY);
    return v === 'sheet' || v === 'window' ? v : null;
  } catch {
    return null;
  }
}

/** Whether a window can be opened for the settings at all. */
export function canWindow(): boolean {
  return !settingsAt.failed && canHostWindow();
}

/**
 * The settings' window has the keyboard right now, asked of the system and not of an event: the
 * player's `blur` and the settings window's `focus` are two events of one change, in no promised
 * order, and a `blur` handler that must know where the keyboard went asks here.
 */
export function settingsHaveKey(): boolean {
  if (!settingsAt.root) return false;
  return windowFrame(settingsAt.root)?.key ?? settingsAt.key;
}

export function savedGeometry(display: string): Rect | null {
  try {
    const all = JSON.parse(localStorage.getItem(GEOMETRY_KEY) ?? '{}') as Record<string, unknown>;
    return parseSaved(all[display]);
  } catch {
    return null;
  }
}

export function saveGeometry(display: string, rect: Rect): void {
  try {
    const raw = JSON.parse(localStorage.getItem(GEOMETRY_KEY) ?? '{}') as unknown;
    const all = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    all[display] = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
    localStorage.setItem(GEOMETRY_KEY, JSON.stringify(all));
  } catch {
    /* storage refused: the window opens at its default place next time */
  }
}
