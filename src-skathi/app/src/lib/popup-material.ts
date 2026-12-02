/// What a menu in a window of its own is made of, per theme: the ONE place to change it.
///
/// `backdrop` is what the window has behind the page: `acrylic` the system's blur material (macOS: a
/// behind-window blur; Windows: acrylic), `transparent` nothing. `plate` is how much of the theme's own
/// plate colour (`--plate`) covers it: 0.9 over a material keeps the third level of text at 6:1 over a
/// white desktop, which is what the menu inside the window has; under 0.8 it falls below 4.5:1
/// (measured, NOTES of 2026-12-01). The corner and the shadow are the system's and are not set here.
import type { PopupBackdrop } from '$host/popup-menu';
import type { Theme } from '$lib/appearance';

export interface PopupMaterial {
  backdrop: PopupBackdrop;
  plate: number;
}

export const POPUP_MATERIAL: Record<Theme, PopupMaterial> = {
  glass: { backdrop: 'acrylic', plate: 0.9 },
  matte: { backdrop: 'transparent', plate: 1 },
  minimal: { backdrop: 'transparent', plate: 1 },
};

export function popupMaterial(theme: Theme): PopupMaterial {
  return POPUP_MATERIAL[theme] ?? POPUP_MATERIAL.glass;
}

/** The red, green and blue of a CSS colour written as `#rgb`, `#rrggbb[aa]`, `rgb(…)` or `rgba(…)`. */
export function colorRgb(css: string): [number, number, number] | null {
  const v = css.trim();
  if (v.startsWith('#')) {
    const h = v.slice(1);
    if (!/^[0-9a-f]+$/i.test(h)) return null;
    if (h.length === 3 || h.length === 4) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)) as [number, number, number];
    if (h.length === 6 || h.length === 8) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
    return null;
  }
  const m = /^rgba?\(([^)]*)\)$/i.exec(v);
  if (!m) return null;
  const n = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number);
  return n.length === 3 && n.every((x) => Number.isFinite(x)) ? (n as [number, number, number]) : null;
}

/** The theme's plate colour filled to `plate`: the fill of a menu's window. Unreadable: the plate as it is. */
export function plateFill(themePlate: string, plate: number): string {
  const rgb = colorRgb(themePlate);
  if (!rgb) return themePlate.trim();
  return plate >= 1 ? `rgb(${rgb.join(', ')})` : `rgba(${rgb.join(', ')}, ${plate})`;
}

/// One press of an arrow on a picture slider's row, and with Shift.
export const SLIDER_STEP = 1;
export const SLIDER_STEP_BIG = 10;

/** A slider's value after an arrow: left and right by a step, inside the slider's range. */
export function arrowValue(value: number, key: 'ArrowLeft' | 'ArrowRight', big: boolean, min = -100, max = 100): number {
  const step = (big ? SLIDER_STEP_BIG : SLIDER_STEP) * (key === 'ArrowLeft' ? -1 : 1);
  return Math.max(min, Math.min(max, value + step));
}
