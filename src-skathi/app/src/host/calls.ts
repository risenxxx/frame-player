// Every call the page makes into the host, counted by the name of the function it went through
// (`mpv.command`, `window.setSize`, `torrents.status`). `window.__fpHostCalls` in the devtools, and
// the `calls` step of `FPUI_GLASS_SEQ`, print the whole boundary one run touched.
export const calls: Record<string, number> = {};
(globalThis as Record<string, unknown>).__fpHostCalls = calls;

export function count(id: string): void {
  calls[id] = (calls[id] ?? 0) + 1;
}

/// How long each function held the page's thread before it returned (a host function runs on it, and
/// a call into mpv waits for mpv's core): the count, the sum and the longest, in ms. `kdrag` of
/// `FPUI_GLASS_SEQ` reads it around a drag.
export const callTime: Record<string, { n: number; total: number; max: number }> = {};

/// The same since the sequence's last `ctime` step, which empties it. Apart from `callTime`, whose
/// readers keep a baseline of their own and subtract it: emptied under one, it gave a negative sum.
export const callWindow: Record<string, { n: number; total: number; max: number }> = {};

function held(id: string, ms: number): void {
  for (const book of [callTime, callWindow]) {
    const c = (book[id] ??= { n: 0, total: 0, max: 0 });
    c.n++;
    c.total += ms;
    if (ms > c.max) c.max = ms;
  }
}

/**
 * One call into the host. The native side runs before this returns, as the caller expects of a
 * command; a failure reaches the page as its message, not as an `Error`, which is what the page's
 * handlers were written for (they put the rejection into a line of text as it is).
 */
export async function call<T>(id: string, f: () => T | Promise<T>): Promise<T> {
  count(id);
  try {
    const t0 = performance.now();
    const r = f();
    held(id, performance.now() - t0);
    return await r;
  } catch (e) {
    throw e instanceof Error ? e.message : String(e);
  }
}
