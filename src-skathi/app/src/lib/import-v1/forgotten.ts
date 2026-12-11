/**
 * What the viewer forgot here, kept so that a later import from version 1 does not bring it back:
 * when the whole history was cleared, and when single videos were removed from it.
 *
 * A removed video is filed under a hash of its identity, never the identity itself: for a file that
 * is its path, and a list of forgotten paths would be the history the viewer asked to be rid of. A
 * mark answers one question, "was this forgotten, and when", for an identity somebody else names.
 *
 * A leaf, like `merge.ts`, which reads it before the page's modules run.
 */
export const FORGOTTEN_KEY = 'frameplayer.forgotten';

/** As many single videos as the track memory holds. */
const LIMIT = 300;

export interface Forgotten {
  /** When the history was last cleared, ms; 0 for never. */
  cleared: number;
  /** A video's mark → when it was forgotten, ms. */
  ids: Record<string, number>;
}

/** FNV-1a, twice with different offsets: 64 bits, which is plenty for a few hundred marks. */
export function markOf(id: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x811c9dc5) + 0x9e3779b9;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export function parseForgotten(raw: string | null | undefined): Forgotten {
  const none: Forgotten = { cleared: 0, ids: {} };
  if (!raw) return none;
  try {
    const stored = JSON.parse(raw) as { cleared?: unknown; ids?: unknown } | null;
    if (!stored || typeof stored !== 'object') return none;
    const ids: Record<string, number> = {};
    if (stored.ids && typeof stored.ids === 'object') {
      for (const [mark, at] of Object.entries(stored.ids as Record<string, unknown>)) {
        if (typeof at === 'number' && Number.isFinite(at) && at > 0) ids[mark] = at;
      }
    }
    const cleared = typeof stored.cleared === 'number' && Number.isFinite(stored.cleared) ? Math.max(0, stored.cleared) : 0;
    return { cleared, ids };
  } catch {
    return none;
  }
}

/** When this video was forgotten here, ms: by itself or with everything; 0 for never. */
export function forgottenAt(forgotten: Forgotten, id: string): number {
  return Math.max(forgotten.cleared, forgotten.ids[markOf(id)] ?? 0);
}

function update(change: (forgotten: Forgotten) => void) {
  try {
    const forgotten = parseForgotten(localStorage.getItem(FORGOTTEN_KEY));
    change(forgotten);
    const kept = Object.entries(forgotten.ids)
      .sort((a, b) => b[1] - a[1])
      .slice(0, LIMIT);
    localStorage.setItem(FORGOTTEN_KEY, JSON.stringify({ cleared: forgotten.cleared, ids: Object.fromEntries(kept) }));
  } catch {
    // localStorage unavailable: a later import may bring the entry back, which is the lesser loss.
  }
}

/** One video was removed from the history. */
export function noteForgotten(id: string, now = Date.now()) {
  update((f) => (f.ids[markOf(id)] = now));
}

/** The removal was taken back. */
export function unnoteForgotten(id: string) {
  update((f) => delete f.ids[markOf(id)]);
}

/** The whole history was cleared: every single mark is older than this and goes. */
export function noteCleared(now = Date.now()) {
  update((f) => {
    f.cleared = now;
    f.ids = {};
  });
}
