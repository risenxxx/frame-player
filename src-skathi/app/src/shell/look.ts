// The look before the viewer's own is known: the root's attributes for the glass bar, the switches
// that set them for a run (`FPUI_GLASS_*`, `FPUI_ONBOARDING*`), and what the host can draw, handed
// to the page (`appearance.svelte.ts`).
import { mpv } from '$host/native';
import { startAccent } from '$lib/accent.svelte';
import { startFaces } from '$lib/face.svelte';
import { demoAudioArg } from '$lib/demo-audio';

import { chapterGapArg } from './chapter-gap';
import { startGlassContent } from './glass-content';
import { seekRangesArg } from './seek-ranges';

/** FPUI_GLASS (prototype): the control bar as a glass panel (Overrides.svelte), drawn by mode. */
export function glassMode(): string {
  const g = mpv.glass();
  if (g) document.documentElement.setAttribute('data-glass', g);
  return g;
}

export function applyLook(g: string): void {
  // The viewer's accent over the sheet's violet, so that the first frame is in it.
  startAccent();
  // The text's face and whose digits stand in it (Settings, Appearance), before the first frame too.
  startFaces();
  // FPUI_GLASS_SEEK_RANGES=<fill|fill-always|edge|line>: how the seekbar on a panel draws what a
  // torrent has on disk (Overrides.svelte, `data-seek-ranges`; seek-ranges.ts). Unset is `fill`.
  document.documentElement.setAttribute('data-seek-ranges', seekRangesArg(mpv.glassEnv('FPUI_GLASS_SEEK_RANGES')));
  // FPUI_GLASS_CHAPTER_GAP=<px>: the width of the gap at a chapter boundary on that seekbar, over the
  // stylesheet's (Overrides.svelte, `--seek-gap`; chapter-gap.ts).
  const chapterGap = chapterGapArg(mpv.glassEnv('FPUI_GLASS_CHAPTER_GAP'));
  if (chapterGap) document.documentElement.style.setProperty('--seek-gap', chapterGap);
  // FPUI_GLASS_SHOWN=1 (glass2): the bar held shown from the start.
  if (mpv.glassEnv('FPUI_GLASS_SHOWN') === '1') document.documentElement.toggleAttribute('data-glass-shown', true);
  // The bar's --shading with the video's picture rectangle (glass-content.ts). FPUI_GLASS_SHADING=<css>
  // (glass4) replaces the effect string, for comparing variants; `@content` in it stands for the rectangle.
  const shading = mpv.glassEnv('FPUI_GLASS_SHADING');
  if (shading) console.log(`[glass] shading ${shading}`);
  // FPUI_GLASS_ISOLATE=0|1|2: a lone bright blob's own darkening (glass-content.ts), 2 unless set.
  // FPUI_GLASS_QUALITY=full|reduced|minimal: the effect's quality tier fixed for the run, `auto` unless set.
  if (g) startGlassContent(mpv, shading, shading ? 'html[data-glass] .osc' : "html[data-glass='slang'] .osc", mpv.glassEnv('FPUI_GLASS_ISOLATE'), mpv.glassEnv('FPUI_GLASS_QUALITY'));
  // FPUI_GLASS_BAR_LAYOUT=symmetric|compact (glass5): Overrides.svelte's bar layouts.
  // Unset with glass on: `v1` (glass7). `current` keeps the classic layout under the glass.
  const barLayout = mpv.glassEnv('FPUI_GLASS_BAR_LAYOUT') || (g ? 'v1' : '');
  if (barLayout) document.documentElement.setAttribute('data-bar', barLayout);
  // FPUI_GLASS_TRANSPORT=center|left (glass8): where prev/play/next sit in the v1 row.
  document.documentElement.setAttribute('data-transport', mpv.glassEnv('FPUI_GLASS_TRANSPORT') === 'left' ? 'left' : 'center');
  // FPUI_GLASS_CONTROLS=clean (glass8): the glass bar's controls without shadows (Overrides.svelte).
  // Unset with glass on: `clean45` (glass9), no shadows and disabled at 45 % with a heavier glyph.
  const ctl = mpv.glassEnv('FPUI_GLASS_CONTROLS') || (g ? 'clean45' : '');
  if (ctl) document.documentElement.setAttribute('data-glass-ctl', ctl);
  // The attributes above are the look before the viewer's own is known, and a developer's switches.
  // From here the look is the page's (appearance.svelte.ts): the theme, the bar's style and its
  // layout, as picked or as they follow one another. A host started with the default glass can draw
  // every bar style; a switch that was set outranks the picks for this run.
  // FPUI_ONBOARDING=always (testing): onboarding at every start without a file, finished or not. A
  // payload built with FP_ONBOARDING=always does the same with no switch set, for a beta that
  // should show it to whoever installs it.
  if (mpv.glassEnv('FPUI_ONBOARDING') === 'always' || __FP_ONBOARDING__ === 'always') {
    void import('$lib/onboarding.svelte').then((o) => (o.onboarding.always = true));
  }
  // FPUI_ONBOARDING_AUDIO: the demo's ambience (demo-audio.ts). Unset, the shipped loop plays; `off`
  // is a silent demo; `drone`, `pad` or `deep` one of the synthetic graphs, to compare it with.
  const demoAudioEnv = mpv.glassEnv('FPUI_ONBOARDING_AUDIO');
  if (demoAudioEnv) void import('$lib/demo.svelte').then((d) => (d.demo.audio = demoAudioArg(demoAudioEnv)));
  // FPUI_ONBOARDING_SUN: how finely the demo's backdrop is drawn (demo-sun.ts): a level's name, and
  // for measuring `size=WxH`, `fps=N`, `shader=<file>` and the shader's own options.
  const demoSunEnv = mpv.glassEnv('FPUI_ONBOARDING_SUN');
  if (demoSunEnv) void Promise.all([import('$lib/demo.svelte'), import('$lib/demo-sun')]).then(([d, s]) => (d.demo.sun = s.sunArg(demoSunEnv)));
  const envBar = mpv.glassEnv('FPUI_GLASS_BAR_LAYOUT');
  const envTransport = mpv.glassEnv('FPUI_GLASS_TRANSPORT');
  void import('$lib/appearance.svelte').then((a) =>
    a.setAppearanceHost({
      panel: true,
      env: {
        ...(g === 'slang' ? {} : { glass: g }),
        ...(envBar ? { bar: envBar } : {}),
        ...(envTransport ? { transport: envTransport } : {}),
      },
    }),
  );
}
