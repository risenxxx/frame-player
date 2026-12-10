/**
 * The upscaler's arithmetic, apart from mpv so that it can be tested.
 *
 * **Whether a shader runs is the shader's own decision, made on every frame.**
 * Each pass carries a `//!WHEN` line, and mpv skips the pass when it is false:
 * ArtCNN's is `OUTPUT.w LUMA.w / 1.3 > OUTPUT.h LUMA.h / 1.3 > *`, Anime4K's
 * the same with 1.2. So a picture drawn at its own size, or smaller, is never
 * enlarged and costs nothing, whatever the switch says — which is the common
 * case for a 1080p film on a 1080p screen, and for anything 4K. The panel says
 * which of the two it is (`upscaleRatio`), or the switch would look broken
 * exactly where it does nothing.
 *
 * What the two sides of that comparison are, measured on mpv 0.41 with
 * gpu-next by counting render passes (`vo-passes`) — and two of the answers
 * are not what the names suggest:
 * - `LUMA`/`MAIN` is the **whole decoded plane**: `video-crop` does not change
 *   it. A 1280×720 frame cropped to 640×360 in a 1000×562 window is drawn
 *   1.56 times its size and the shader does not run, because against the
 *   whole frame that window is 0.78.
 * - `OUTPUT` is the **part of the picture inside the window**: `video-zoom`
 *   does not grow it. The same frame at zoom 1 in a 1600×900 window stays
 *   below the threshold (1.25), and runs at 1760×990 (1.375).
 * - The two are compared **per axis in the frame's own orientation**: turned
 *   by 90° the plane's width is measured against the screen's height.
 *   `video-aspect-override` stretches one axis only, and both must clear.
 *
 * `osd-dimensions` gives that window part: the picture's box is its size less
 * the margins, and a margin goes negative when the picture overflows.
 */

/// What enlarges the picture: nothing, a shader of ours (the one for filmed
/// video, the ones for drawn animation), or the graphics driver's own video
/// upscaler, which only some machines have (`SystemUpscalers`).
export type UpscaleMode = 'off' | 'video' | 'anime' | 'rtx' | 'intel' | 'apple';

/// A mode the system carries out: the graphics driver through mpv's
/// `d3d11vpp` filter on Windows, VideoToolbox's super resolution through a
/// filter of our own libmpv (`vtsuperres`) on macOS.
export type SystemMode = 'rtx' | 'intel' | 'apple';

/// Which network `anime` runs: the light one that reconstructs lines, or the
/// generative one that draws detail in. One preference for the whole player,
/// not a record per file: it says which look the viewer likes, and the mode
/// (which a file or a playlist does keep) says where it is wanted.
export type AnimeModel = 'fast' | 'detail';

/// A shader of ours.
export type ShaderMode = 'video' | 'anime' | 'animeDetail';

export const ANIME_MODELS: readonly AnimeModel[] = ['fast', 'detail'];

/**
 * What the driver of the adapter the picture is drawn on accepts, asked of the
 * host once (`systemUpscalers`): RTX Video Super Resolution, RTX Video HDR
 * (SDR into HDR; whether the display is in HDR now is another question, the
 * display's), Intel Video Super Resolution; on macOS, VideoToolbox's super
 * resolution (Apple silicon, macOS 26, and a libmpv that carries our filter).
 */
export interface SystemUpscalers {
  rtx: boolean;
  rtxHdr: boolean;
  intel: boolean;
  apple: boolean;
  /// The largest source VideoToolbox's scaler takes, as the system says
  /// (960x960 on macOS 26); null where there is none.
  appleMax: { w: number; h: number } | null;
}

export const NO_SYSTEM_UPSCALERS: SystemUpscalers = { rtx: false, rtxHdr: false, intel: false, apple: false, appleMax: null };

/// The modes this machine offers, in the order the panel and the hotkey walk
/// them. A system upscaler is listed only where the driver has it.
export function offeredModes(caps: SystemUpscalers): UpscaleMode[] {
  return ['off', 'video', 'anime', ...(caps.rtx ? (['rtx'] as const) : []), ...(caps.intel ? (['intel'] as const) : []), ...(caps.apple ? (['apple'] as const) : [])];
}

export function isSystemMode(mode: UpscaleMode): mode is SystemMode {
  return mode === 'rtx' || mode === 'intel' || mode === 'apple';
}

/**
 * A stored record as a mode, or null for none. Records written before the
 * anime mode had models hold `strong` (the generative network as a mode of its
 * own): that is `anime` now, and the model is the preference's.
 */
