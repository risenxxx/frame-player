/**
 * The room the settings need, said once.
 *
 * `min` is the smallest box of the sheet itself (not of the window around it) in which every
 * section is usable in all three languages: no control cut at a side, the page's head whole (the
 * title, the search field at its least width, the close button), every section of the menu in
 * view without scrolling it, and a page tall enough for its tallest row with the fade that says
 * there is more below. It is a measurement, not a taste: the `setwin:audit` step of the settings
 * driver (`dev/settings-drive.ts`) walks every section in every language at the window's size and
 * prints what is cut, and the numbers here are the smallest sheet it found nothing in (README,
 * "The settings in a window of their own"): at 522 wide the language switch of the Russian General
 * page runs 8px past its card, at 404 high the menu of a sheet wide enough for its names scrolls by
 * 10. A change of the settings' layout is followed by that step and, if it says so, by these two
 * numbers; nothing else in the page states them.
 *
 * `best` is the sheet at its full size, which is what `Dialog`'s `split` variant grows to: the
 * size the settings' own window opens at.
 *
 * Who reads it: `settings-place.ts` (whether the player's window has that room, the least size of
 * the settings' own window and its first size).
 */
export const SETTINGS_NEED = {
  min: { width: 532, height: 414 },
  best: { width: 940, height: 690 },
} as const;

export type SettingsNeed = typeof SETTINGS_NEED;
