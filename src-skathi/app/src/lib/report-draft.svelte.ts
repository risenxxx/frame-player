/**
 * What the viewer has put into the issue report, and what came of sending it, outside the dialog.
 *
 * `ReportDialog` is drawn where the settings are (`Dialogs.svelte`, `settingsLayers`), and the
 * settings can move between their own window and the player's sheet while it is open (fullscreen on
 * macOS takes them into the sheet, `SettingsHost`): the move makes a new dialog. Kept here, the
 * words, the email, the kind, the intake's receipt and a failure survive it, and so does what stops
 * a second Send for words already sent. Cleared only when the report is closed (`closeReport`).
 *
 * A leaf: `overlays.svelte.ts`, which everything imports, clears it.
 */

import type { FeedbackKind } from './report-text';

class ReportDraft {
  kind = $state<FeedbackKind>('problem');
  message = $state('');
  email = $state('');
  /** The intake's id once it answered ('' for an answer without one); a second Send is not offered
   *  for the same words. */
  sentId = $state<string | null>(null);
  /** The host's word for a failure, kept until the next try. */
  sendError = $state<string | null>(null);
  /** The file the report was saved to, for the issue button to say which one to attach. */
  savedAs = $state<string | null>(null);
  /** Counts the clears: a send answered after the report was closed is not this draft's. */
  round = 0;
}

export const reportDraft = new ReportDraft();

export function clearReportDraft(): void {
  reportDraft.kind = 'problem';
  reportDraft.message = '';
  reportDraft.email = '';
  reportDraft.sentId = null;
  reportDraft.sendError = null;
  reportDraft.savedAs = null;
  reportDraft.round++;
}
