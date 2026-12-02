// The Skathi build of version 2's page. The Skathi CLI builds through Vite when the app root has
// this file. The page is this project's own `src/` (`lib/`, `routes/`, `app.css`): a copy of
// version 1's taken once, with no file shared since. `$lib` is spelled out here because the
// components were written for SvelteKit, which this build is not; `$host` is the layer the page
// reaches the host through (`src/host`).
//
// No `dedupe`: every module of the page is under this folder and resolves its packages from this
// folder's node_modules, so nothing can arrive twice.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // FP_ONBOARDING=always at build time: a payload that opens onboarding at every start without a
  // file (src/shell/look.ts), for a beta that should show it to whoever installs it. Unset: off.
  define: {
    __FP_ONBOARDING__: JSON.stringify(process.env.FP_ONBOARDING ?? ''),
  },
  resolve: {
    alias: [
      { find: /^\$lib$/, replacement: here('src/lib') },
      { find: /^\$lib\/(.*)$/, replacement: `${here('src/lib')}/$1` },
      { find: /^\$host\/(.*)$/, replacement: `${here('src/host')}/$1` },
    ],
  },
});
