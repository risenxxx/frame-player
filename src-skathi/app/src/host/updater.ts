// Feature `updater`: version 1's two update paths (the updater's own package, and the staged
// Windows update) and the restart after them. Not ported: no update is ever found.
import { neverReports, notYet } from './unavailable';

export type DownloadEvent =
  | { event: 'Started'; data: { contentLength?: number } }
  | { event: 'Progress'; data: { chunkLength: number } }
  | { event: 'Finished' };

/** An update the updater found: what the page reads of it, and the install it would start. */
export interface Update {
  version: string;
  body?: string;
  downloadAndInstall(onEvent?: (event: DownloadEvent) => void): Promise<void>;
}

/** The updater's own check: `null`, nothing newer. */
export function check(): Promise<Update | null> {
  return notYet('updater', 'updater.check');
}
export function updateCheck<R>(): Promise<R> {
  return notYet('updater', 'updater.stagedCheck');
}
export function updatePrepare<R>(): Promise<R> {
  return notYet('updater', 'updater.prepare');
}
export function updateCommit<R = void>(): Promise<R> {
  return notYet('updater', 'updater.commit');
}
/** How far the staged update's download has got, in whole percent. */
export function onUpdateProgress(_handler: (fraction: number) => void): () => void {
  return neverReports('updater');
}
/** The process started again. */
export function relaunch(): Promise<void> {
  return notYet('updater', 'updater.relaunch');
}
