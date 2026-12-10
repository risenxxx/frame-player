/** yt-dlp: where it is, whether it is ours, and telling mpv about it. */

import { ytdlpStatus } from '$host/system';
import { command } from '$host/mpv';

/**
 * Where yt-dlp is, and whether it is ours.
 *
 * `managed` decides what the UI may offer: our own copy in the app data
 * directory can be updated in place (that is why it lives there), while one
 * from Homebrew or pip belongs to its package manager and `-U` there would
 * either refuse or fight it.
 */
class Ytdlp {
  path = $state<string | null>(null);
  managed = $state(false);
  version = $state<string | null>(null);

  get present(): boolean {
    return this.path !== null;
  }
}

export const ytdlp = new Ytdlp();

export async function refreshYtdlp() {
  const status = await ytdlpStatus<{ path: string | null; managed: boolean; version: string | null }>().catch(() => null);
  ytdlp.path = status?.path ?? null;
  ytdlp.managed = status?.managed ?? false;
  ytdlp.version = status?.version ?? null;
}

/// Tell mpv where it is. Set rather than passed at init when the binary arrives
/// later — installing it mid-session must not need a restart.
export function applyYtdlpPath() {
  if (!ytdlp.path) return;
  void command('set', ['script-opts', `ytdl_hook-ytdl_path=${ytdlp.path}`]).catch(() => {});
}

let applied: Promise<void> | null = null;

/**
 * The status asked for and the path handed to mpv, once per session: the first
 * caller starts it, the rest wait for the same answer. What waits on it is an
 * open that needs yt-dlp (a web page's link, a room's) — not mpv's creation and
 * not a local file. After an install or an update the two are called directly.
 */
export function ensureYtdlpPath(): Promise<void> {
  applied ??= refreshYtdlp().then(applyYtdlpPath);
  return applied;
}

export function hasYtdlp(): boolean {
  return ytdlp.present;
}
