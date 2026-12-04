/**
 * The preview page `scripts/announce/preview.ts` takes pictures of: the
 * player's real announcement components, mounted outside the player with its
 * IPC mocked (main.ts). Built on demand; nothing here ships.
 */
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = resolve(import.meta.dirname, '../../..');

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  publicDir: resolve(root, 'static'),
  plugins: [svelte({ compilerOptions: { hmr: false } })],
  resolve: { alias: { $lib: resolve(root, 'src/lib') } },
  build: { outDir: process.env.PREVIEW_OUT ?? resolve(import.meta.dirname, 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  logLevel: 'warn',
});
