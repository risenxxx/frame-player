/**
 * The upscaler: what enlarges the picture when it is drawn larger than it was
 * decoded, chosen from the context menu's picture panel or stepped through by
 * an unbound hotkey. A neural-network shader of ours that mpv runs (one that
 * reconstructs filmed video, and for animation a light one or a generative one
 * that draws detail in, upscale-plan.ts says what each costs and why), or, on a
 * machine whose graphics driver has one, the driver's own video upscaler (RTX
 * Video Super Resolution, Intel Video Super Resolution), which mpv reaches
 * through its `d3d11vpp` filter. Beside it, as a switch of its own because it
 * is not an upscaler and runs with any of them: RTX Video HDR, the driver
 * turning an SDR picture into HDR.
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
 * **Three things are the player's and not a source's**: which model `anime`
 * runs (a taste, chosen once), the SDR-to-HDR switch (a property of the display
 * and of the viewer) and the grain filter after a driver upscaler (a taste
 * again). Each is kept in one place for every file.
 *
 * **What the machine has is asked, never assumed.** The host says what the
 * driver accepts (`systemUpscalers`), the panel lists a system upscaler and the
 * HDR switch only where it does, and a record that names one this machine
 * lacks plays with nothing (`modeInForce`).
 *
 * **`glsl-shaders` and `vf` are options, so they leak across `loadfile`** like
 * the equalizer: every file gets the list it should have, an empty one
 * included — but only sent when it changes, because changing either makes mpv
 * rebuild the passes or the filter chain. A shader list from the viewer's own
 * mpv.conf is theirs, and the shader modes step aside for it (`userShaders`)
 * rather than replacing it. Our filter carries a label (`VPP_LABEL`), so a
 * filter of the viewer's is never touched.
 *
 * **Whether a shader runs is the shader's decision**, made per frame from the
 * size on screen — see upscale-plan.ts. `engaged` repeats it here so the panel
 * can say "not needed at this size" instead of looking broken.
 */

import { demo } from './demo.svelte';
import { join } from '$host/paths';
import { command, getProperty, onRenderBusy } from '$host/mpv';
import { hdrStatus, systemUpscalers, systemUpscalersActive } from '$host/system';
import { currentMonitor } from '$host/window';

import { upscaleScopes, writeUpscale, type UpscaleScope } from './history.svelte';
import { locale, t } from './i18n.svelte';
import { showOsd } from './osd.svelte';
import { player, userConfOptionNames } from './player.svelte';
import {
  appleFits,
  denoiseWanted,
  fileRecord,
  hdrConversionWanted,
  isHdrTransfer,
  isSystemMode,
  modeInForce,
  nextUpscale,
  NO_SYSTEM_UPSCALERS,
  offeredModes,
  resolveUpscale,
  shaderFiles,
  shaderFor,
  shaderToSend,
  upscaleEngaged,
  upscaleRatio,
  VPP_LABEL,
  vfCommands,
  vppChain,
  vppFilter,
  vppPeakFilter,
  rtxTakes,
  vppScale,
  type AnimeModel,
  type ShaderMode,
  type SystemUpscalers,
  type UpscaleMode,
} from './upscale-plan';

export type { AnimeModel, UpscaleMode, UpscaleScope };

/// The anime model and the SDR-to-HDR switch: the player's, not a source's.
const MODEL_KEY = 'frameplayer.upscale.animeModel';
const HDR_KEY = 'frameplayer.upscale.rtxHdr';
const DENOISE_KEY = 'frameplayer.upscale.denoise';
/// The grain filter after a driver upscaler is switched off for now (the owner,
/// 2026-12-10): nlmeans after RTX smears the picture more than the grain it
/// removes. Neither offered nor sent, whatever the viewer left stored; the code
/// stays for whatever replaces it (ROADMAP-v2 V2-28, "Grain without the blur").
const DENOISE_ENABLED = false;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A choice that is not kept is still in force until the player closes.
  }
}