export function storedMode(value: unknown): UpscaleMode | null {
  if (value === 'strong') return 'anime';
  return value === 'off' || value === 'video' || value === 'anime' || value === 'rtx' || value === 'intel' || value === 'apple' ? value : null;
}

/// The mode in force here for a mode that was chosen: a record that names a
/// system upscaler this machine does not have (another graphics card, another
/// computer's history) plays with nothing rather than with a filter the driver
/// would ignore. The record itself is left as it is.
export function modeInForce(mode: UpscaleMode, caps: SystemUpscalers): UpscaleMode {
  return isSystemMode(mode) && !caps[mode] ? 'off' : mode;
}

/**
 * The shader for each network and the factor its `//!WHEN` lines demand, copied
 * from the files in `src-skathi/shaders/`.
 *
 * All three are ×2 networks. Measured on an M3 Max into 3400×2000, the GPU time
 * per frame (`vo-passes`, the sum of the averages), for a 720p and a 1080p
 * source: 2.3 / 2.9 ms without a shader; ArtCNN C4F16 DS 7.2 / 8.5; Anime4K CNN
 * M 3.9 / 6.4; Anime4K GAN x2 M 9.9 / 20.7. The heavier members of each family
 * are not a switch: ArtCNN C4F32 is 37 ms at 1080p, Anime4K's Restore GAN UL +
 * GAN x2 M 44 ms and GAN x4 UL 39 ms — past a 24 fps frame on the fastest Mac
 * there is, and an integrated GPU has a fraction of its cores.
 *
 * `video` is the DS variant (trained to denoise and sharpen as it enlarges):
 * the same cost as plain C4F16 and visibly crisper. `animeDetail` is the only
 * one that invents texture rather than reconstructing edges, which is what
 * reads as detail across the whole frame — and it pays for it twice: faces pick
 * up artifacts, since the network was trained on animation, and the invented
 * texture differs from frame to frame (two consecutive frames of a 480p film
 * were 35.4 dB apart in PSNR plain, 33.9 dB with it). Hence `DETAIL_MAX`.
 */
export const UPSCALE_SHADERS: Record<ShaderMode, { file: string; threshold: number }> = {
  video: { file: 'ArtCNN_C4F16_DS.glsl', threshold: 1.3 },
  anime: { file: 'Anime4K_Upscale_CNN_x2_M.glsl', threshold: 1.2 },
  animeDetail: { file: 'Anime4K_Upscale_GAN_x2_M.glsl', threshold: 1.2 },
};

/**
 * The largest source the generative model runs on, by its long and its short
 * side. Its cost follows the source's pixels, 20.7 ms a frame at 1080p on the
 * fastest Mac, and a picture that large has the least to gain from invented
 * detail; above this `anime` runs its light model, so that a playlist mixes
 * 720p and 1080p episodes without either dropping frames or losing the
 * upscaler.
 */
export const DETAIL_MAX = { long: 1280, short: 720 };

/**
 * The shader a mode puts in for this source, or null for none (off, and the
 * system upscalers, which are a filter). A source not measured yet (`w`/`h`
 * zero) takes the model as asked: they arrive from the codec before the first
 * frame, and a later report re-decides.
 */
export function shaderFor(mode: UpscaleMode, model: AnimeModel, plane: { w: number; h: number }): ShaderMode | null {
  if (mode === 'video') return 'video';
  if (mode !== 'anime') return null;
  if (model !== 'detail') return 'anime';
  const long = Math.max(plane.w, plane.h);
  const short = Math.min(plane.w, plane.h);
  return long > DETAIL_MAX.long || short > DETAIL_MAX.short ? 'anime' : 'animeDetail';
}

/**
 * The shader to put in mpv's list now. The generative model waits for the
 * decoded size: `shaderFor` takes a 0x0 plane as small enough, and sending it
 * and then the light one once the size arrives would compile two networks for
 * one file.
 */
export function shaderToSend(mode: UpscaleMode, model: AnimeModel, plane: { w: number; h: number }): ShaderMode | null {
  if (mode === 'anime' && model === 'detail' && (plane.w <= 0 || plane.h <= 0)) return null;
  return shaderFor(mode, model, plane);
}

