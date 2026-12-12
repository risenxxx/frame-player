import { describe, expect, it, vi } from 'vitest';

import { getVersion, openUrl, revealItemInDir } from './app';
import { call, calls } from './calls';
import { defaultAppState, defaultAppsSettingsUrl, restoreDefaultApp, setDefaultApp } from './default-apps';
import { onOpenFile, takePendingFiles } from './files';
import { signal } from './events';
import { appLaunch, appShell, optional } from './native';
import { join } from './paths';
import { posterFrame, posterFrameWide } from './thumbs';
import { FEATURES, notYet, refuse } from './unavailable';

describe('signal', () => {
  it('runs the handlers in the order they subscribed, inside emit', () => {
    const s = signal<number>();
    const seen: string[] = [];
    s.on((n) => seen.push(`a${n}`));
    s.on((n) => seen.push(`b${n}`));
    s.emit(1);
    expect(seen).toEqual(['a1', 'b1']);
  });

  it('ends a subscription, and one ended during an emit still hears that emit', () => {
    const s = signal<void>();
    const seen: string[] = [];
    const offB = s.on(() => seen.push('b'));
    s.on(() => {
      seen.push('c');
    });
    const offA = s.on(() => offB());
    s.emit();
    offA();
    s.emit();
    expect(seen).toEqual(['b', 'c', 'c']);
  });

  it('does not throw into whoever emits when a handler throws', async () => {
    const s = signal<void>();
    // The failure surfaces as an unhandled rejection; caught here so the run stays clean.
    const node = globalThis as unknown as { process: { once(event: string, f: (e: unknown) => void): void } };
    const rejected = new Promise((resolve) => node.process.once('unhandledRejection', resolve));
    s.on(() => {
      throw new Error('handler');
    });
    expect(() => s.emit()).not.toThrow();
    expect(await rejected).toBeInstanceOf(Error);
  });
});

describe('a call into the host', () => {
  it('is counted under its name and runs before it returns', async () => {
    const before = calls['test.sync'] ?? 0;
    let ran = false;
    const pending = call('test.sync', () => {
      ran = true;
      return 7;
    });
    expect(ran).toBe(true);
    expect(await pending).toBe(7);
    expect(calls['test.sync']).toBe(before + 1);
  });

  it('hands a failure over as its message, thrown or rejected', async () => {
    await expect(call('test.throw', () => { throw new Error('no such file'); })).rejects.toBe('no such file');
    await expect(call('test.reject', () => Promise.reject(new Error('busy')))).rejects.toBe('busy');
    await expect(call('test.text', () => Promise.reject('already text'))).rejects.toBe('already text');
  });
});

describe('an unported feature', () => {
  it('answers the neutral value it is given, null without one, and is counted', async () => {
    const before = calls['test.notYet'] ?? 0;
    expect(await notYet('frameStep', 'test.notYet')).toBeNull();
    expect(await notYet('frameStep', 'test.notYet', [])).toEqual([]);
    expect(calls['test.notYet']).toBe(before + 2);
  });

  it('refuses with the message as it is', async () => {
    await expect(notYet('frameStep', 'test.refused', refuse('not in this beta'))).rejects.toBe('not in this beta');
  });

  it('has a status and a description for every row of the table', () => {
    for (const [name, row] of Object.entries(FEATURES)) {
      expect(['missing', 'partial', 'never'], name).toContain(row.status);
      expect(row.what.length, name).toBeGreaterThan(10);
    }
  });
});

describe('the version', () => {
  it("is the host's answer for the payload, counted as a call", async () => {
    const before = calls['app.version'] ?? 0;
    // The stand-in's answer (`native-absent.ts`); in the player it is `sk.config.json`'s.
    expect(await getVersion()).toBe('0.0.0');
    expect(calls['app.version']).toBe(before + 1);
  });
});

describe('the system shell', () => {
  it('is handed a link as it is, and the call is counted', async () => {
    const open = vi.spyOn(appShell, 'openExternal').mockResolvedValue();
    const before = calls['app.openUrl'] ?? 0;
    await openUrl(defaultAppsSettingsUrl());
    expect(open).toHaveBeenCalledWith('ms-settings:defaultapps?registeredAppUser=Frame%20Player%202');
    expect(calls['app.openUrl']).toBe(before + 1);
    open.mockRestore();
  });

  it('is asked to show a file by its path, and the call is counted', async () => {
    const show = vi.spyOn(appShell, 'showItemInFolder').mockResolvedValue();
    const before = calls['app.revealItemInDir'] ?? 0;
    await revealItemInDir('/films/a film.mkv');
    expect(show).toHaveBeenCalledWith('/films/a film.mkv');
    expect(calls['app.revealItemInDir']).toBe(before + 1);
    show.mockRestore();
  });

  it("gives the page the shell's refusal as its message", async () => {
    const open = vi.spyOn(appShell, 'openExternal').mockRejectedValue(new TypeError('openExternal: not a valid URL'));
    await expect(openUrl('')).rejects.toBe('openExternal: not a valid URL');
    open.mockRestore();
  });
});

