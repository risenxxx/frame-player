/**
 * How finely the demo's backdrop is drawn: the size and rate of the synthetic
 * source under it, which shader draws the sun, and that shader's options.
 * Pure: the demo asks, the host's `FPUI_ONBOARDING_SUN` may answer otherwise.
 */

export interface Sun {
  /// The synthetic source's size. A shader hooked on the source runs once per
  /// pixel of it; one hooked on the output ignores it.
  width: number;
  height: number;
  /// The source's frame rate: the backdrop's clock, and how often it is drawn.
  fps: number;
  /// The shader's file in the resources' `shaders/`, or an absolute path.
  shader: string;
  /// More options for the shader (`name=value,...`), after the demo's own.
  opts: string;
}

export const SUN_SOURCE = 'onboarding-sun.glsl';
export const SUN_DETAIL = 'onboarding-sun-detail.glsl';

const BASE: Sun = { width: 1280, height: 720, fps: 30, shader: SUN_SOURCE, opts: '' };

/**
 * The named levels.
 * - `detail` (the default): the slow structure at the source's 1280x720, the
 *   fine layers and every edge per window pixel, so the picture is as sharp
 *   as the window is large and costs by its size.
 * - `source`: everything at the source's size, scaled to the window as a
 *   video is. What it was until the fullscreen window showed its blocks; the
 *   cheapest, and the one to fall back on.
 * - `1080`, `1440`: `source` from a larger source, for comparing.
 */
export const SUN_LEVELS: Record<string, Partial<Sun>> = {
  detail: { shader: SUN_DETAIL },
  source: {},
  '1080': { width: 1920, height: 1080 },
  '1440': { width: 2560, height: 1440 },
};

export const SUN_DEFAULT = 'detail';

/**
 * The switch's value as a level: a level's name, then any of `size=WxH`,
 * `fps=N`, `shader=<file or path>` and the shader's own `sun_*=value`, comma
 * separated (`1080,fps=60`, `sun_freeze=20`). What it does not understand it
 * ignores, so a typing mistake is the default and not a black window.
 */
export function sunArg(value: string | null | undefined): Sun {
  const sun: Sun = { ...BASE, ...SUN_LEVELS[SUN_DEFAULT] };
  const opts: string[] = [];
  for (const part of (value ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    if (eq < 0) {
      const level = SUN_LEVELS[part.toLowerCase()];
      if (level) Object.assign(sun, BASE, level);
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const v = part.slice(eq + 1).trim();
    if (key === 'size') {
      const m = /^(\d{2,5})x(\d{2,5})$/.exec(v);
      if (m) [sun.width, sun.height] = [Number(m[1]), Number(m[2])];
    } else if (key === 'fps') {
      const n = Number(v);
      if (n >= 1 && n <= 240) sun.fps = n;
    } else if (key === 'shader') {
      if (v) sun.shader = v;
    } else if (/^sun_[a-z_]+$/.test(key) && /^-?[\d.]+$/.test(v)) {
      opts.push(`${key}=${v}`);
    }
  }
  sun.opts = opts.join(',');
  return sun;
}

/// libavfilter's endless black picture of that size and rate.
export function sunPicture(sun: Sun): string {
  return `color=c=black:s=${sun.width}x${sun.height}:r=${sun.fps}`;
}
