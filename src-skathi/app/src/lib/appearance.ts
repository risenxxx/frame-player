/**
 * The look of the interface as five linked choices, pure.
 *
 * A theme, the control bar's style, where the seek preview sits, where the
 * bar's transport stands and how dense the bar is. Each is either **picked** by the viewer or
 * **follows**: until somebody picks a value by hand, a choice takes whichever
 * value fits the ones above it, and moves when they move. Picking the minimal
 * theme takes the bar and the preview with it; a preview picked by hand stays
 * where it was put through every later change of theme.
 *
 * The chain is one way, theme → bar → preview, transport and density, so
 * resolving it is one pass and cannot loop: the theme has a constant default,
 * the bar follows the theme, and the other three follow the **bar in force**
 * (not the theme), because a preview's place and a layout are properties of
 * the bar they are drawn in.
 *
 * The transport's place and the density were one choice of three (`centered`,
 * `left`, `compact`) until they were seen to be two questions: a compact bar
 * has a transport too, and it can stand in the middle or first. A profile
 * stored with the one choice is read as the two (`parsePicks`).
 *
 * Only picks are stored. A value that follows is not written anywhere, so a
 * later version may change what follows what without overriding anybody.
 *
 * Not every value exists under every bar: the classic bar has no edge for a
 * preview to sit across. A pick the bar in force cannot show is kept and not
 * applied; it comes back with a bar that can.
 */

export const THEMES = ['glass', 'matte', 'minimal'] as const;
export type Theme = (typeof THEMES)[number];

export const BAR_STYLES = ['glass', 'matte', 'minimal'] as const;
export type BarStyle = (typeof BAR_STYLES)[number];

export const PREVIEW_PLACES = ['above', 'near', 'overlap'] as const;
export type PreviewPlace = (typeof PREVIEW_PLACES)[number];

/// Where previous / play / next stand. `centered`: in the middle of the row,
/// the volume to their left; `left`: first, the volume after them.
export const TRANSPORTS = ['centered', 'left'] as const;
export type Transport = (typeof TRANSPORTS)[number];

/// How much room the bar takes. `regular`: the times on a line of their own
/// above the seekbar; `compact`: the times at the seekbar's two ends and the
/// row of controls closer under it.
export const DENSITIES = ['regular', 'compact'] as const;
export type Density = (typeof DENSITIES)[number];

export interface Appearance {
  theme: Theme;
  bar: BarStyle;
  preview: PreviewPlace;
  transport: Transport;
  density: Density;
}

export type AppearanceKey = keyof Appearance;
export const APPEARANCE_KEYS = [
  'theme',
  'bar',
  'preview',
  'transport',
  'density',
] as const satisfies readonly AppearanceKey[];

/// What the viewer picked by hand; a key that is absent follows.
export type Picks = Partial<Appearance>;

export const VALUES: { [K in AppearanceKey]: readonly Appearance[K][] } = {
  theme: THEMES,
  bar: BAR_STYLES,
  preview: PREVIEW_PLACES,
  transport: TRANSPORTS,
  density: DENSITIES,
};

/// What the host can draw. Without a panel bar (version 1's window, or a host
/// started with the glass off) there is one look, and everything resolves to it.
export interface Caps {
  panel: boolean;
}

export const DEFAULT_THEME: Theme = 'glass';

// ---- The rule table ---------------------------------------------------------

const BAR_FOR_THEME: Record<Theme, BarStyle> = {
  glass: 'glass',
  matte: 'matte',
  minimal: 'minimal',
};

/// Above the bar on every bar (the owner, task 14: `near` was the panels' until then). Only picks
/// are stored, so a viewer who never picked a place follows this to `above` too.
const PREVIEW_FOR_BAR: Record<BarStyle, PreviewPlace> = {
  glass: 'above',
  matte: 'above',
  minimal: 'above',
};

/// No bar implies a layout of its own today; the two tables are the place for one.
const TRANSPORT_FOR_BAR: Record<BarStyle, Transport> = {
  glass: 'centered',
  matte: 'centered',
  minimal: 'centered',
};

const DENSITY_FOR_BAR: Record<BarStyle, Density> = {
  glass: 'regular',
  matte: 'regular',
  minimal: 'regular',
};

/// Whether the bar in force can show this value.
export function available<K extends AppearanceKey>(key: K, value: Appearance[K], bar: BarStyle, caps: Caps): boolean {
  if (key === 'theme' || key === 'bar') return caps.panel || value === 'minimal';
  const panel = bar !== 'minimal';
  // The classic bar has no edge: the preview is above it, whole.
  if (key === 'preview') return panel || value === 'above';
  // Every bar a host with looks draws has both transports and both densities,
  // the classic one too: its rows are flex rows like the panel's. A host with
  // one look (version 1's window) draws its bar as it always has.
  return caps.panel || value === 'centered' || value === 'regular';
}

