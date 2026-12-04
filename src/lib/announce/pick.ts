/**
 * Which entry each surface shows right now — pure, so the rules are tested
 * rather than remembered.
 *
 * The feed says whom and how; this says *when*, from what the player is doing.
 * The never-conditions come first and hold for every surface: the first start
 * of the app, fullscreen, the mini player, casting, a watch-together room.
 * Then each surface has its own: the title-bar button stays as the quiet way
 * back even after a dismissal; the start-screen badge and the automatic
 * notification go for good once dismissed; the automatic one shows `times`
 * times in all, once per launch at most, and only over the start screen — a
 * launch with a file defers it there rather than putting it over the film.
 */
import type { Entry } from './feed';

/** What the player remembers about entries it has shown. Device-local. */
export interface Memory {
  /** How many times the automatic surface has shown, per entry id. */
  shown: Record<string, number>;
  /** Entries the viewer closed for good. */
  dismissed: string[];
}

/** What the player is doing. */
export interface Moment {
  firstStart: boolean;
  fullscreen: boolean;
  mini: boolean;
  casting: boolean;
  inRoom: boolean;
  /** The start screen is what is on screen. */
  startScreen: boolean;
  /** A dialog, a menu or the catalog is over the window. */
  covered: boolean;
}

/** No announcement surface at all. */
export function quiet(m: Moment): boolean {
  return m.firstStart || m.fullscreen || m.mini || m.casting || m.inRoom;
}

/** The title-bar button: the highest-priority entry that asks for one. */
export function forTitlebar(entries: Entry[], m: Moment): Entry | null {
  if (quiet(m)) return null;
  return entries.find((e) => e.show.titlebar) ?? null;
}

/** The badge over the name on the start screen. */
export function forStart(entries: Entry[], memory: Memory, m: Moment): Entry | null {
  if (quiet(m)) return null;
  return entries.find((e) => e.show.start && !memory.dismissed.includes(e.id)) ?? null;
}

export type Trigger = 'launch' | 'after-update' | 'start-screen';

/**
 * The automatic surface, for the moment the player has just reached. `launch`
 * and `after-update` are answered at the first start screen of a launch
 * (deferred there when the launch opened a file); `start-screen` at any.
 * `already` holds the ids shown in this launch.
 */
export function forAuto(
  entries: Entry[],
  memory: Memory,
  m: Moment,
  triggers: Trigger[],
  already: string[],
): Entry | null {
  if (quiet(m) || !m.startScreen || m.covered) return null;
  return (
    entries.find((e) => {
      const a = e.show.auto;
      if (!a || !triggers.includes(a.when)) return false;
      if (memory.dismissed.includes(e.id) || already.includes(e.id)) return false;
      return (memory.shown[e.id] ?? 0) < a.times;
    }) ?? null
  );
}

/** Which of the triggers a launch answers, from the version it last ran. */
export function launchTriggers(lastVersion: string | null, version: string): Trigger[] {
  const t: Trigger[] = ['launch', 'start-screen'];
  if (lastVersion !== null && lastVersion !== version) t.push('after-update');
  return t;
}
