/**
 * The import from version 1, as the screen drives it: the copy found, what it would bring, which of
 * it the viewer wants, and the import itself.
 *
 * Nothing is written into this page's stores here. The import keeps version 1's values for the next
 * start (`import-v1/pending.ts` says why), has the host copy the files, and restarts the player.
 */
import { restartApp } from '$host/app';
import { open } from '$host/dialogs';
import { copyVersion1Files, findVersion1, readVersion1, version1At, type Version1, type Version1Data } from '$host/import-v1';
import { GROUPS } from './import-v1/merge';
import { stashPending } from './import-v1/pending';
import { NOTHING, PICKS, planOf, torrentsOf, type Pick } from './import-v1/plan';

/** How often a running version 1 is looked at again. */
const WATCH_MS = 1500;

class ImportV1 {
  /** The copy of version 1 the screen is about, or none found. */
  source = $state<Version1 | null>(null);
  data = $state<Version1Data | null>(null);
  /** What each switch would bring, as counted against what is here now. */
  counts = $state<Record<Pick, number>>({ ...NOTHING });
  picked = $state<Record<Pick, boolean>>({ history: true, tracks: true, keys: true, settings: true, fonts: true });
  /** Version 1's remembered torrents, which stay with it. */
  torrents = $state(0);
  busy = $state(false);
  /** The store could not be read (`read`), or its files could not be copied or the import kept (`copy`). */
  failed = $state<false | 'read' | 'copy'>(false);
  /** The store is being read: nothing is known about it yet. */
  reading = $state(false);
  /** Kept for the next start, and the player could not restart by itself. */
  kept = $state(false);

  /** Version 1 is running: nothing is read until it quits. */
  get waiting(): boolean {
    return !!this.source?.running;
  }
  /** The switches that have something behind them. */
  get offered(): Pick[] {
    return PICKS.filter((pick) => this.counts[pick] > 0);
  }
  /** Something is picked to bring. */
  get ready(): boolean {
    return !this.waiting && !this.reading && !this.busy && !this.kept && this.offered.some((pick) => this.picked[pick]);
  }
}

export const importV1 = new ImportV1();

let watch: ReturnType<typeof setTimeout> | undefined;
/**
 * Which selection is the current one: a read or a look that began under another is dropped. It
 * moves when another copy is taken, when an import starts and when the screen goes; not when the
 * same running copy is looked at again, or a folder chosen meanwhile would be dropped with it.
 */
let selection = 0;

function stopWatch() {
  clearTimeout(watch);
  watch = undefined;
}

/** Stop looking at a running version 1 (the screen is gone). */
export function unwatchVersion1() {
  selection++;
  stopWatch();
}

async function take(source: Version1 | null, again = false) {
  if (!again) selection++;
  stopWatch();
  importV1.source = source;
  importV1.reading = false;
  importV1.data = null;
  importV1.counts = { ...NOTHING };
  importV1.torrents = 0;
  importV1.failed = false;
  importV1.kept = false;
  const mine = selection;
  if (!source) return;
  if (!source.running) {
    importV1.reading = true;
    try {
      const data = await readVersion1(source.id);
      // Another copy was chosen while this one was read: its entries are not that copy's.
      if (mine !== selection) return;
      importV1.reading = false;
      importV1.data = data;
      importV1.counts = planOf(data.entries, data.files, (key) => localStorage.getItem(key));
      importV1.torrents = torrentsOf(data.entries);
      // Counts only: nothing version 1 holds is written to a log.
      console.info(`import: version 1 (${source.kind}) would bring ${PICKS.map((pick) => `${pick} ${importV1.counts[pick]}`).join(', ')}; torrents left ${importV1.torrents}`);
      return;
    } catch (e) {
      if (mine !== selection) return;
      importV1.reading = false;
      // It started between the look and the read.
      if (e === 'running') importV1.source = { ...source, running: true };
      else {
        console.warn('import: version 1 was not read:', e);
        importV1.failed = 'read';
        return;
      }
    }
  }
  // Running: looked at again until it is gone, and read then. It is never asked to quit.
  watch = setTimeout(() => {
    // A portable copy is asked for by its folder: one the viewer chose is not among those found.
    if (source.kind === 'portable') {
      void version1At(source.folder)
        .then((found) => (mine === selection ? take(found, true) : undefined))
        .catch(() => {});
      return;
    }
    void findVersion1()
      .then((found) => {
        if (mine !== selection) return;
        const same = found.find((s) => s.id === source.id);
        if (same?.running) return take(same, true);
        // Gone: every copy is looked at as at a start. A portable copy that ran holds the installed
        // profile's store too, and what there is to bring is in its own.
        return lookForVersion1().then(() => undefined);
      })
      .catch(() => {});
  }, WATCH_MS);
}

