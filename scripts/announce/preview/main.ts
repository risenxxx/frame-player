/**
 * Mount the preview with the player's IPC mocked: the components ask the host
 * for media (`announce_media`) and the app version, and get them from the
 * preview server instead. Everything else answers nothing.
 */
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { mount } from 'svelte';
import '../../../src/app.css';
import Preview from './Preview.svelte';

mockWindows('main');
mockIPC(async (cmd, args) => {
  const a = (args ?? {}) as Record<string, unknown>;
  if (cmd === 'announce_media') {
    const r = await fetch(String(a.url));
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.arrayBuffer();
  }
  if (cmd === 'plugin:app|version') return '1.52.0';
  return null;
});

mount(Preview, { target: document.getElementById('app')! });
