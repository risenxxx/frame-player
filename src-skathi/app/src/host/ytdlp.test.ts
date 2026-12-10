// yt-dlp through `host/system.ts`: the status is the module's task as it answers, an install or an
// update is started with a number and answered by `done` with the version, the download's percent
// comes as `progress`, and a host without the module manages nothing. The module here is a stand-in
// with the shape of `native:ytdlp`; the real one is tested in Rust (`src-skathi/src/ytdlp.rs`).
// Nothing here downloads or runs yt-dlp.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (payload: never) => void;
const handlers: Record<string, Handler> = {};
const started: { name: string; job: number }[] = [];
const status = { path: '/data/bin/yt-dlp', managed: true, version: null };
const module = {
  on: (event: string, handler: Handler) => {
    handlers[event] = handler;
    return () => {
      delete handlers[event];
    };
  },
  ytdlpStatus: () => Promise.resolve(status),
  ytdlpInstall: (job: number) => started.push({ name: 'ytdlpInstall', job }),
  ytdlpUpdate: (job: number) => started.push({ name: 'ytdlpUpdate', job }),
};
vi.mock('./native', () => ({ mpv: {}, optional: {}, ytdlp: module }));

const host = await import('./system');
const done = (answer: { id: number; ok: boolean; value?: unknown; error?: string }) => (handlers.done as (a: typeof answer) => void)(answer);
const last = () => started[started.length - 1];
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  started.length = 0;
});

describe('yt-dlp', () => {
  it('is managed from here when the host has the module', () => {
    expect(host.managesYtdlp).toBe(true);
  });

  it("answers the status as the host found it", async () => {
    await expect(host.ytdlpStatus()).resolves.toEqual(status);
  });

  it('installs and updates by a started job answered with the version', async () => {
    const install = host.ytdlpInstall();
    await tick();
    expect(last().name).toBe('ytdlpInstall');
    done({ id: last().job, ok: true, value: '2026.11.30' });
    await expect(install).resolves.toBe('2026.11.30');

    const update = host.ytdlpUpdate();
    await tick();
    expect(last().name).toBe('ytdlpUpdate');
    done({ id: last().job, ok: false, error: 'not our copy' });
    await expect(update).rejects.toBe('not our copy');
  });

  it('hands the download\'s percent to the page, until it lets go', () => {
    const seen: number[] = [];
    const stop = host.onYtdlpProgress((p) => seen.push(p));
    (handlers.progress as (p: number) => void)(12);
    (handlers.progress as (p: number) => void)(13);
    stop();
    expect(seen).toEqual([12, 13]);
    expect(handlers.progress).toBeUndefined();
  });
});
