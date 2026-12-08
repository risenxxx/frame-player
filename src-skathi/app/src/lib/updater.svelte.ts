/**
 * The update, as the title bar's button shows it: "Update 2.0.0-beta.N", then "Downloading N%" and
 * "Preparing update…", then "Restart to update".
 *
 * The host does the work (`src-skathi/src/update.rs`, through `$host/updater`): an installed copy
 * reads its platform's Velopack feed, checks the feed's ed25519 signature before believing a word of
 * it, downloads the release (a delta when there is one from this version; Velopack checks every
 * package against the feed's SHA-256), and on the restart hands it to Velopack's updater, which waits
 * for the player to close, swaps it in and starts the new version.
 *
 * Version 1 downloaded and installed in one press. Here the download and the restart are two:
 * a film keeps playing while the update downloads, and the viewer chooses when to restart. The
 * resume snapshot is written just before the restart, so the new version opens the same file at the
 * same place.
 *
 * A copy macOS cannot let replace itself (run from the disk image, or translocated by Gatekeeper) is
 * still told that an update exists; pressing the button says to move the player to Applications.
 */

import { type UpdateState, downloading, updateApply, updateCheck, updateDownload, updateState } from '$host/updater';

import { t } from './i18n.svelte';
import { dropResumeSnapshot, saveResumeSnapshot } from './history.svelte';
import { showOsd } from './osd.svelte';

/** What the button announces: the version, and the notes for its tooltip. */
export interface Waiting {
  version: string;
  body?: string | null;
}

/** What the title bar shows for a state of the host's. */
export interface Shown {
  available: Waiting | null;
  percent: number | null;
  /** Every byte is in; the host is patching and checking it, with no percent to show. */
  preparing: boolean;
  ready: boolean;
}

/**
 * The host's state as the button shows it. A failed download leaves the release announced, so the
 * button offers it again; a failed check announces nothing.
 */
export function shown(s: UpdateState, before: Waiting | null): Shown {
  const waiting = s.version ? { version: s.version, body: s.notes } : null;
  switch (s.phase) {
    case 'available':
      return { available: waiting, percent: null, preparing: false, ready: false };
    case 'downloading':
      return { available: waiting ?? before, percent: s.percent ?? 0, preparing: false, ready: false };
    case 'preparing':
      return { available: waiting ?? before, percent: 100, preparing: true, ready: false };
    case 'ready':
      return { available: waiting ?? before, percent: null, preparing: false, ready: true };
    case 'failed':
      return { available: waiting ?? before, percent: null, preparing: false, ready: false };
    default:
      return { available: null, percent: null, preparing: false, ready: false };
  }
}

class Updater {
  /// A release is waiting, or null. Shown as the button in the title bar.
  available = $state<Waiting | null>(null);
  /// Download progress, or null when nothing is downloading.
  percent = $state<number | null>(null);
  /// The download is in and being prepared (the delta patched, the package checked).
  preparing = $state(false);
  /// Downloaded: the button restarts the player into it.
  ready = $state(false);
  /// macOS: why this copy cannot replace itself, or null.
  blocked = $state<string | null>(null);
}

export const updater = new Updater();

function take(s: UpdateState) {
  const next = shown(s, updater.available);
  updater.available = next.available;
  updater.percent = next.percent;
  updater.preparing = next.preparing;
  updater.ready = next.ready;
  updater.blocked = s.blocked;
}

/// Ask the feed whether there is a newer release. Nothing changes while a download runs or one is
/// waiting for the restart: the host answers with that state instead of checking again.
export async function checkForUpdate() {
  try {
    take(await updateCheck());
  } catch (e) {
    console.warn('update check failed:', e);
  }
}

/** How often the host's state is read while the download runs. */
const POLL_MS = 250;

/** The button: download what was found, or restart into what was downloaded. */
export async function installUpdate() {
  if (!updater.available || updater.percent !== null) return;
  if (updater.blocked) {
    console.info('update: this copy cannot replace itself -', updater.blocked);
    showOsd(t('osd.update_move'));
    return;
  }
  if (updater.ready) return restartIntoUpdate();
  updater.percent = 0;
  try {
    let s = await updateDownload();
    while (downloading(s)) {
      take(s);
      await new Promise((r) => setTimeout(r, POLL_MS));
      s = await updateState();
    }
    take(s);
    if (s.phase !== 'ready') {
      console.warn('update download failed:', s.error);
      showOsd(t('osd.update_failed'));
    }
  } catch (e) {
    updater.percent = null;
    updater.preparing = false;
    showOsd(t('osd.update_failed'));
    console.warn('update download failed:', e);
  }
}

async function restartIntoUpdate() {
  try {
    // The new version opens this file at this place.
    saveResumeSnapshot();
    await updateApply();
  } catch (e) {
    // Do not leave the snapshot behind, or a later ordinary start would suddenly open a video.
    dropResumeSnapshot();
    showOsd(t('osd.update_failed'));
    console.warn('update failed:', e);
  }
}