/**
 * The grain filter that follows a driver upscaler: non-local means, as a
 * shader, so it runs on what the filter chain hands over (the enlarged
 * picture). The driver upscalers sharpen grain along with everything else:
 * on a grainy 400-line episode enlarged to 4K, RTX Video Super Resolution
 * tripled the noise of a flat wall (0.33 to 0.97, the standard deviation of
 * its luma), this shader after it brought it to 0.64 with eyebrows, pores and
 * branches as sharp as before, for 7 W and no late frame on an RTX 5080. Its
 * temporal variant was a little cleaner at twice the board's power; any
 * filter *before* the upscaler was worse (the driver draws new texture from
 * what noise is left, and faces go waxy).
 */
export const DENOISE_SHADER = 'nlmeans.glsl';

/**
 * The same filter for a picture that arrives as RGB. With RTX Video HDR the
 * driver's filter hands over RGB, which has no luma and chroma planes for
 * `nlmeans.glsl` to hook: it loaded and never ran (captures byte-identical
 * with and without it). This copy differs only in its hooks. Measured on the
 * converted picture of the same episode: grain 0.486 to 0.310, patches within
 * 1 % in nits, +14 W (twice the SDR cost: three channels at full size).
 */
export const DENOISE_SHADER_RGB = 'nlmeans-rgb.glsl';

/**
 * Whether the grain filter goes in: the switch is on and a driver upscaler is
 * really enlarging this picture. Never without one: at the same strength a
 * low-resolution picture that nothing sharpened turns to plastic.
 */
export function denoiseWanted(on: boolean, mode: UpscaleMode, systemScale: number | null, rtxApplied: boolean | null): boolean {
  if (!on || systemScale === null) return false;
  if (mode === 'rtx') return rtxApplied !== false;
  return mode === 'intel';
}

/// The files of mpv's shader list, in order: the upscaler's network, or the
/// grain filter (never both: a driver upscaler is a filter, not a shader),
/// `rgb` for the picture the SDR-to-HDR conversion hands over.
export function shaderFiles(shader: ShaderMode | null, denoise: 'yuv' | 'rgb' | null): string[] {
  const files: string[] = [];
  if (shader) files.push(UPSCALE_SHADERS[shader].file);
  // Asked for RGB, the filter still hands over NV12 when the driver refuses
  // the conversion and goes on scaling: both files then, each hooked on planes
  // the other's picture does not have, so exactly one of them runs.
  if (denoise === 'rgb') files.push(DENOISE_SHADER_RGB);
  if (denoise) files.push(DENOISE_SHADER);
  return files;
}

/**
 * Whether VideoToolbox's scaler takes this source: null while the decoder has
 * not said (size 0x0), false for a source larger than the system's limit or
 * an HDR one. Measured on an M3 Max with macOS 26.5: the low-latency scaler,
 * the only one fast enough to play (2-3.5 ms a frame in the player; the full
 * one is x4 only and 156-590 ms), doubles 8-bit SDR video up to 960x960 and nothing
 * larger, so it is for DVD-class sources: 480p, 576p, 540p. Above that the
 * mode steps aside, the filter is not put in, and the panel says why.
 */
export function appleFits(
  caps: SystemUpscalers,
  plane: { w: number; h: number },
  transfer: string | null,
): boolean | null {
  if (!caps.apple || !caps.appleMax) return false;
  if (isHdrTransfer(transfer)) return false;
  if (plane.w <= 0 || plane.h <= 0) return null;
  return plane.w <= caps.appleMax.w && plane.h <= caps.appleMax.h;
}

/// The label our `d3d11vpp` instance carries in mpv's filter list, so that it
/// can be replaced and removed without touching a filter of the viewer's.
export const VPP_LABEL = 'fpvpp';

/// The smallest enlargement a driver upscaler is put in for, and the largest
/// picture it is asked to make.
export const VPP_MIN_SCALE = 1.25;
export const VPP_MAX_OUTPUT = { w: 3840, h: 2160 };

/**
 * The factor `d3d11vpp` enlarges the frame by, or null when the filter should
 * stay out. Fitted to the **display** the window is on, not to the window:
 * the filter's `scale` is a fixed number and changing it rebuilds the chain
 * (measured: 40-90 ms and a dropped frame, a re-decode when paused), so it is
 * chosen once per file and per display and mpv's own scaler brings the result
 * to whatever the window is. Never past 3840×2160 (a 4K source at 2 built a
 * 7680×4320 chain), and not at all below 1.25, where there is nothing to gain.
 */
