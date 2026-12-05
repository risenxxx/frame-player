/**
 * A line of facts about one thing — `S01E04`, `29:40 left` — kept as its parts.
 *
 * The page draws the separator between them itself (`Parts.svelte`, a dot made
 * by CSS), so no visible string carries one: a "·" typed into a sentence or
 * glued on in code is drawn by whatever face is chosen, at that face's size and
 * weight, and sits at a different height in each of the four. The parts stay
 * apart until the place that shows them, and only a place that can hold
 * nothing but text joins them, with `plainLine`.
 *
 * Text-only places, the whole list: tooltips (`data-tip` is drawn as text),
 * `aria-label`s, a field's placeholder, the clipboard and the issue report,
 * logs. `separators.test.ts` holds the rest of the page to it.
 */

/** What may be handed in: a fact that is missing is simply absent. */
export type Part = string | number | null | undefined | false;

/** The parts that are there, in order. */
export function parts(...items: readonly Part[]): string[] {
  return items.filter((p): p is string | number => p !== null && p !== undefined && p !== false && p !== '').map(String);
}

/** The separator a text-only place gets in place of the drawn one. */
export const PLAIN_SEP = ' · ';

/** The line for a place that can only hold text. */
export function plainLine(line: readonly Part[]): string {
  return parts(...line).join(PLAIN_SEP);
}
