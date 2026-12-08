import { describe, expect, it, vi } from 'vitest';

// The settings' window as the host would answer: the player in the Dock or not (macOS).
const host = vi.hoisted(() => ({ minimized: false, restored: 0 }));
vi.mock('$host/settings-window', () => ({
  FULLSCREEN_TAKES_SETTINGS: true,
  canHostWindow: () => true,
  forcedSettingsPlace: () => null,
  windowFrame: () => null,
  playerMinimized: () => host.minimized,
  restorePlayer: () => {
    host.restored++;
  },
}));

import { closeReport, closeSettings, openSettings, overlays } from './overlays.svelte';
import { clearReportDraft, reportDraft } from './report-draft.svelte';
import { settingsAt } from './settings-place.svelte';

describe('the report draft', () => {
  it('outlives the dialog and goes only when the report is closed', () => {
    clearReportDraft();
    overlays.report = true;
    reportDraft.kind = 'request';
    reportDraft.message = 'words';
    reportDraft.email = 'someone@example.invalid';
    reportDraft.sentId = 'ABC-123';
    // A move of the settings between window and sheet touches none of it: nothing here is the dialog's.
    expect(reportDraft).toMatchObject({ kind: 'request', message: 'words', sentId: 'ABC-123' });
    const round = reportDraft.round;
    closeReport();
    expect(overlays.report).toBe(false);
    expect(reportDraft).toMatchObject({ kind: 'problem', message: '', email: '', sentId: null, sendError: null, savedAs: null });
    // A send answered after this is not the next report's.
    expect(reportDraft.round).not.toBe(round);
  });
});

describe('opening the settings while the player is minimized', () => {
  // `choosePlace` reads the player's size: a large one, so the place is the sheet.
  vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800 });

  it('brings the player back, and the settings take the keyboard as they show', () => {
    host.minimized = true;
    host.restored = 0;
    openSettings();
    expect(host.restored).toBe(1);
    expect(settingsAt.bringing).toBe(true);
    expect(overlays.settings).toBe(true);
    closeSettings();
    expect(settingsAt.bringing).toBe(false);
  });

  it('touches nothing when the player is up', () => {
    host.minimized = false;
    host.restored = 0;
    openSettings();
    expect(host.restored).toBe(0);
    expect(settingsAt.bringing).toBe(false);
    closeSettings();
  });
});
