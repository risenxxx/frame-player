/**
 * The upscaler: a neural-network shader that mpv runs over the picture when it
 * is drawn larger than it was decoded, chosen from the context menu's picture
 * panel or stepped through by an unbound hotkey. Three of them: one that
 * reconstructs filmed video, one for animation, and a generative one that
 * draws detail in and is only offered for sources up to 720p (upscale-plan.ts
 * says what each costs and why).
 *
 * **Two scopes, and the narrower wins.** A mode is kept for this file or for
 * its playlist (the folder, or the torrent — the key the picture adjustments
 * and the folder track memory use), and on `file-loaded` the file's own record
 * beats the playlist's. There is deliberately no third, global scope: whether a
 * picture is worth enlarging is a property of the source, a season shares one,
 * and an always-on network would be paid for by every 4K film, on battery,
 * for nothing. With nothing stored it is off, and the panel speaks about this
 * file. **Moving to the playlist overwrites what the playlist held** rather
 * than asking, as the picture adjustments do: there the two sets of values are
 * both somebody's tuning, here the viewer has just said which mode the season
 * gets. Moving back to "this file" pins the mode on screen to this file and
 * leaves the playlist's record for the other episodes.
 *
 * **`glsl-shaders` is an option, so it leaks across `loadfile`** like the
 * equalizer: every file gets the list it should have, an empty one included —
 * but only sent when it changes, because changing it makes libplacebo rebuild
 * the pass list. A list from the viewer's own mpv.conf is theirs, and the
 * switch steps aside for it (`userShaders`) rather than replacing it.
 *
 * **Whether anything runs is the shader's decision**, made per frame from the
 * size on screen — see upscale-plan.ts. `engaged` repeats it here so the panel
 * can say "not needed at this size" instead of looking broken.
 */

import { demo } from './demo.svelte';
import { join } from '$host/paths';
import { command, onRenderBusy } from '$host/mpv';

