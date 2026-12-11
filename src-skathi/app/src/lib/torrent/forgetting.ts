/**
 * Removals the page started on its own, that an open has to wait for.
 *
 * The catalog's Tracks look removes a release it only looked at (`probe.svelte.ts`). Its checks run
 * on the page, but the removal is a host job, and a "Watch" on the same release that reaches the
 * session while that job runs would get the torrent the job is taking apart. So `addTorrent` marks
 * itself as resolving first and then waits here: a removal started before that mark is finished
 * before the add, and one checked after it sees the resolve and holds back. What is registered is
 * the removal with the start screen's deadline (60 s): a host job stuck past it is not waited for,
 * because an unbounded wait would stop every torrent from opening (docs/rules/catalog.md).
 *
 * A leaf, so `session.ts` and `probe.svelte.ts` can both import it without importing each other.
 */

let pending: Promise<unknown> = Promise.resolve();

/// Run `removal` with every open after it waiting for it to settle, however it settles.
export function whileForgetting<T>(removal: Promise<T>): Promise<T> {
  const settled = removal.then(
    () => undefined,
    () => undefined,
  );
  pending = Promise.all([pending, settled]);
  return removal;
}

/// Settles once every removal started so far has.
export function forgettingDone(): Promise<unknown> {
  return pending;
}