export function vppScale(
  plane: { w: number; h: number },
  rotate: number,
  display: { w: number; h: number },
): number | null {
  const turned = ((rotate % 180) + 180) % 180 === 90;
  const pw = turned ? plane.h : plane.w;
  const ph = turned ? plane.w : plane.h;
  if (pw <= 0 || ph <= 0 || display.w <= 0 || display.h <= 0) return null;
  const w = Math.min(display.w, VPP_MAX_OUTPUT.w);
  const h = Math.min(display.h, VPP_MAX_OUTPUT.h);
  const s = Math.floor(Math.min(w / pw, h / ph) * 100) / 100;
  return s >= VPP_MIN_SCALE ? s : null;
}

/**
 * The sources RTX Video Super Resolution engages on, measured (an RTX 5080,
 * driver 610): from about 310 lines high (300 no, 320 yes) to 1440, and up to
 * 2560 wide. Outside it the driver accepts the request and scales plainly, so
 * the filter is not put in and the panel says so. Null before the decoder has
 * said the size.
 */
export const RTX_SOURCE = { minH: 320, maxH: 1440, maxW: 2560 };

export function rtxTakes(plane: { w: number; h: number }): boolean | null {
  if (plane.w <= 0 || plane.h <= 0) return null;
  return plane.h >= RTX_SOURCE.minH && plane.h <= RTX_SOURCE.maxH && plane.w <= RTX_SOURCE.maxW;
}

/// PQ and HLG: the picture is HDR as it comes from the file.
export function isHdrTransfer(transfer: string | null): boolean {
  return transfer === 'pq' || transfer === 'hlg';
}

/**
 * The video-processor filter for a system upscaler and for RTX Video HDR, or
 * null for neither. One instance carries both: they are two extensions of the
 * same driver video processor, and two instances would be two copies of every
 * frame.
 *
 * `scale` is `vppScale`'s answer; with none the upscaler is left out. So it is
 * for an HDR source, where the output format becomes a trap either way
 * (measured): without `format=x2bgr10` an HDR10 picture the driver does not
 * upscale comes out green, and with it an SDR picture comes out washed and
 * violet while Windows HDR is on (the driver writes PQ into that format
 * whatever it is asked, and mpv labels it SDR). So no format is named, and
 * only SDR sources are upscaled. With the conversion on, mpv picks the 10-bit
 * output itself and labels it PQ.
 */
export function vppFilter(
  mode: UpscaleMode,
  hdr: boolean,
  scale: number | null,
  transfer: string | null,
  appleOn = true,
): string | null {
  // VideoToolbox's scaler is a filter of its own (`vtsuperres`, our libmpv's: x2 by
  // default), and there is no conversion to pair it with. A source it does
  // not take gets no filter at all (`appleFits`).
  if (mode === 'apple') return appleOn ? `@${VPP_LABEL}:vtsuperres` : null;
  const parts: string[] = [];
  if ((mode === 'rtx' || mode === 'intel') && scale && !isHdrTransfer(transfer)) {
    parts.push(`scale=${scale}`, `scaling-mode=${mode === 'rtx' ? 'nvidia' : 'intel'}`);
  }
  if (hdr) parts.push('nvidia-true-hdr');
  return parts.length ? `@${VPP_LABEL}:d3d11vpp=${parts.join(':')}` : null;
}

/// The label of the second filter that goes in with RTX Video HDR, right after
/// `@fpvpp`: it relabels the converted picture's peak.
export const VPP_PEAK_LABEL = 'fpvppmax';

/// The peak RTX Video HDR converts to when the NVIDIA app's setting cannot be
/// read: the driver's default.
export const RTX_HDR_DEFAULT_PEAK = 650;

/**
 * The filter that labels the converted picture with the driver's own peak, or
 * null when `filter` (`vppFilter`'s answer) does not convert: it is never in
 * without `nvidia-true-hdr`. mpv's `d3d11vpp` tags its output with a 1000-nit
 * peak whatever the driver was set to (the NVIDIA app's "Peak brightness", 650
 * by default; measured, the converted picture tops out at the setting). On a
 * 1000-nit display that changes nothing; on a dimmer one mpv tone-maps the
 * whole picture down for highlights that are not there (a 600-nit target: the
 * sky's median 92 → 75 nits, 89 with the label at 650). `peak` is the setting
 * as the host read it, null when it could not.
 */
export function vppPeakFilter(filter: string | null, peak: number | null): string | null {
  if (!filter || !/[=:]nvidia-true-hdr(:|$)/.test(filter)) return null;
  const nits = peak !== null && Number.isFinite(peak) && peak >= 100 && peak <= 10000 ? Math.round(peak) : RTX_HDR_DEFAULT_PEAK;
  return `@${VPP_PEAK_LABEL}:format=max-luma=${nits}`;
}

