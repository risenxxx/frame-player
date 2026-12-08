import { beforeEach, describe, expect, it, vi } from 'vitest';

// The host's side of a window: none in a unit test. What it would answer is set per test.
const host = vi.hoisted(() => ({ can: true, forced: null as 'sheet' | 'window' | null, key: null as boolean | null }));
vi.mock('$host/settings-window', () => ({
  canHostWindow: () => host.can,
  forcedSettingsPlace: () => host.forced,
  windowFrame: () => (host.key === null ? null : { frame: { x: 0, y: 0, width: 1, height: 1 }, key: host.key, shown: true, child: true }),
}));

import {
  canWindow,
  forcedPlace,
  requested,
  saveGeometry,
  savedGeometry,
  settingsAt,
  settingsHaveKey,
  takeCarried,
  windowFailed,
  windowReports,
} from './settings-place.svelte';

beforeEach(() => {
  localStorage.clear();
  host.can = true;
  host.forced = null;
  host.key = null;
  settingsAt.failed = false;
  windowReports({ width: null, key: false, root: null });
});

describe('the place that is forced', () => {
  it('is nobody\'s by default', () => {
    expect(forcedPlace()).toBeNull();
  });

  it('is the stored key, and a run\'s switch over it', () => {
    localStorage.setItem('fp.settingsPlace', 'window');
    expect(forcedPlace()).toBe('window');
    host.forced = 'sheet';
    expect(forcedPlace()).toBe('sheet');
  });

  it('ignores a stored value that is neither', () => {
    localStorage.setItem('fp.settingsPlace', 'popup');
    expect(forcedPlace()).toBeNull();
  });
});

describe('a request', () => {
  it('sets the place when it opens the settings and counts either way', () => {
    const before = settingsAt.asked;
    requested('window');
    expect(settingsAt.place).toBe('window');
    requested(null);
    expect(settingsAt.place).toBe('window');
    expect(settingsAt.asked).toBe(before + 2);
  });
});

describe('a window that did not come', () => {
  it('turns this opening and the later ones into the sheet', () => {
    requested('window');
    windowReports({ width: 940, key: true });
    expect(canWindow()).toBe(true);
    windowFailed();
    expect(settingsAt.place).toBe('sheet');
    expect(settingsAt.width).toBeNull();
    expect(settingsAt.key).toBe(false);
    expect(canWindow()).toBe(false);
  });

  it('is never tried on a host without windows', () => {
    host.can = false;
    expect(canWindow()).toBe(false);
  });
});

describe('who has the keyboard', () => {
  it('is nobody\'s window while none is open', () => {
    host.key = true;
    expect(settingsHaveKey()).toBe(false);
  });

  it('is what the system says, over what the last event said', () => {
    windowReports({ root: {} as HTMLElement, key: false });
    host.key = true;
    expect(settingsHaveKey()).toBe(true);
    windowReports({ key: true });
    host.key = false;
    expect(settingsHaveKey()).toBe(false);
  });

  it('falls back to the last event where the host cannot say', () => {
    windowReports({ root: {} as HTMLElement, key: true });
    expect(settingsHaveKey()).toBe(true);
  });
});

describe('the window\'s place, by display', () => {
  it('is kept per display and read back whole numbers', () => {
    saveGeometry('Built-in:1728x1117', { x: 100.4, y: 200.6, width: 940, height: 690 });
    saveGeometry('External:2560x1440', { x: -1800, y: 40, width: 700, height: 500 });
    expect(savedGeometry('Built-in:1728x1117')).toEqual({ x: 100, y: 201, width: 940, height: 690 });
    expect(savedGeometry('External:2560x1440')).toEqual({ x: -1800, y: 40, width: 700, height: 500 });
    expect(savedGeometry('Other:1x1')).toBeNull();
  });

  it('survives a store that holds something else', () => {
    localStorage.setItem('fp.settingsWindow', 'not json');
    expect(savedGeometry('a')).toBeNull();
    saveGeometry('a', { x: 1, y: 2, width: 3, height: 4 });
    localStorage.setItem('fp.settingsWindow', '[1,2]');
    expect(savedGeometry('a')).toBeNull();
    localStorage.setItem('fp.settingsWindow', '{"a":{"x":1}}');
    expect(savedGeometry('a')).toBeNull();
  });
});

describe('takeCarried', () => {
  it('gives each new dialog its own part once, and nothing when nothing was carried', () => {
    settingsAt.carry = { query: 'sub', scroll: 120, noticesQuery: 'mpv', notice: 'ffmpeg' };
    expect(takeCarried('query', 'scroll')).toEqual({ query: 'sub', scroll: 120 });
    expect(takeCarried('query', 'scroll')).toBeNull();
    expect(settingsAt.carry).toEqual({ noticesQuery: 'mpv', notice: 'ffmpeg' });
    expect(takeCarried('noticesQuery', 'notice')).toEqual({ noticesQuery: 'mpv', notice: 'ffmpeg' });
    expect(settingsAt.carry).toBeNull();
    // The notices were not open as the settings moved: their part was not carried.
    settingsAt.carry = { query: '', scroll: 0 };
    expect(takeCarried('noticesQuery', 'notice')).toBeNull();
    settingsAt.carry = null;
  });
});
