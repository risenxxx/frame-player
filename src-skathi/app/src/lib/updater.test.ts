import { describe, expect, it } from 'vitest';

import { IDLE, readState } from '$host/updater';

import { checkAnswer, quietDownload, shown } from './updater.svelte';

describe("the host's update state", () => {
  it('is read as sent', () => {
    expect(
      readState({ phase: 'downloading', version: '2.0.0-beta.82', notes: '', percent: 41.6, error: null, blocked: null }),
    ).toEqual({ phase: 'downloading', version: '2.0.0-beta.82', notes: null, percent: 42, error: null, blocked: null, portable: false });
    expect(readState({ phase: 'available', portable: true }).portable).toBe(true);
    expect(readState({ phase: 'available', portable: 'yes' }).portable).toBe(false);
  });

  it('falls back to idle for anything an older or broken host sends', () => {
    expect(readState(undefined)).toEqual(IDLE);
    expect(readState(null)).toEqual(IDLE);
    expect(readState('ready')).toEqual(IDLE);
    expect(readState({ phase: 'exploded', version: 7 }).phase).toBe('idle');
    expect(readState({ phase: 'downloading', percent: 250 }).percent).toBe(100);
    expect(readState({ phase: 'downloading', percent: Number.NaN }).percent).toBeNull();
  });
});

describe('the title bar button', () => {
  const at = (phase: string, extra: Record<string, unknown> = {}) =>
    readState({ phase, version: '2.0.0-beta.82', notes: '- **New.** x', ...extra });

  it('offers a release the check found, with its notes for the tooltip', () => {
    expect(shown(at('available'), null)).toEqual({
      available: { version: '2.0.0-beta.82', body: '- **New.** x' },
      percent: null,
      preparing: false,
      ready: false,
    });
  });

  it('counts the download, says it is preparing, then offers the restart', () => {
    expect(shown(at('downloading', { percent: 12 }), null)).toMatchObject({ percent: 12, preparing: false, ready: false });
    expect(shown(at('preparing'), null)).toMatchObject({ percent: 100, preparing: true, ready: false });
    expect(readState({ phase: 'preparing' }).phase).toBe('preparing');
    expect(shown(at('ready'), null)).toMatchObject({ percent: null, ready: true });
  });

  it('keeps the release offered after a failed download, so it can be pressed again', () => {
    const before = { version: '2.0.0-beta.82' };
    expect(shown(readState({ phase: 'failed', error: 'network' }), before)).toEqual({
      available: before,
      percent: null,
      preparing: false,
      ready: false,
    });
  });

  it('shows nothing when nothing is newer', () => {
    expect(shown(readState({ phase: 'idle' }), { version: '2.0.0-beta.81' }).available).toBeNull();
  });
});

describe('the background download', () => {
  const ok = { auto: true, blocked: false, portable: false, costly: false };

  it('runs by default', () => {
    expect(quietDownload(ok)).toBe(true);
  });

  it('waits for a press when turned off, on a costly connection, or on a copy not updated in place', () => {
    expect(quietDownload({ ...ok, auto: false })).toBe(false);
    expect(quietDownload({ ...ok, costly: true })).toBe(false);
    expect(quietDownload({ ...ok, portable: true })).toBe(false);
    expect(quietDownload({ ...ok, blocked: true })).toBe(false);
  });
});

describe('a check asked for by hand', () => {
  it('says a release was found, none is newer, or the feed was not read', () => {
    expect(checkAnswer({ ...IDLE, phase: 'available', version: '2.0.1' }, { version: '2.0.1' })).toBe('found');
    // A download already under way or waiting for the restart is still a release found.
    expect(checkAnswer({ ...IDLE, phase: 'ready', version: '2.0.1' }, { version: '2.0.1' })).toBe('found');
    expect(checkAnswer(IDLE, null)).toBe('latest');
    expect(checkAnswer({ ...IDLE, phase: 'failed', error: 'offline' }, null)).toBe('failed');
    // A check still under way (the one at launch) has not read the feed.
    expect(checkAnswer({ ...IDLE, phase: 'checking' }, null)).toBe('failed');
    // A failed check is said, whatever an earlier one found; that release keeps its button.
    expect(checkAnswer({ ...IDLE, phase: 'failed', version: '2.0.1' }, { version: '2.0.1' })).toBe('failed');
    expect(checkAnswer(null, null)).toBe('failed');
  });
});