function pick<K extends AppearanceKey>(picks: Picks, key: K): Appearance[K] | undefined {
  const v = picks[key];
  return v !== undefined && (VALUES[key] as readonly string[]).includes(v) ? v : undefined;
}

/** The values in force, from the picks. */
export function resolve(picks: Picks, caps: Caps = { panel: true }): Appearance {
  const usable = <K extends AppearanceKey>(key: K, bar: BarStyle): Appearance[K] | undefined => {
    const v = pick(picks, key);
    return v !== undefined && available(key, v, bar, caps) ? v : undefined;
  };
  const theme = caps.panel ? (usable('theme', 'minimal') ?? DEFAULT_THEME) : 'minimal';
  const bar = caps.panel ? (usable('bar', 'minimal') ?? BAR_FOR_THEME[theme]) : 'minimal';
  const transport = usable('transport', bar) ?? TRANSPORT_FOR_BAR[bar];
  const density = usable('density', bar) ?? DENSITY_FOR_BAR[bar];
  let preview = usable('preview', bar) ?? PREVIEW_FOR_BAR[bar];
  // `overlap` writes two lines of text between the bar's top edge and the
  // seekbar, and a compact bar has no such room: the place steps back to the
  // one the bar would give, and returns with a density that has the room.
  if (preview === 'overlap' && density === 'compact') preview = PREVIEW_FOR_BAR[bar];
  return { theme, bar, preview, transport, density };
}

/** What a choice would be if it followed: the value its reset returns it to. */
export function followed<K extends AppearanceKey>(picks: Picks, key: K, caps: Caps = { panel: true }): Appearance[K] {
  const rest = { ...picks };
  delete rest[key];
  return resolve(rest, caps)[key];
}

/** Whether a choice follows (nothing picked for it). */
export function follows(picks: Picks, key: AppearanceKey): boolean {
  return pick(picks, key) === undefined;
}

/** The picks with one more. Picking never touches another key. */
export function withPick<K extends AppearanceKey>(picks: Picks, key: K, value: Appearance[K]): Picks {
  return { ...picks, [key]: value };
}

/** The picks with one returned to following. */
export function withoutPick(picks: Picks, key: AppearanceKey): Picks {
  const rest = { ...picks };
  delete rest[key];
  return rest;
}

// ---- Storage ----------------------------------------------------------------

export const APPEARANCE_KEY = 'frameplayer.appearance';
/// The seek preview's place as the build before the linked choices kept it:
/// written only on a click, so its presence was already a pick.
export const LEGACY_PREVIEW_KEY = 'frameplayer.previewPlace';

/** Stored text to picks; anything that is not a known value is no pick. */
export function parsePicks(text: string | null): Picks {
  if (!text) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (!raw || typeof raw !== 'object') return {};
  const out: Picks = {};
  for (const key of APPEARANCE_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === 'string' && (VALUES[key] as readonly string[]).includes(v)) {
      (out as Record<string, string>)[key] = v;
    }
  }
  return { ...splitLayout((raw as Record<string, unknown>).layout), ...out };
}

/**
 * The one layout choice of the first builds with looks, as the two it became.
 * What the viewer saw stays: `compact` was a compact bar with the transport
 * in the middle, and the middle is where the transport follows to, so only
 * the density is a pick; `left` and `centered` were picks of the transport on
 * a regular bar, which is where the density follows to. A key of the new
 * shape beside it wins (the caller spreads it over this).
 */
export function splitLayout(layout: unknown): Picks {
  if (layout === 'compact') return { density: 'compact' };
  if (layout === 'left' || layout === 'centered') return { transport: layout };
  return {};
}

export function serializePicks(picks: Picks): string {
  const out: Record<string, string> = {};
  for (const key of APPEARANCE_KEYS) {
    const v = pick(picks, key);
    if (v !== undefined) out[key] = v;
  }
  return JSON.stringify(out);
}

/**
 * The picks of a profile written before the linked choices.
 *
 * What such a viewer sees must not change: each value they had becomes a pick
 * **only where it differs** from what the choice would resolve to anyway, so
 * a viewer on the defaults keeps following and one who moved something keeps
 * it. `legacy` is whatever the old keys held; unknown values are no value.
 */
export function migrate(legacy: Partial<Record<AppearanceKey, string | null>>, caps: Caps = { panel: true }): Picks {
  let picks: Picks = {};
  // In the chain's own order: whether a later value differs depends on the
  // earlier picks.
  for (const key of APPEARANCE_KEYS) {
    const v = legacy[key];
    if (typeof v !== 'string' || !(VALUES[key] as readonly string[]).includes(v)) continue;
    if (resolve(picks, caps)[key] !== v) picks = { ...picks, [key]: v };
  }
  return picks;
}