/// Our filters as one `vf add` value, in their order; null for none.
export function vppChain(filter: string | null, peakFilter: string | null): string | null {
  return filter ? (peakFilter ? `${filter},${peakFilter}` : filter) : null;
}

/**
 * The `vf` commands that take mpv's list from our chain `prev` (what was last
 * sent; undefined when unknown) to `next` (`vppChain`'s answer). `add` with a
 * label replaces the filter that carries it in place and appends one that is
 * not there, so a whole chain is one command and one rebuild. The peak label
 * leaves first, and alone, whenever the new chain has none: a moment with
 * `@fpvppmax` in and the conversion out would label an SDR picture with an HDR
 * peak. Removing a label that is not there is harmless, so an unknown `prev`
 * removes it.
 */
export function vfCommands(prev: string | null | undefined, next: string | null): string[][] {
  const peakIn = (c: string | null | undefined) => c === undefined || (c !== null && c.includes(`@${VPP_PEAK_LABEL}:`));
  const out: string[][] = [];
  if (peakIn(prev) && !peakIn(next)) out.push(['remove', `@${VPP_PEAK_LABEL}`]);
  out.push(next ? ['add', next] : ['remove', `@${VPP_LABEL}`]);
  return out;
}

/**
 * Whether RTX Video HDR has anything to do: the switch is on, the driver has
 * it, the picture is going out as HDR (Windows HDR on, and the viewer's HDR
 * output not set to SDR), and the source is not HDR already (`transfer` is
 * mpv's `video-params/gamma`; unknown until the first frame, and nothing is
 * added before it is known).
 */
export function hdrConversionWanted(
  on: boolean,
  caps: SystemUpscalers,
  hdrOutput: boolean,
  transfer: string | null,
): boolean {
  if (!on || !caps.rtxHdr || !hdrOutput || !transfer) return false;
  return !isHdrTransfer(transfer);
}

/// `osd-dimensions/{w,h,ml,mr,mt,mb}`: the VO's surface in device pixels and
/// the margins between it and the picture.
export interface OsdBox {
  w: number;
  h: number;
  ml: number;
  mr: number;
  mt: number;
  mb: number;
}

/**
 * How many times the picture is enlarged on each axis, the way the shaders
 * measure it; null with nothing to measure.
 */
export function upscaleRatio(
  osd: OsdBox,
  plane: { w: number; h: number },
  rotate: number,
): { x: number; y: number } | null {
  const w = osd.w - Math.max(0, osd.ml) - Math.max(0, osd.mr);
  const h = osd.h - Math.max(0, osd.mt) - Math.max(0, osd.mb);
  const turned = ((rotate % 180) + 180) % 180 === 90;
  const pw = turned ? plane.h : plane.w;
  const ph = turned ? plane.w : plane.h;
  if (w <= 0 || h <= 0 || pw <= 0 || ph <= 0) return null;
  return { x: w / pw, y: h / ph };
}

/// Whether a shader runs at this ratio.
export function upscaleEngaged(mode: ShaderMode | null, ratio: { x: number; y: number } | null): boolean {
  if (!mode || !ratio) return false;
  const { threshold } = UPSCALE_SHADERS[mode];
  return ratio.x > threshold && ratio.y > threshold;
}

/// What a file plays with: its own choice, else its playlist's, else nothing
/// — and with nothing stored, the panel speaks about this file.
export function resolveUpscale(
  file: UpscaleMode | null,
  folder: UpscaleMode | null,
): { mode: UpscaleMode; scope: 'file' | 'folder'; stored: boolean } {
  if (file) return { mode: file, scope: 'file', stored: true };
  if (folder) return { mode: folder, scope: 'folder', stored: true };
  return { mode: 'off', scope: 'file', stored: false };
}

/**
 * What the file's own record should hold for `mode`. 'off' is a choice worth
 * keeping only when the playlist would otherwise turn the shader on — the one
 * episode of a season that is already sharp enough; anywhere else it is no
 * record at all.
 */
export function fileRecord(mode: UpscaleMode, folder: UpscaleMode | null): UpscaleMode | null {
  return mode === 'off' && (folder ?? 'off') === 'off' ? null : mode;
}

/// The next mode for the hotkey among those this machine offers, wrapping
/// round to off. A mode that is not offered here steps to off.
export function nextUpscale(mode: UpscaleMode, offered: readonly UpscaleMode[]): UpscaleMode {
  const i = offered.indexOf(mode);
  return i < 0 ? 'off' : offered[(i + 1) % offered.length];
}
