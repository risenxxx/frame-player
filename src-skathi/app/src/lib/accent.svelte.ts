/**
 * The accent in force: the viewer's choice, the system's colour, and the tokens written over the
 * sheet's on the root element (the rules and the colours are `accent.ts`, pure and tested).
 *
 * Written by a call and not by an effect: `shell/look.ts` applies the stored choice before the page
 * is mounted, so the first frame is already in it, and a choice changes every window of the player in
 * the same frame, since each reads the tokens from the one root.
 */

import { systemAccent, systemAccentChanged } from '$host/system';

import { ACCENT_KEY, ACCENTS, DEFAULT_ACCENT, WHITE, accentFor, parsePick, systemColor, tokens, type Accent, type AccentChoice, type AccentPick } from './accent';

function stored(): AccentPick {
  try {
    return parsePick(localStorage.getItem(ACCENT_KEY));
  } catch {
    return parsePick(null);
  }
}

class AccentState {
  pick = $state<AccentPick>(stored());
  /// What the system says, or null where it says nothing: the choice is not offered there.
  system = $state<string | null>(null);
  /// The colours in force.
  colors = $derived<Accent>(accentFor(this.pick, this.system));
}

export const accent = new AccentState();

/// What is on the root now: nothing is written for a colour that is there already.
let written = ACCENTS[DEFAULT_ACCENT];

function apply() {
  const next = accent.colors;
  if (next === written) return;
  written = next;
  const root = document.documentElement.style;
  for (const [name, value] of Object.entries(tokens(next))) root.setProperty(name, value);
  // Where the accent is no colour, "on" has to be said by something else (Controls.svelte).
  document.documentElement.toggleAttribute('data-accent-white', next === WHITE);
}

function store() {
  try {
    localStorage.setItem(ACCENT_KEY, JSON.stringify(accent.pick));
  } catch {
    // the choice simply will not survive a restart
  }
}

function set(pick: AccentPick) {
  accent.pick = pick;
  apply();
  store();
}

export function chooseAccent(choice: AccentChoice) {
  set({ ...accent.pick, choice });
}

/** The viewer's own colour, chosen by moving either slider. */
export function setOwnAccent(own: { hue?: number; level?: number }) {
  set({ choice: 'own', hue: own.hue ?? accent.pick.hue, level: own.level ?? accent.pick.level });
}

/** The system's colour, as the host says it (at start, and when it changes). */
export function setSystemAccent(color: unknown) {
  const next = systemColor(color);
  // A host that answers once and then something unreadable keeps the colour it had.
  if (!next && accent.system) return;
  accent.system = next;
  apply();
}

/** Before the first paint: the stored choice, with the system's colour if that is what was chosen. */
export function startAccent() {
  setSystemAccent(systemAccent());
  systemAccentChanged.on(setSystemAccent);
  apply();
}