/**
 * Look for version 1 and count what it would bring. True when there is something to show: a copy
 * that is running (its store is read once it quits), or one with anything this player has not got.
 */
export async function lookForVersion1(): Promise<boolean> {
  const asked = selection;
  const found = await findVersion1().catch(() => []);
  // Another copy was taken while the copies were looked for (a folder chosen): it stands.
  if (asked !== selection) return importV1.waiting || importV1.offered.length > 0;
  // The installed copy first; one with nothing to bring (a profile a portable run left empty) gives
  // way to the next.
  const order = [...found.filter((s) => s.kind === 'installed'), ...found.filter((s) => s.kind !== 'installed')];
  if (!order.length) await take(null);
  for (const source of order) {
    const taking = take(source);
    const mine = selection;
    await taking;
    // Another copy was taken meanwhile (a folder chosen, another look): it is not this look's to replace.
    if (mine !== selection) return importV1.waiting || importV1.offered.length > 0;
    if (importV1.waiting || importV1.offered.length > 0) return true;
  }
  if (order.length > 1) await take(order[0]);
  return importV1.waiting || importV1.offered.length > 0;
}

/** A portable copy's folder, chosen by the viewer: taken, not a copy of version 1, or nothing chosen. */
export async function chooseVersion1Folder(): Promise<'taken' | 'not-a-copy' | 'cancelled'> {
  const mine = selection;
  const folder = await open({ directory: true });
  if (!folder) return 'cancelled';
  const source = await version1At(folder).catch(() => null);
  // The screen went, or another copy was taken, while the folder was chosen and looked at.
  if (mine !== selection) return 'cancelled';
  if (!source) return 'not-a-copy';
  await take(source);
  return 'taken';
}

/**
 * Keep what was picked for the next start, copy the files, and restart into it. `restarting`: the
 * player is on its way down and nothing after this runs for long. `kept`: it could not restart, and
 * what was picked arrives at whichever start comes next. `nothing`: nothing was kept.
 */
export async function runImport(): Promise<'restarting' | 'kept' | 'nothing'> {
  const { source, data } = importV1;
  if (!source || !data || !importV1.ready) return 'nothing';
  importV1.busy = true;
  // From here the selection is this import's: a folder still being looked at does not replace it.
  selection++;
  stopWatch();
  const wanted = (pick: Pick) => importV1.picked[pick] && importV1.counts[pick] > 0;
  // Decided now, not after the files are copied.
  const groups = new Set(GROUPS.filter(wanted));
  const mine = selection;
  // The files first: a copy that has gone (a portable one's drive) fails here, with nothing kept
  // and nothing announced, and the viewer can ask again. A single font that is already here or is
  // not a font is not a failure (`copy_files`); an option or the key that could not be written is,
  // and asking again writes only what is still missing.
  const files = { fonts: wanted('fonts'), options: wanted('settings') && data.files.options > 0, apiKey: wanted('settings') && data.files.apiKey };
  const anyFiles = files.fonts || files.options || files.apiKey;
  // Asked with nothing to copy too: the host is who knows whether version 1 has started since its
  // store was read, and what was read then is not kept while it runs.
  try {
    const copied = await copyVersion1Files(source.id, files);
    if (copied.failed > 0) throw `${copied.failed} not written`;
  } catch (e) {
    if (mine !== selection) {
      importV1.busy = false;
      return 'nothing';
    }
    if (e === 'running') {
      importV1.busy = false;
      void take({ ...source, running: true });
      return 'nothing';
    }
    // With no file asked for, a copy that has gone since it was read takes nothing from what was read.
    if (anyFiles) {
      console.warn('import: files not copied:', e);
      importV1.busy = false;
      importV1.failed = 'copy';
      return 'nothing';
    }
  }
  // The screen went while the files were copied (skipped, or a file was opened): nothing is
  // kept and the player is not restarted under what the viewer went on to.
  if (mine !== selection) {
    importV1.busy = false;
    return 'nothing';
  }
  try {
    stashPending(source.kind, data.entries, groups, (key) => localStorage.getItem(key));
  } catch (e) {
    console.warn('import: could not be kept for the next start:', e);
    importV1.busy = false;
    importV1.failed = 'copy';
    return 'nothing';
  }
  unwatchVersion1();
  try {
    await restartApp();
    return 'restarting';
  } catch (e) {
    console.warn('import: the player did not restart:', e);
    importV1.busy = false;
    importV1.kept = true;
    return 'kept';
  }
}
