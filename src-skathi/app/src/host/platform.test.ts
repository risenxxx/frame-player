import { afterEach, describe, expect, it, vi } from 'vitest';

/** The module as it evaluates on a host whose `skathi:os` answers `platform`. */
async function on(platform: string) {
  vi.resetModules();
  vi.doMock('skathi:os', () => ({ os: { platform } }));
  return import('./platform');
}

afterEach(() => {
  vi.doUnmock('skathi:os');
  vi.resetModules();
});

describe('the platform', () => {
  it('is macOS for darwin and Windows for win32, and never both', async () => {
    expect(await on('darwin')).toMatchObject({ platform: 'darwin', IS_MAC: true, IS_WINDOWS: false });
    expect(await on('win32')).toMatchObject({ platform: 'win32', IS_MAC: false, IS_WINDOWS: true });
    expect(await on('linux')).toMatchObject({ platform: 'linux', IS_MAC: false, IS_WINDOWS: false });
  });

  it('is neither system in a unit test that does not choose one', async () => {
    vi.resetModules();
    const p = await import('./platform');
    expect([p.IS_MAC, p.IS_WINDOWS]).toEqual([false, false]);
  });

  it('is the same answer for the developer drivers, which read it beside the modules', async () => {
    const host = await on('win32');
    const drivers = await import('./native');
    expect(drivers.IS_WINDOWS).toBe(host.IS_WINDOWS);
  });
});
