/**
 * Precise seeking's settings (Settings → Appearance, the seekbar's card): a switch and a threshold for
 * the window and for the mini player. The pure part — the defaults, how a stored value is read — is
 * `precise-seek.ts`; here the keys, the state and the setters. Nothing but that module is imported, so
 * `seek.svelte.ts` reads it without a cycle.
 */

import {
  PRECISE_DEFAULTS,
  clampPreciseStart,
  loadPreciseOn,
  loadPreciseStart,
  type PrecisePlace,
  type PrecisePrefs,
} from './precise-seek';

const KEY_ON: Record<PrecisePlace, string> = {
  window: 'frameplayer.preciseSeek.window',
  mini: 'frameplayer.preciseSeek.mini',
};
const KEY_START: Record<PrecisePlace, string> = {
  window: 'frameplayer.preciseSeekStart.window',
  mini: 'frameplayer.preciseSeekStart.mini',
};

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // the choice simply will not survive a restart
  }
}

function loadPlace(place: PrecisePlace) {
  const def = PRECISE_DEFAULTS[place];
  return {
    on: loadPreciseOn(read(KEY_ON[place]), def.on),
    start: loadPreciseStart(read(KEY_START[place]), def.start),
  };
}

export const precisePrefs: PrecisePrefs = $state({
  window: loadPlace('window'),
  mini: loadPlace('mini'),
});

export function setPreciseOn(place: PrecisePlace, on: boolean) {
  precisePrefs[place].on = on;
  write(KEY_ON[place], on ? '1' : '0');
}

export function setPreciseStart(place: PrecisePlace, px: number) {
  const v = clampPreciseStart(px);
  precisePrefs[place].start = v;
  write(KEY_START[place], String(v));
}