import { upscaleScopes, writeUpscale, type UpscaleScope } from './history.svelte';
import { locale, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { player, userConfOptionNames } from './player.svelte';
import {
  fileRecord,
  nextUpscale,
  resolveUpscale,
  shaderFor,
  shaderToSend,
  UPSCALE_SHADERS,
  upscaleEngaged,
  upscaleRatio,
  type ShaderMode,
  type UpscaleMode,
} from './upscale-plan';

export type { UpscaleMode, UpscaleScope };

class Upscale {
  /// The mode in force on the file playing now.
  mode = $state<UpscaleMode>('off');
  /// Where `mode` came from, and where a change in the panel goes.
  scope = $state<UpscaleScope>('file');
  /// A link has no playlist scope to offer.
  hasFolder = $state(true);
  /// The viewer's mpv.conf sets shaders of its own; the switch stays out of
  /// their way.
  userShaders = $state(false);

  /// How far the picture is enlarged on screen, as the shaders measure it.
  get ratio(): { x: number; y: number } | null {
    return upscaleRatio(player.osd, player.decoded, player.voRotate);
  }

  /// The shader the mode puts in for this source: `strong` is `video` above
  /// 720p (`STRONG_MAX`).
  get shader(): ShaderMode | null {
    return shaderFor(this.mode, player.decoded);
  }

  /// That shader is actually running at this size.
  get engaged(): boolean {
    return upscaleEngaged(this.shader, this.ratio);
  }

  /// The shader in mpv's list, as of the last change to it that mpv took —
  /// which is not always `shader`: the list outlives `loadfile`, and the next
  /// file's own is sent only once it has loaded, after its first frame may
  /// already have compiled the previous file's shader.
  given = $state<ShaderMode | null>(null);

  /// One of mpv's render calls has been running for a while: since when, in
  /// `Date.now()` terms, or 0. Straight from the host (`onRenderBusy`).
  renderBusySince = $state(0);

  /// mpv is compiling our shader and the picture stands still: since when, or
  /// 0. A long render with one of our shaders in mpv's list is a compile: the
  /// first run of a shader on this machine, or the pass list rebuilt for a new
  /// size (a resize, fullscreen). Without one it is something else, and not
  /// this plate's to explain.
  preparingSince = $derived(this.given && !this.userShaders && !demo.on && player.hasFile ? this.renderBusySince : 0);
}

export const upscale = new Upscale();

/// Where the shaders are, once `initUpscale` has been told.
let shaderDir: string | null = null;
/// The shader mpv has been given (null: none), so a file change that keeps it
/// sends nothing. Undefined when unknown: before the first send, and after one
/// that failed.
let sent: ShaderMode | null | undefined;

/// Called once mpv is up: the shader directory (`resource_dir/shaders`), and
/// whether the viewer's own configuration already owns the option.
export function initUpscale(dir: string) {
  shaderDir = dir;
  sent = undefined;
  upscale.userShaders = userConfOptionNames().some((n) => n.startsWith('glsl-shader'));
  // A file that finished loading before the directory was known.
  if (player.hasFile) void apply();
}

/// Where a shader shipped with the player is, or null before the resource
/// directory is known.
export async function shaderFile(name: string): Promise<string | null> {
  return shaderDir ? join(shaderDir, name) : null;
}

/// The shader list was changed by somebody else (a demo, which clears it on
/// its way out): what was sent is no longer what mpv has.
export function upscaleForget() {
  sent = undefined;
  upscale.given = null;
}

/**
 * Give mpv the shader list the mode calls for on this source. `clr` then
 * `append` rather than one `set`, because `set` splits its value on the
 * platform's path separator and `append` takes one path whole, whatever it
 * contains.
 */
async function apply() {
  // `strong` is decided by the frame's size, which is 0x0 until the decoder
  // has said: until then the list is empty, so the first frame compiles
  // nothing that the real size would replace a moment later.
  const shader = shaderToSend(upscale.mode, player.decoded);
  // A demo's shader list is its own (demo.svelte.ts): the backdrop is drawn by it.
  if (demo.on) return;
  if (upscale.userShaders || !shaderDir || sent === shader) return;
  sent = shader;
  try {
    await command('change-list', ['glsl-shaders', 'clr', '']);
    if (shader) {
      const path = await join(shaderDir, UPSCALE_SHADERS[shader].file);
      await command('change-list', ['glsl-shaders', 'append', path]);
    }
    upscale.given = shader;
  } catch (e) {
    sent = undefined;
    console.warn('upscaler: mpv refused the shader list:', e);
  }
}

/**
 * Say so while mpv compiles the shader. libplacebo compiles a pass inside the
 * render call, on the host's render thread: under D3D11 the first run of
 * ArtCNN is 12 s of FXC, and mpv drops every frame meanwhile, so the picture
 * stands still — stretched to whatever the window has become — while the
 * sound plays, the core answers and the position moves. A compiled shader is
 * kept on disk (`gpu-shader-cache-dir`), so the long one is once on a machine;
 * a resize or fullscreen rebuilds the passes, which a warm cache makes short.
 *
 * Nothing mpv says shows it, so the host times the render call itself and
 * tells the page once one has run past 300 ms, and again when it has returned
 * (`onRenderBusy`, render_watch.rs). Started by the page.
 */
export function initUpscaleWatch(): () => void {
  return onRenderBusy((since) => {
    upscale.renderBusySince = since;
  });
}

/// The decoder reported the frame's size, which decides what `strong` puts in.
/// From the page's `property` hook, on `video-params/w` and `/h`.
export function upscaleSourceChanged() {
  if (upscale.mode === 'strong' && player.hasFile) void apply();
}

/// Write the mode on screen to the scope on screen.
function save(path: string) {
  if (upscale.scope === 'folder') {
    writeUpscale(path, 'file', null);
    writeUpscale(path, 'folder', upscale.mode === 'off' ? null : upscale.mode);
  } else {
    writeUpscale(path, 'file', fileRecord(upscale.mode, upscaleScopes(path).folder));
  }
}

/// Put this file's mode in force: its own, its playlist's, or off. Runs on
/// `file-loaded`.
export function restoreUpscale() {
  const path = player.filePath;
  if (!path) return;
  const s = upscaleScopes(path);
  const r = resolveUpscale(s.file, s.folder);
  upscale.hasFolder = s.hasFolder;
  upscale.mode = r.mode;
  upscale.scope = r.scope;
  void apply();
}

export function setUpscale(mode: UpscaleMode) {
  const path = player.filePath;
  if (!player.hasFile || !path || upscale.userShaders) return;
  upscale.mode = mode;
  void apply();
  save(path);
}

/// Move the mode on screen to another scope.
export function setUpscaleScope(scope: UpscaleScope) {
  const path = player.filePath;
  if (!path || scope === upscale.scope) return;
  if (scope === 'folder' && !upscale.hasFolder) return;
  upscale.scope = scope;
  save(path);
}

export function upscaleModeLabel(mode: UpscaleMode): string {
  return t(`upscale.${mode}`);
}

/// "×1,6" in the interface's own way of writing a decimal.
function factor(ratio: { x: number; y: number }): string {
  return Math.min(ratio.x, ratio.y).toLocaleString(locale(), { maximumFractionDigits: 1 });
}

/**
 * What the panel says under a mode that is on: running and by how much, or
 * why not — the window is too small for it to matter (a larger one would
 * engage it), or the video is already as large as the surface it is drawn on.
 */
export function upscaleStatus(fullscreen: boolean): string {
  const ratio = upscale.ratio;
  if (upscale.engaged && ratio) return t('upscale.engaged', { ratio: factor(ratio) });
  return t(fullscreen ? 'upscale.idle_screen' : 'upscale.idle_window');
}

/// Said beside the status when `strong` is standing in as `video`, null
/// otherwise.
export function upscaleNote(): string | null {
  return upscale.mode === 'strong' && upscale.shader === 'video' ? t('upscale.strong_fallback') : null;
}

/// The hotkey: the next mode, and a popup saying which and whether it runs.
export function cycleUpscale() {
  if (!player.hasFile) return;
  if (upscale.userShaders) {
    showOsd(t('upscale.title'), { sub: t('upscale.user_conf') });
    return;
  }
  setUpscale(nextUpscale(upscale.mode));
  const label = upscaleModeLabel(upscale.mode);
  const idle = upscale.mode !== 'off' && !upscale.engaged;
  showOsd(t('upscale.title'), { sub: idle ? t('upscale.osd_idle', { mode: label }) : label });
}
