/// The window height onboarding is opened at, so that it opens right and nothing is resized in view.
///
/// The panel's own measure of itself (`heights` in Onboarding.svelte, the tallest step) comes only with
/// the first layout, when the window is on screen; what it comes to is known beforehand, because it is
/// written in CSS pixels and the face is shipped with the player. So it is measured once and kept here:
/// per system and, where the face under the language is the system's own, per language; on Windows per
/// scale of the display too. `makeRoom` still asks for what a number here is short of, and a number
/// that is off shows as that: the `room` step of FPUI_GLASS_SEQ prints the panel's box.
import type { Locale } from './i18n.svelte';

export type System = 'macos' | 'windows';

/// The panel, border to border, CSS px: `other`, and by the display's scale where one was measured.
/// macOS, 2026-12-02: 539 in every language and theme, at 2x: the look step, the tallest, since its
/// subtitle was taken out again (585 with it; the done step's picture was lowered to fit under 539, its
/// Russian card having four lines). 2026-12-05: the done step's switch for the default app (an installed
/// copy that does not open every video type yet) made that step the tallest in two languages: 565 in
/// English, 619 in Russian (its label and its line under it take two lines each); Chinese is still the
/// look step's 539. Without the switch the panel is shorter than the window allows, never cut. Windows, 2026-12-02, at 100 to 300 % in every language and theme: the
/// look step the tallest at every scale too (the habits step 0.4 to 6.4 px under it, the done step lower);
/// 539 at 100, 200 and 300 % (boxes land on device pixels there, so the height is the scale's), the rest
/// as measured. The tallest for a scale not measured.
type Row = { other: number } & Record<number, number>;
const MACOS: Record<Locale, Row> = { ru: { other: 619 }, en: { other: 565 }, zh: { other: 539 } };
const WINDOWS: Row = { other: 539, 1.25: 536.8, 1.5: 536.7, 1.75: 536, 2.25: 537.3, 2.5: 538 };
const PANEL: Record<System, Record<Locale, Row>> = {
  macos: MACOS,
  windows: { ru: WINDOWS, en: WINDOWS, zh: WINDOWS },
};

/// Above the panel: the title bar and its gap. Under it: the gap, and the tallest control bar's reach
/// (the bar's style is chosen here, and must not need another height). Both hold on either system:
/// on Windows the panel begins at 49.6 to 50, the tallest bar reaches 119 (125 %) to 122 (100 %).
const ABOVE = 50;
const GAP = 10;
const BAR = 122;
/// A fraction of a device pixel at 125 % or 150 % must not become a scrollbar.
const SLACK = 2;

/// The inner height that shows every step whole, in CSS px.
export function onboardingHeight(system: System, locale: Locale, scale: number): number {
  const row = PANEL[system][locale];
  return ABOVE + (row[Math.round(scale * 100) / 100] ?? row.other) + GAP + BAR + SLACK;
}

/**
 * The frame to open at: the window's own, taller if it is short of `inner` and no taller than the work
 * area, about its own middle and inside that area. `null` when there is nothing to change. Physical px.
 */
export function openingFrame(
  now: { x: number; y: number; w: number; h: number },
  innerH: number,
  inner: number,
  area: { x: number; y: number; w: number; h: number } | null,
): { x: number; y: number; w: number; h: number } | null {
  const short = Math.ceil(inner - innerH);
  if (short <= 0) return null;
  const h = area ? Math.min(now.h + short, area.h) : now.h + short;
  if (h <= now.h) return null;
  let y = now.y - Math.round((h - now.h) / 2);
  if (area) y = Math.max(area.y, Math.min(y, area.y + area.h - h));
  return { x: now.x, y, w: now.w, h };
}