class Upscale {
  /// The mode chosen for the file playing now (its record, or its playlist's).
  chosen = $state<UpscaleMode>('off');
  /// Where `chosen` came from, and where a change in the panel goes.
  scope = $state<UpscaleScope>('file');
  /// A link has no playlist scope to offer.
  hasFolder = $state(true);
  /// The viewer's mpv.conf sets shaders of its own; the shader modes stay out
  /// of their way.
  userShaders = $state(false);
  /// The network `anime` runs.
  model = $state<AnimeModel>(stored(MODEL_KEY) === 'detail' ? 'detail' : 'fast');
  /// What the driver has, as the host answered; nothing until it has.
  caps = $state<SystemUpscalers>(NO_SYSTEM_UPSCALERS);
  /// What our VideoToolbox filter says it is doing (`vf-metadata/fpvpp`), read
  /// while the Apple mode is in force: `active`, `starting` (its session is
  /// being made, the first one on a Mac loads the model for over a second),
  /// `passthrough` with a reason, or nothing yet.
  apple = $state<{ state: string; reason: string }>({ state: '', reason: '' });
  /// The SDR-to-HDR switch, as the viewer left it.
  hdr = $state(stored(HDR_KEY) === '1');
  /// The grain filter after a driver upscaler, as the viewer left it.
  denoise = $state(stored(DENOISE_KEY) === '1');
  /// The display the window is on: whether it can show HDR at all, and whether
  /// the picture goes out as HDR now (Windows HDR on, and the viewer's HDR
  /// output not set to SDR). Read when a file loads, when the panel opens, and
  /// on a timer while the switch is on. `w`/`h`: its size in device pixels,
  /// which the driver upscalers enlarge to.
  display = $state({ hdrCapable: false, hdrOutput: false, w: 0, h: 0 });

  /// Whether the NVIDIA driver is applying each now, as the host's test frame
  /// showed; null while unknown. The driver accepts the request with "RTX
  /// Video Enhancements" switched off in the NVIDIA app and then does nothing,
  /// which only a comparison of pixels shows.
  applied = $state<{ rtx: boolean | null; rtxHdr: boolean | null }>({ rtx: null, rtxHdr: null });

  /// The peak RTX Video HDR converts to, as the NVIDIA app has it set (read
  /// with `applied`); null until read, or where it cannot be. The converted
  /// picture is labelled with it (`vppPeakFilter`; 650, the driver's default,
  /// while null).
  hdrPeak = $state<number | null>(null);

  /// The mode in force: `chosen`, unless it names a system upscaler this
  /// machine lacks.
  get mode(): UpscaleMode {
    return modeInForce(this.chosen, this.caps);
  }

  /// The modes the panel lists and the hotkey walks.
  get offered(): UpscaleMode[] {
    return offeredModes(this.caps);
  }

  /// How far the picture is enlarged on screen, as the shaders measure it.
  get ratio(): { x: number; y: number } | null {
    return upscaleRatio(player.osd, player.decoded, player.voRotate);
  }

  /// The shader the mode puts in for this source: `anime` with the generative
  /// model is the light one above 720p (`DETAIL_MAX`).
  get shader(): ShaderMode | null {
    return shaderFor(this.mode, this.model, player.decoded);
  }

  /// That shader is actually running at this size.
  get engaged(): boolean {
    return upscaleEngaged(this.shader, this.ratio);
  }

  /// The factor a driver upscaler enlarges this source by on this display, or
  /// null when it stays out (`vppScale`, and never for an HDR source).
  get systemScale(): number | null {
    if (this.mode !== 'rtx' && this.mode !== 'intel') return null;
    if (isHdrTransfer(player.sourceTransfer)) return null;
    if (this.mode === 'rtx' && rtxTakes(player.decoded) === false) return null;
    return vppScale(player.decoded, player.voRotate, this.display);
  }

  /// NVIDIA's upscaler is enlarging this picture now: chosen, taken by the
  /// source and the display, and not found switched off in the driver.
  get rtxOn(): boolean {
    return this.mode === 'rtx' && this.systemScale !== null && this.applied.rtx !== false;
  }

