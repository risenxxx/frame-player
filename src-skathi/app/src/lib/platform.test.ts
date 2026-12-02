import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('skathi:os');
  vi.resetModules();
});

it("the page's platform is the host layer's, whatever the system", async () => {
  for (const platform of ['darwin', 'win32']) {
    vi.resetModules();
    vi.doMock('skathi:os', () => ({ os: { platform } }));
    const host = await import('$host/platform');
    const page = await import('./platform');
    expect(page.IS_MAC, platform).toBe(host.IS_MAC);
    expect(page.IS_MAC, platform).toBe(platform === 'darwin');
  }
});
