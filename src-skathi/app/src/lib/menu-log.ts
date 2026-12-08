/**
 * The context menu's lines in the verbose log (issue #140): each level opening and closing with its reason, the
 * presses and clicks that reach a row, and the window's blur while a menu is up. The host writes its half (AppKit's
 * activation changes and the presses it received, `menu_watch.m`) under the same `[menu]` prefix, so the three
 * layers — AppKit, the engine, the page — read in one order by their timestamps.
 *
 * Diagnostics only: nothing here changes what a menu does. Nothing is written while the verbose log is off, and
 * nothing per pointer move. A row is named by its level, its place in it and its glyph (`top#9:gear`), never by its
 * label: a label may carry a file's name.
 *
 * A leaf beside `console-log.ts`, so every module that closes a menu can import it.
 */
import { verboseConsole } from './console-log';

/** Whether menu lines are written now: the verbose log's switch. */
export function menuLogOn(): boolean {
  return verboseConsole();
}

/**
 * One line, `HH:MM:SS.mmm [menu] page …`, into the console ring (and so the report) while the verbose log is on. The
 * line carries its own time, as the host's do: the copy the engine forwards to the host's log (`[js] …`) has none.
 */
export function menuLog(line: string): void {
  if (verboseConsole()) console.info(`${new Date().toISOString().slice(11, 23)} [menu] page ${line}`);
}

/** A row's name in the log: its level, its place among the level's rows, its glyph. */
export function rowId(level: string, index: number, glyph: string | null): string {
  return `${level}#${index}${glyph ? `:${glyph}` : ''}`;
}

/** The row an event's target is in, named by `rowId`; null outside a row. */
export function rowOfTarget(target: EventTarget | null, root: Element, level: string): string | null {
  const row = (target as Element | null)?.closest?.('[role="menuitem"], .menu-item, .speedopt, [data-sk-menu-row]');
  if (!row || !root.contains(row)) return null;
  const rows = Array.from(root.querySelectorAll('[role="menuitem"], .menu-item, .speedopt, [data-sk-menu-row]'));
  return rowId(level, rows.indexOf(row), row.querySelector('[data-glyph]')?.getAttribute('data-glyph') ?? null);
}

/// What the page saw just before a level closed without being asked to: an Escape, a press, the window's blur.
const causes = new Map<string, number>();

/** The page saw something that may close a menu (`escape`, `press-outside`, `blur`, …). */
export function noteMenuCause(kind: string, now = performance.now()): void {
  if (menuLogOn()) causes.set(kind, now);
}

/**
 * The causes seen within `within` ms before `now`, nearest first, as `escape 12ms, blur 40ms`; `none seen`
 * without one. Pure over what it is given.
 */
export function describeCauses(seen: ReadonlyMap<string, number>, now: number, within = 1000): string {
  const recent = [...seen]
    .map(([kind, at]) => [kind, now - at] as const)
    .filter(([, ago]) => ago >= 0 && ago <= within)
    .sort((a, b) => a[1] - b[1]);
  return recent.length ? recent.map(([kind, ago]) => `${kind} ${Math.round(ago)}ms`).join(', ') : 'none seen';
}

/** `describeCauses` of what this page saw, as of now. */
export function recentCauses(now = performance.now()): string {
  return describeCauses(causes, now);
}

let said = false;

/** True the first time it is asked in a session: the facts that are written once. */
export function firstMenuOfSession(): boolean {
  if (said) return false;
  said = true;
  return true;
}