  /// The grain filter has a place in the panel: a driver upscaler is chosen
  /// and the shader list is ours to add to.
  get denoiseOffered(): boolean {
    return DENOISE_ENABLED && (this.mode === 'rtx' || this.mode === 'intel') && !this.userShaders;
  }

  /// The grain filter is in mpv's list for this picture.
  get denoiseActive(): boolean {
    return DENOISE_ENABLED && !this.userShaders && denoiseWanted(this.denoise, this.mode, this.systemScale, this.applied.rtx);
  }

  /// VideoToolbox's scaler takes this source: null until the decoder has said.
  get appleFits(): boolean | null {
    return appleFits(this.caps, player.decoded, player.sourceTransfer);
  }

  /// The driver is converting this picture to HDR now.
  get hdrActive(): boolean {
    return hdrConversionWanted(this.hdr, this.caps, this.display.hdrOutput, player.sourceTransfer);
  }

  /// The shader in mpv's list (`denoise`: the grain filter, which follows a
  /// driver upscaler), as of the last change to it that mpv took —
  /// which is not always `shader`: the list outlives `loadfile`, and the next
  /// file's own is sent only once it has loaded, after its first frame may
  /// already have compiled the previous file's shader.
  given = $state<ShaderMode | 'denoise' | null>(null);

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
/// The shader files mpv has been given, joined (empty: none), so a file change
/// that keeps them sends nothing. Undefined when unknown: before the first
/// send, and after one that failed.
let sent: string | undefined;
/// The same for our video-processor filters, as one chain (`vppChain`).
let sentFilter: string | null | undefined;

/// Called once mpv is up: the shader directory (`resource_dir/shaders`),
/// whether the viewer's own configuration already owns the option, and what
/// the driver has.
export function initUpscale(dir: string) {
  shaderDir = dir;
  sent = undefined;
  sentFilter = undefined;
  upscale.userShaders = userConfOptionNames().some((n) => n.startsWith('glsl-shader'));
  // A file that finished loading before the directory was known.
  if (player.hasFile) void apply();
  void systemUpscalers().then((caps) => {
    upscale.caps = caps;
    void refreshUpscaleDisplay();
    if (player.hasFile) void apply();
    // The switch left on from an earlier run: the driver's peak, for the label.
    void refreshUpscaleApplied();
  });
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

/// The last read of the display started and the last taken: the Windows host
/// answers from a task, so a slow read may finish after a newer one.
let displayAsked = 0;
let displayTaken = 0;

/**
 * Read the display: its size, which the driver upscalers enlarge to, and its
 * HDR state, for the SDR-to-HDR switch. Nothing is asked on a machine whose
 * driver has neither.
 * The viewer's "HDR output" setting is mpv's `target-colorspace-hint`, which
 * the host reads as that choice (`no` is SDR on any display).
 */
export async function refreshUpscaleDisplay() {
  const { rtx, rtxHdr, intel } = upscale.caps;
  if (!rtx && !rtxHdr && !intel) return;
  const seq = ++displayAsked;
  const [st, hint, mon] = await Promise.all([
    rtxHdr ? hdrStatus() : null,
    rtxHdr ? getProperty('target-colorspace-hint', 'string').catch(() => null) : null,
    currentMonitor().catch(() => null),
  ]);
  if (seq < displayTaken) return;
  displayTaken = seq;
  const was = upscale.display;
  // What a read could not say stays as it was: not knowing is not a change.
  const next = {
    hdrCapable: st ? st.supported : was.hdrCapable,
    hdrOutput: st ? st.enabled && hint !== 'no' : was.hdrOutput,
    w: mon ? mon.size.width : was.w,
    h: mon ? mon.size.height : was.h,
  };
  if (next.hdrCapable === was.hdrCapable && next.hdrOutput === was.hdrOutput && next.w === was.w && next.h === was.h) return;
  upscale.display = next;
  if (player.hasFile) void apply();
}

let appliedAsked = 0;

/**
 * Ask the host whether the driver really applies what is switched on here.
 * Asked when one of the two is chosen and when the picture panel opens, since
 * the viewer may flip the switch in the NVIDIA app while the player runs;
 * nothing is asked with neither in use. The same answer carries the peak the
 * conversion is set to there, and a new one relabels the picture.
 */
export async function refreshUpscaleApplied() {
  const rtx = upscale.mode === 'rtx';
  const hdr = upscale.hdr && upscale.caps.rtxHdr;
  if (!rtx && !hdr) return;
  const seq = ++appliedAsked;
  const st = await systemUpscalersActive();
  if (seq !== appliedAsked) return;
  // The same answer again is no news: a new object would wake everything that
  // reads it (the RTX plate among them) for nothing.
  if (st.rtx !== upscale.applied.rtx || st.rtxHdr !== upscale.applied.rtxHdr) {
    upscale.applied = { rtx: st.rtx, rtxHdr: st.rtxHdr };
    // The grain filter follows an upscaler that really runs.
    if (player.hasFile) void apply();
  }
  if (st.rtxHdrPeak !== upscale.hdrPeak) {
    upscale.hdrPeak = st.rtxHdrPeak;
    if (player.hasFile) void apply();
  }
}

/// How often the display is asked while the switch is on and a file plays:
/// Windows HDR can be turned on and off under the player (Win+Alt+B), and a
/// conversion left in for an SDR display is a picture drawn for the wrong one.
const DISPLAY_POLL_MS = 3000;

/// How often our VideoToolbox filter is asked what it is doing while the Apple
/// mode is in force: it starts its session off the decoder's thread and passes
/// frames meanwhile, and it can give up on a file (an error from the system).
const APPLE_POLL_MS = 1000;

/// Read `vf-metadata/fpvpp`: the filter's state and why it passes frames.
async function refreshApple() {
  if (upscale.mode !== 'apple' || !player.hasFile || !sentFilter) {
    if (upscale.apple.state) upscale.apple = { state: '', reason: '' };
    return;
  }
  const [state, reason] = await Promise.all([
    getProperty(`vf-metadata/${VPP_LABEL}/state`, 'string').catch(() => null),
    getProperty(`vf-metadata/${VPP_LABEL}/reason`, 'string').catch(() => null),
  ]);
  const next = { state: state ?? '', reason: reason ?? '' };
  if (next.state !== upscale.apple.state || next.reason !== upscale.apple.reason) upscale.apple = next;
}

/// Started by the page; returns the stop.
export function initUpscaleDisplayWatch(): () => void {
  const timer = setInterval(() => {
    if (!player.hasFile) return;
    // The display decides two things: whether the conversion has an HDR output
    // to write to, and the size a driver upscaler enlarges to (a window moved
    // from a 4K display to a 1080p one would keep making four times the pixels).
    const scaled = upscale.mode === 'rtx' || upscale.mode === 'intel';
    if (scaled || (upscale.hdr && upscale.caps.rtxHdr)) void refreshUpscaleDisplay();
    // The source's size and transfer reach this module through the page's
    // `property` hook, which a mirror repaired by `resyncState` does not call:
    // a lost event would leave the wrong list in until the next file. Sends
    // nothing when nothing changed.
    void apply();
  }, DISPLAY_POLL_MS);
  const apple = setInterval(() => {
    if (upscale.caps.apple) void refreshApple();
  }, APPLE_POLL_MS);
  return () => {
    clearInterval(timer);
    clearInterval(apple);
  };
}

/**
 * Give mpv the shader list the mode calls for on this source. `clr` then
 * `append` rather than one `set`, because `set` splits its value on the
 * platform's path separator and `append` takes one path whole, whatever it
 * contains.
 */
async function applyShader() {
  // The generative model is decided by the frame's size, which is 0x0 until
  // the decoder has said: until then the list is empty, so the first frame
  // compiles nothing that the real size would replace a moment later.
  const shader = shaderToSend(upscale.mode, upscale.model, player.decoded);
  // A demo's shader list is its own (demo.svelte.ts): the backdrop is drawn by it.
  if (demo.on) return;
  // With the conversion the filter's output is RGB, wanted is what decides it:
  // the format is the filter's whether or not the driver then converts.
  const denoise = upscale.denoiseActive ? (upscale.hdrActive ? 'rgb' : 'yuv') : null;
  const files = shaderFiles(shader, denoise);
  const key = files.join('|');
  if (upscale.userShaders || !shaderDir || sent === key) return;
  sent = key;
  try {
    await command('change-list', ['glsl-shaders', 'clr', '']);
    for (const file of files) {
      await command('change-list', ['glsl-shaders', 'append', await join(shaderDir, file)]);
    }
    upscale.given = shader ?? (denoise ? 'denoise' : null);
  } catch (e) {
    sent = undefined;
    console.warn('upscaler: mpv refused the shader list:', e);
  }
}

/**
 * Give mpv the video-processor filter the mode and the HDR switch call for,
 * and with the conversion the label of its peak (`@fpvppmax`) right after it.
 * `vf add` with a label replaces the filter that carries it, so a change of
 * mode is one rebuild of the chain; `vf remove` of a label that is not there
 * is harmless (`vfCommands`).
 */
async function applyFilter() {
  // VideoToolbox's scaler waits for the size like the generative model: a file
  // whose size is not known yet keeps what the last one had (`vf` outlives
  // `loadfile`), so a season of 480p episodes is never rebuilt between two.
  const fits = upscale.mode === 'apple' ? upscale.appleFits : true;
  if (fits === null && sentFilter !== undefined) return;
  const filter = vppFilter(upscale.mode, upscale.hdrActive, upscale.systemScale, player.sourceTransfer, fits ?? true);
  const chain = vppChain(filter, vppPeakFilter(filter, upscale.hdrPeak));
  if (sentFilter === chain) return;
  // Nothing of ours was ever put in on a machine that has neither.
  if (sentFilter === undefined && !chain && !upscale.caps.rtx && !upscale.caps.intel && !upscale.caps.rtxHdr && !upscale.caps.apple) {
    sentFilter = null;
    return;
  }
  const prev = sentFilter;
  sentFilter = chain;
  try {
    for (const args of vfCommands(prev, chain)) await command('vf', args);
  } catch (e) {
    sentFilter = undefined;
    console.warn('upscaler: mpv refused the video-processor filter:', e);
  }
}

/// One change at a time. A send is several awaited commands, and a second
/// change begun while the first is between its `clr` and its `append` would
/// have its own `clr` land first: the list would end with the first change's
/// shader while `sent` says the second's.
let queue: Promise<void> = Promise.resolve();

function apply(): Promise<void> {
  queue = queue.then(async () => {
    await applyShader();
    await applyFilter();
  });
  return queue;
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

/// The decoder reported the frame's size, which decides what the generative
/// model puts in, or its transfer, which decides whether there is anything to
/// convert to HDR. From the page's `property` hook, on `video-params/w`, `/h`
/// and `/gamma`.
export function upscaleSourceChanged() {
  if (player.hasFile) void apply();
}

/// Write the mode on screen to the scope on screen.
function save(path: string) {
  if (upscale.scope === 'folder') {
    writeUpscale(path, 'file', null);
    writeUpscale(path, 'folder', upscale.chosen === 'off' ? null : upscale.chosen);
  } else {
    writeUpscale(path, 'file', fileRecord(upscale.chosen, upscaleScopes(path).folder));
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
  upscale.chosen = r.mode;
  upscale.scope = r.scope;
  void refreshUpscaleDisplay();
  void apply();
}

export function setUpscale(mode: UpscaleMode) {
  const path = player.filePath;
  if (!player.hasFile || !path) return;
  // The shader list is the viewer's own; a system upscaler is not a shader.
  if (upscale.userShaders && !isSystemMode(mode) && mode !== 'off') return;
  if (!upscale.offered.includes(mode)) return;
  upscale.chosen = mode;
  void apply();
  void refreshUpscaleApplied();
  save(path);
}

/// Which network `anime` runs, for every file.
export function setAnimeModel(model: AnimeModel) {
  if (model === upscale.model) return;
  upscale.model = model;
  store(MODEL_KEY, model);
  if (player.hasFile) void apply();
}

/// The SDR-to-HDR switch, for every file.
export function setRtxHdr(on: boolean) {
  if (!upscale.caps.rtxHdr || on === upscale.hdr) return;
  upscale.hdr = on;
  store(HDR_KEY, on ? '1' : '0');
  void refreshUpscaleDisplay();
  void refreshUpscaleApplied();
  if (player.hasFile) void apply();
}

/// The grain filter after a driver upscaler, for every file.
export function setDenoise(on: boolean) {
  if (on === upscale.denoise) return;
  upscale.denoise = on;
  store(DENOISE_KEY, on ? '1' : '0');
  if (player.hasFile) void apply();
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
  const mode = upscale.mode;
  if (mode === 'apple') return appleStatus();
  if (mode === 'rtx' || mode === 'intel') {
    if (isHdrTransfer(player.sourceTransfer)) return t('upscale.system_hdr_source');
    if (mode === 'rtx' && rtxTakes(player.decoded) === false) return t('upscale.rtx_size');
    if (!upscale.systemScale) return t('upscale.idle_screen');
    if (mode === 'rtx' && upscale.applied.rtx === false) return t('upscale.rtx_not_applied');
    return t(`upscale.${mode}_note`);
  }
  const ratio = upscale.ratio;
  if (upscale.engaged && ratio) return t('upscale.engaged', { ratio: factor(ratio) });
  return t(fullscreen ? 'upscale.idle_screen' : 'upscale.idle_window');
}

/// The Apple mode's line: what the filter says, or why it was left out.
function appleStatus(): string {
  const max = upscale.caps.appleMax;
  const trc = player.sourceTransfer;
  if (trc === 'pq' || trc === 'hlg') return t('upscale.apple_hdr');
  if (upscale.appleFits === false && max) return t('upscale.apple_too_large', { size: `${max.w}×${max.h}` });
  const { state, reason } = upscale.apple;
  if (state === 'active') return t('upscale.apple_active');
  if (state === 'starting') return t('upscale.apple_starting');
  if (state === 'passthrough') {
    if (reason === 'hdr') return t('upscale.apple_hdr');
    if (reason === 'size' && max) return t('upscale.apple_too_large', { size: `${max.w}×${max.h}` });
    if (reason === 'format') return t('upscale.apple_format');
    return t('upscale.apple_failed');
  }
  return t('upscale.apple_note');
}

/// Said beside the status when the generative model is standing in as the
/// light one, null otherwise.
export function upscaleNote(): string | null {
  return upscale.mode === 'anime' && upscale.model === 'detail' && upscale.shader === 'anime'
    ? t('upscale.detail_fallback')
    : null;
}

/// What the SDR-to-HDR row says under itself: converting, or why not.
export function rtxHdrStatus(): string | null {
  if (!upscale.hdr) return null;
  if (!upscale.display.hdrOutput) return t(upscale.display.hdrCapable ? 'upscale.hdr_needs_output' : 'upscale.hdr_needs_display');
  const trc = player.sourceTransfer;
  if (isHdrTransfer(trc)) return t('upscale.hdr_source_hdr');
  if (upscale.applied.rtxHdr === false) return t('upscale.hdr_not_applied');
  return null;
}

/// The hotkey: the next mode, and a popup saying which and whether it runs.
export function cycleUpscale() {
  if (!player.hasFile) return;
  // With the shader list the viewer's own, the hotkey walks what is left.
  const offered = upscale.userShaders ? upscale.offered.filter((m) => m === 'off' || isSystemMode(m)) : upscale.offered;
  if (offered.length < 2) {
    showOsd(t('upscale.title'), { sub: t('upscale.user_conf') });
    return;
  }
  setUpscale(nextUpscale(upscale.mode, offered));
  const label = upscaleModeLabel(upscale.mode);
  const idle = !!upscale.shader && !upscale.engaged;
  showOsd(t('upscale.title'), { sub: idle ? t('upscale.osd_idle', { mode: label }) : label });
}
