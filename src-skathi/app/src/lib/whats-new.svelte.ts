/**
 * "What's new" after an update: the first start of a new version says so once, with an OSD, and the
 * home screen's announcement place (`NewsBadge`, over the name) offers the notes until they are
 * opened in this run. The panel (`WhatsNewDialog`) shows the summary and the headlines; the whole
 * changelog is the release on GitHub.
 *
 * The notes are the installed package's own (`$host/updater` `installedNotes`), so they are there
 * without a network and always the version that runs. Which version was seen last is kept here
 * (`frameplayer.last-seen-version`); a copy that kept none yet (the version before this feature, or a
 * first install) says nothing unless Velopack restarted it into this version.
 */

import { installedNotes } from '$host/updater';

import { t } from './i18n.svelte';
import { REPO_URL } from './links';
import { showOsd } from './osd.svelte';
import { parseReleaseNotes, type ReleaseNotes } from './release-notes';

export const LAST_SEEN_KEY = 'frameplayer.last-seen-version';

/** The start is the first of a new version, by what was seen last and what Velopack says. */
export function justUpdated(stored: string | null, current: string | null, restarted: boolean): boolean {
  if (!current) return false;
  if (stored) return stored !== current;
  return restarted;
}

/** Where the whole of a release's notes are. */
export function releaseUrl(version: string): string {
  return `${REPO_URL}/releases/tag/v${version}`;
}

class WhatsNew {
  /// The version just updated to, or null: nothing to announce.
  version = $state<string | null>(null);
  notes = $state.raw<ReleaseNotes | null>(null);
  /// The panel is open.
  open = $state(false);
  /// Opened once in this run: the announcement goes.
  seen = $state(false);
}

export const whatsNew = new WhatsNew();

function read(): string | null {
  try {
    return localStorage.getItem(LAST_SEEN_KEY);
  } catch {
    return null;
  }
}

function write(version: string) {
  try {
    localStorage.setItem(LAST_SEEN_KEY, version);
  } catch {
    // Said again next time; harmless.
  }
}

/** Once at the start (boot.ts). */
export async function initWhatsNew() {
  let mine;
  try {
    mine = await installedNotes();
  } catch {
    return;
  }
  const current = mine.version;
  if (!current) return;
  const updated = justUpdated(read(), current, mine.restarted);
  write(current);
  if (!updated) return;
  whatsNew.notes = parseReleaseNotes(mine.notes);
  whatsNew.version = current;
  showOsd(t('whatsnew.osd', { version: current }));
}

export function openWhatsNew() {
  whatsNew.open = true;
  whatsNew.seen = true;
}

export function closeWhatsNew() {
  whatsNew.open = false;
}

/** What the home screen's announcement place shows, or nothing. */
export function whatsNewBadge(): { tag: string; text: string; onclick: () => void } | undefined {
  if (!whatsNew.version || whatsNew.seen) return undefined;
  return { tag: t('whatsnew.tag'), text: t('whatsnew.badge', { version: whatsNew.version }), onclick: openWhatsNew };
}
