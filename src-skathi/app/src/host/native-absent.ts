// What the unit tests resolve `native:mpv`, `native:cast`, `native:torrents`, `native:catalog`, `native:subtitles`,
// `native:ytdlp`, `@skathi-native/runtime` and the
// `skathi:*` modules to (`vitest.config.ts`): node has none of them. `native.ts` then takes the JS
// fake for mpv, and a test that needs an answer from the host mocks the typed module it goes through.
export const appWindow = {};
export const appFiles = {};
/** `skathi:app`'s `app`, as a host answers for a payload without a version. */
export const app = { getVersion: () => '0.0.0' };
/** `skathi:app`'s `appShell`: nothing is opened; a test looks at what it was asked (`vi.spyOn`). */
export const appShell = {
  openExternal: (_url: string): Promise<void> => Promise.resolve(),
  showItemInFolder: (_path: string): Promise<void> => Promise.resolve(),
};
/** `skathi:app`'s `appLaunch`: a test dispatches a `launch` event on it. */
export const appLaunch = new EventTarget();
/** `skathi:runtime`. */
export const runtime = { version: '0.0.0' };
/**
 * `skathi:os`. Neither of the player's two systems, so a module under test takes no platform's
 * branch by accident: a test about one of them mocks `$lib/platform` (or `$host/platform`) and says
 * which.
 */
export const os = { platform: 'linux' };
/**
 * `skathi:network`: a connection the OS knows nothing about (`metered` null), which nothing
 * announces; a test dispatches `change` or `online` on it itself.
 */
export const network = Object.assign(new EventTarget(), {
  online: true,
  metered: null as boolean | null,
  roaming: null as boolean | null,
  overDataLimit: null as boolean | null,
});