describe('join', () => {
  it('joins with one separator, drops empty parts and keeps what begins the path', async () => {
    expect(await join('/res', 'lua', 'zoompan.lua')).toBe('/res/lua/zoompan.lua');
    expect(await join('/res/', '', 'shaders')).toBe('/res/shaders');
    expect(await join('//server/share', 'a')).toBe('//server/share/a');
  });
});

describe('the default app', () => {
  it("is nothing to set where the host has no calls for it (Windows, the tests' stand-in)", async () => {
    const state = await defaultAppState();
    expect(state.available).toBe(false);
    expect(state.allVideo).toBe(false);
    await expect(setDefaultApp({ audio: true })).rejects.toBeTypeOf('string');
    await expect(restoreDefaultApp()).rejects.toBeTypeOf('string');
  });

  it("hands the host's answer through, and asks for audio only when told to", async () => {
    const o = optional as Record<string, unknown>;
    const asked: boolean[] = [];
    const results = [{ group: 'video', type: 'org.matroska.mkv', extensions: ['mkv'], ok: true }];
    o.defaultAppSet = (audio: boolean) => {
      asked.push(audio);
      return Promise.resolve({ results });
    };
    o.defaultAppRestore = () => Promise.resolve({ results: [{ type: 'org.matroska.mkv', ok: true, app: 'io.iina' }] });
    try {
      expect(await setDefaultApp({ audio: false })).toEqual(results);
      await setDefaultApp({ audio: true });
      expect(asked).toEqual([false, true]);
      expect((await restoreDefaultApp())[0].app).toBe('io.iina');
    } finally {
      delete o.defaultAppSet;
      delete o.defaultAppRestore;
    }
  });

  it("opens Windows' Default apps on the per-user registration's own page", () => {
    expect(defaultAppsSettingsUrl()).toBe('ms-settings:defaultapps?registeredAppUser=Frame%20Player%202');
  });
});

describe('a file that arrives while running', () => {
  it("from a second launch is taken with the host's list, once, and the page is told", async () => {
    const { connectHostEvents } = await import('./connect');
    connectHostEvents();
    let told = 0;
    const off = onOpenFile(() => told++);
    const launch = Object.assign(new Event('launch'), { paths: ['C:\\films\\a.mkv', ''] });
    appLaunch.dispatchEvent(launch);
    // A launch with no file (the shortcut again) only raises the window.
    appLaunch.dispatchEvent(Object.assign(new Event('launch'), { paths: [] }));
    expect(told).toBe(1);
    expect(await takePendingFiles()).toEqual(['C:\\films\\a.mkv']);
    expect(await takePendingFiles()).toEqual([]);
    off();
  });

  it('a link to the player in a second launch reaches the links, not the files', async () => {
    const { connectHostEvents } = await import('./connect');
    const { onOpenUrl } = await import('./app');
    connectHostEvents();
    let files = 0;
    const got: string[][] = [];
    const offFiles = onOpenFile(() => files++);
    const offLinks = onOpenUrl((urls) => got.push(urls));
    appLaunch.dispatchEvent(Object.assign(new Event('launch'), { paths: [], url: 'frameplayer2://join/ABC123' }));
    appLaunch.dispatchEvent(Object.assign(new Event('launch'), { paths: [], url: null }));
    // Once per connection of the host's events, and an earlier test has made one too.
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((urls) => urls.length === 1 && urls[0] === 'frameplayer2://join/ABC123')).toBe(true);
    expect(files).toBe(0);
    offFiles();
    offLinks();
  });

  it('a link that comes before the page listens waits for its first ask', async () => {
    const { connectHostEvents } = await import('./connect');
    const { launchUrls, onOpenUrl } = await import('./app');
    connectHostEvents();
    appLaunch.dispatchEvent(Object.assign(new Event('launch'), { paths: [], url: 'frameplayer2://join/DEF456' }));
    const got: string[][] = [];
    const off = onOpenUrl((urls) => got.push(urls));
    expect(got).toEqual([]);
    const waiting = await launchUrls();
    expect(new Set(waiting)).toEqual(new Set(['frameplayer2://join/DEF456']));
    expect(await launchUrls()).toBeNull();
    off();
  });
});

describe('posters without the native module', () => {
  it('reject rather than throw: the purge count is read from the stand-in too', async () => {
    await expect(posterFrame({ path: '/films/a.mkv', pos: 10, id: 'a' })).rejects.toThrow(/no native module/);
    await expect(posterFrameWide({ path: '/films/a.mkv', pos: 10, width: 550, id: 'a' })).rejects.toThrow(/no native module/);
  });

  it('read the purge count only for a request that files, and count it', async () => {
    const before = calls['thumbs.cacheEpoch'] ?? 0;
    await expect(posterFrame({ path: '/films/a.mkv', pos: 10 })).rejects.toThrow();
    expect(calls['thumbs.cacheEpoch'] ?? 0).toBe(before);
    await expect(posterFrame({ path: '/films/a.mkv', pos: 10, id: 'a' })).rejects.toThrow();
    expect(calls['thumbs.cacheEpoch']).toBe(before + 1);
  });
});
