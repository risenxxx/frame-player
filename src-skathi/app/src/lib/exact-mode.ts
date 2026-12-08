/**
 * The exact frame under a resting cursor: the viewer's choice of three (ROADMAP-v2 V2-12, "Keep the
 * decoder verdict"), and the parts of it that need no player.
 *
 * - `auto`: the host measures the first rests on each kind of file (how long the exact
 *   frame takes with each decoder, and whether playback dropped frames meanwhile) and keeps the verdict;
 *   where it is "off" the preview keeps the storyboard's frame.
 * - `always`: the exact frame on every file, whatever the verdict.
 * - `off`, the default (the owner, 2026-12-08; `auto` was the default from 2026-12-07): the storyboard's
 *   frame only; the host's preview core is never opened.
 */

export type ExactMode = 'auto' | 'always' | 'off';

export const EXACT_MODES: readonly ExactMode[] = ['auto', 'always', 'off'];

/** What a viewer who never chose gets. */
export const EXACT_MODE_DEFAULT: ExactMode = 'off';

/** The host's answer to a rest over a kind of file whose verdict is "off" (preview_verdict.rs `AUTO_OFF`). */
export const AUTO_OFF = 'auto: the exact frame is off for this kind of file';
/** The start of the host's rejection that is one rest's failure, not the file's (preview_verdict.rs `TRANSIENT`). */
export const TRANSIENT = 'this hover: ';

/**
 * Auto's limit on the time to the exact frame, ms (preview_verdict.rs `DEFAULT_LIMIT_MS`, `LIMIT_MS`):
 * a kind of file whose exact frame takes longer on this machine keeps the storyboard's frame. The host
 * keeps the measured time, not the answer, so moving the limit needs no new measurement.
 */
export const EXACT_LIMIT_DEFAULT = 200;
export const EXACT_LIMIT_MIN = 100;
export const EXACT_LIMIT_MAX = 1000;
export const EXACT_LIMIT_STEP = 50;

/** The stored limit, held to the setting's range and step; anything unreadable is the default. */
export function parseExactLimit(raw: string | null): number {
  try {
    const saved = raw ? (JSON.parse(raw) as { limitMs?: unknown } | null) : null;
    const ms = saved?.limitMs;
    if (typeof ms === 'number' && Number.isFinite(ms))
      return Math.min(EXACT_LIMIT_MAX, Math.max(EXACT_LIMIT_MIN, Math.round(ms / EXACT_LIMIT_STEP) * EXACT_LIMIT_STEP));
  } catch {
    // corrupt entry: the default
  }
  return EXACT_LIMIT_DEFAULT;
}

/**
 * The stored choice. `{ mode }` since there are three; before, `{ exact: boolean }`, where `true` was a
 * viewer who turned the exact frame on (now `always`) and `false` was the default, which nobody had to
 * choose (now the default again, `off`). Anything unreadable is the default.
 *
 * A stored `mode` is always somebody's choice and is kept, `auto` included: the entry is written only by
 * the setting's two controls (the mode, and Auto's limit, which is shown under Auto alone), never at
 * start. So an install that never touched them has no entry and follows the default to `off`, and one
 * that holds `auto` chose it, or tuned it, while it was the default, and keeps it.
 */
export function parseExactPrefs(raw: string | null): ExactMode {
  if (!raw) return EXACT_MODE_DEFAULT;
  try {
    const saved = JSON.parse(raw) as { mode?: unknown; exact?: unknown } | null;
    if (typeof saved?.mode === 'string' && (EXACT_MODES as readonly string[]).includes(saved.mode)) return saved.mode as ExactMode;
    if (saved?.exact === true) return 'always';
  } catch {
    // corrupt entry: the default
  }
  return EXACT_MODE_DEFAULT;
}

/** Whether a rejection of the host's `previewFrame` is Auto's "off" rather than a failure. */
export function isAutoOff(e: unknown): boolean {
  const text = e instanceof Error ? e.message : String(e);
  return text.includes(AUTO_OFF);
}

/** Whether a rejection of the host's `previewFrame` fails this rest only: the next rest asks the core again. */
export function isTransient(e: unknown): boolean {
  const text = e instanceof Error ? e.message : String(e);
  return text.includes(TRANSIENT);
}
