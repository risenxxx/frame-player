<script lang="ts">
  /// The accent: a row of swatches, the system's colour and one of the viewer's own, which opens two
  /// sliders under the row. Two hosts, the Appearance tab of the settings and onboarding's panel, and
  /// in both a radio group: one stop for Tab, the arrows choose.
  ///
  /// The system's swatch is there only while the host says a colour.
  import { ACCENTS, ACCENT_IDS, accentOfHue, accentOfSystem, type AccentChoice } from '$lib/accent';
  import { accent, chooseAccent, setOwnAccent } from '$lib/accent.svelte';
  import { t } from '$lib/i18n.svelte';

  interface Props {
    /// Onboarding's panel: the sliders side by side, and their place kept while they are not shown, so
    /// that the panel's height is one.
    tight?: boolean;
    /// The element that names the group.
    labelledby: string;
  }

  let { tight = false, labelledby }: Props = $props();

  const choices = $derived<AccentChoice[]>([...ACCENT_IDS, ...(accent.system ? (['system'] as const) : []), 'own']);
  /// What is chosen, for a system that stopped saying its colour as well: something has to be the stop.
  const chosen = $derived(choices.includes(accent.pick.choice) ? accent.pick.choice : choices[0]);

  let row = $state<HTMLElement | null>(null);

  function onKey(e: KeyboardEvent) {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.code];
    const to =
      e.code === 'Home' ? 0 : e.code === 'End' ? choices.length - 1 : by ? (choices.indexOf(chosen) + by + choices.length) % choices.length : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    chooseAccent(choices[to]);
    row?.querySelectorAll<HTMLElement>('[role=radio]')[to]?.focus();
  }

  const WHEEL = 'conic-gradient(#ff422f, #feca00, #00d060, #00c8e8, #3d50ff, #f338eb, #ff422f)';
  function swatch(c: AccentChoice): string {
    if (c === 'own') return WHEEL;
    if (c !== 'system') return ACCENTS[c].fill;
    return `linear-gradient(135deg, ${accentOfSystem(accent.system ?? '#888888').fill} 50%, #8b8b96 50%)`;
  }

  // The sliders' own colours: every hue as it would come out, and this hue from pale to full. Computed
  // when the sliders are first shown.
  let hues: string | undefined;
  function hueTrack(): string {
    hues ??= `linear-gradient(to right, ${Array.from({ length: 13 }, (_, i) => accentOfHue(i * 30, 1).fill).join(', ')})`;
    return hues;
  }
  const levelTrack = (hue: number) => `linear-gradient(to right, ${accentOfHue(hue, 0).fill}, ${accentOfHue(hue, 1).fill})`;
</script>

<div class="accent" class:tight>
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="accent-row" role="radiogroup" aria-labelledby={labelledby} onkeydown={onKey} bind:this={row}>
    {#each choices as c (c)}
      <button
        class="accent-swatch"
        class:sel={chosen === c}
        role="radio"
        aria-checked={chosen === c}
        tabindex={chosen === c ? 0 : -1}
        aria-label={t(`accent.${c}`)}
        data-tip={t(`accent.${c}`)}
        onclick={() => chooseAccent(c)}
      >
        <span class="accent-dot" style:background={swatch(c)}></span>
      </button>
    {/each}
  </div>
  {#if chosen === 'own'}
    <div class="accent-own">
      <input
        type="range"
        min="0"
        max="359"
        step="1"
        value={accent.pick.hue}
        aria-label={t('accent.hue')}
        data-tip={t('accent.hue')}
        style:--track={hueTrack()}
        oninput={(e) => setOwnAccent({ hue: Number(e.currentTarget.value) })}
      />
      <input
        type="range"
        min="0"
        max="100"
        step="1"
        value={Math.round(accent.pick.level * 100)}
        aria-label={t('accent.level')}
        data-tip={t('accent.level')}
        style:--track={levelTrack(accent.pick.hue)}
        oninput={(e) => setOwnAccent({ level: Number(e.currentTarget.value) / 100 })}
      />
    </div>
  {:else if tight}
    <div class="accent-own"></div>
  {/if}
</div>

<style>
  /* The discs stand on the text's edge; the rings reach past it. */
  .accent-row {
    display: flex;
    gap: 2px;
    margin: 0 -4px;
  }

  .tight .accent-row {
    gap: 0;
    justify-content: space-between;
  }

  .accent-swatch {
    flex: none;
    width: 28px;
    height: 28px;
    padding: 2px;
    border: 2px solid transparent;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
  }

  .accent-swatch:hover {
    border-color: var(--line-hi);
  }

  .accent-swatch.sel {
    border-color: #f4f4f8;
  }

  .accent-dot {
    display: block;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
  }

  .accent-own {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
    max-width: 420px;
    padding: 14px 0 6px;
  }

  .tight .accent-own {
    flex-direction: row;
    align-items: center;
    gap: 16px;
    height: 28px;
    padding: 8px 0 0;
  }

  /* The band under the pointer holds the hovered thumb (22.5px) and no more: stacked, the two
     sliders' middles are 22px apart, and a taller band took the top of the next one's. The margins
     give the rows the 8px line's height back (app.css, the range skin). The line is the track part,
     its colours the script's (`--track`). */
  .accent-own input {
    width: 100%;
    min-width: 0;
    height: 22px;
    margin-top: -7px;
    margin-bottom: -7px;
  }

  .accent-own input::-webkit-slider-runnable-track {
    height: 8px;
    border-radius: 4px;
    background: var(--track);
  }

  .tight .accent-own input {
    flex: 1 1 0;
  }

  .accent-own input::-webkit-slider-thumb {
    width: 18px;
    height: 18px;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
  }
</style>
