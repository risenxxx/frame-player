<script lang="ts">
  /// The five linked choices of the look (the theme, the control bar's style,
  /// where the seek preview sits, where the transport stands, and the bar's
  /// density as a switch) and the accent, which follows nothing. One
  /// implementation with two hosts: the Appearance tab of the settings, where
  /// each is a row of cards, and onboarding's panel (`tight`), where the player
  /// behind it is the picture, so only the theme has cards and the rest are
  /// segmented.
  ///
  /// A choice that nobody picked follows the ones above it (`appearance.ts`)
  /// and says so with an "auto" mark; one that was picked carries a way back.
  /// A value the bar in force cannot show is there and disabled, so the row
  /// does not change its shape as the theme changes.
  import {
    BAR_STYLES,
    PREVIEW_PLACES,
    THEMES,
    TRANSPORTS,
    available,
    type Appearance,
    type AppearanceKey,
  } from '$lib/appearance';
  import {
    appearance,
    appearanceFollows,
    resetAppearance,
    setAppearance,
  } from '$lib/appearance.svelte';
  import { accent } from '$lib/accent.svelte';
  import AccentPicker from '$lib/components/AccentPicker.svelte';
  import { DEMO_FRAME } from '$lib/demo-frame';
  import { t } from '$lib/i18n.svelte';
  import { mark } from '$lib/settings/mark.svelte';
  import { PREVIEW_TEXTS, seekbarLook, setDragPreview, setPreviewText } from '$lib/seekbar.svelte';

  interface Props {
    /// Onboarding's panel, which shows every choice at once.
    tight?: boolean;
    /// A choice was touched (picked or reset): the host may show what it is about.
    onTouch?: (key: AppearanceKey) => void;
  }

  let { tight = false, onTouch }: Props = $props();

  const look = $derived(appearance.look);

  function choose<K extends AppearanceKey>(key: K, value: Appearance[K]) {
    setAppearance(key, value);
    onTouch?.(key);
  }

  function reset(key: AppearanceKey) {
    resetAppearance(key);
    onTouch?.(key);
  }

  /// The panel offers the two places most bars have; the edge is there while it is the one in force,
  /// and in the settings always.
  const places = $derived(PREVIEW_PLACES.filter((v) => !tight || v !== 'overlap' || look.preview === v));

  function can<K extends AppearanceKey>(key: K, value: Appearance[K]): boolean {
    return available(key, value, look.bar, appearance.caps);
  }
</script>

{#snippet head(key: AppearanceKey, label: string)}
  <div class="look-head">
    <span class="look-label">{label}</span>
    {#if key === 'theme'}
      <!-- Nothing stands above the theme for it to follow. -->
    {:else if appearanceFollows(key)}
      <span class="look-auto">{t('look.auto')}</span>
    {:else}
      <button class="look-reset" onclick={() => reset(key)}>{t('look.reset')}</button>
    {/if}
  </div>
{/snippet}

<!-- A card's picture is the window in small: the demo's sun, one still that is
     already in memory, under the choice as a few plain boxes. `bar` is the
     bar's style. -->
{#snippet themePic(theme: string)}
  <span class="pic">
    <img class="pic-sun" src={DEMO_FRAME} alt="" />
    <span class="pic-menu" data-pic-theme={theme}>
      <span class="pic-text a"></span>
      <span class="pic-text b"></span>
    </span>
    <span class="pic-bar" data-pic-bar={theme}>
      <span class="pic-line"></span>
    </span>
  </span>
{/snippet}

{#snippet previewPic(place: string)}
  <span class="pic">
    <img class="pic-sun" src={DEMO_FRAME} alt="" />
    <span class="pic-bar" data-pic-bar="glass">
      <span class="pic-line"></span>
    </span>
    <span class="pic-thumb" data-pic-place={place}></span>
  </span>
{/snippet}

<!-- The bar itself, for its style and for both layout choices: the three dots are the transport, the
     fourth the rest; each row varies its own value and shows the other as it is
     in force, so a card is the bar that picking it would give. -->
{#snippet layoutPic(bar: string, transport: string, density: string)}
  <span class="pic low">
    <img class="pic-sun" src={DEMO_FRAME} alt="" />
    <span class="pic-bar tall" data-pic-bar={bar} data-pic-transport={transport} data-pic-density={density}>
      <span class="pic-line"></span>
      <span class="pic-dots">
        <span class="pic-dot a"></span>
        <span class="pic-dot b"></span>
        <span class="pic-dot c"></span>
        <span class="pic-dot r"></span>
      </span>
    </span>
  </span>
{/snippet}

<!-- Onboarding's form of a row: the player is the picture. -->
{#snippet segments<K extends AppearanceKey>(key: K, label: string, values: readonly Appearance[K][], name: (v: Appearance[K]) => string)}
  <div class="look-row" role="group" aria-label={label}>
    {@render head(key, label)}
    <div class="segmented">
      {#each values as v (v)}
        <button class="segopt" class:sel={look[key] === v} aria-pressed={look[key] === v} disabled={!can(key, v)} onclick={() => choose(key, v)}>{name(v)}</button>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet accentRow()}
  <div class="look-row" class:set-marked={mark.id === 'look.accent'} data-set="look.accent">
    <div class="look-head">
      <span class="look-label named" id="look-accent">{t('look.accent')}</span>
      <span class="look-auto">{t(`accent.${accent.pick.choice}`)}</span>
    </div>
    <AccentPicker {tight} labelledby="look-accent" />
  </div>
{/snippet}

<div class="look" class:tight>
  <div class="look-row" class:set-marked={mark.id === 'look.theme'} data-set="look.theme" role="group" aria-label={t('look.theme')}>
    {@render head('theme', t('look.theme'))}
    <div class="look-cards">
      {#each THEMES as v (v)}
        <button class="look-card" class:sel={look.theme === v} aria-pressed={look.theme === v} disabled={!can('theme', v)} onclick={() => choose('theme', v)}>
          {@render themePic(v)}
          <span class="look-name">{t(`look.style_${v}`)}</span>
        </button>
      {/each}
    </div>
  </div>

  {#if tight}
    {@render segments('bar', t('look.bar'), BAR_STYLES, (v) => t(`look.style_${v}`))}
    {@render segments('preview', t('look.preview'), places, (v) => t(`set.preview_place_${v}`))}
    {@render segments('transport', t('look.transport'), TRANSPORTS, (v) => t(`look.transport_${v}`))}
  {:else}
  {@render accentRow()}

  <div class="look-row" class:set-marked={mark.id === 'look.bar'} data-set="look.bar" role="group" aria-label={t('look.bar')}>
    {@render head('bar', t('look.bar'))}
    <div class="look-cards">
      {#each BAR_STYLES as v (v)}
        <button class="look-card" class:sel={look.bar === v} aria-pressed={look.bar === v} disabled={!can('bar', v)} onclick={() => choose('bar', v)}>
          {@render layoutPic(v, look.transport, look.density)}
          <span class="look-name">{t(`look.style_${v}`)}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="look-row" class:set-marked={mark.id === 'look.preview'} data-set="look.preview" role="group" aria-label={t('look.preview')}>
    {@render head('preview', t('look.preview'))}
    <div class="look-cards">
      {#each PREVIEW_PLACES as v (v)}
        <button class="look-card" class:sel={look.preview === v} aria-pressed={look.preview === v} disabled={!can('preview', v)} onclick={() => choose('preview', v)}>
          {@render previewPic(v)}
          <span class="look-name">{t(`set.preview_place_${v}`)}</span>
        </button>
      {/each}
    </div>
  </div>

  <!-- The preview's text, stacked or in one row: beside its place, and not one of the linked
       choices (it follows nothing, so no "auto"), nor in onboarding, whose panel is tall enough. -->
  <div class="look-switch" class:set-marked={mark.id === 'look.preview_text'} data-set="look.preview_text" role="group" aria-labelledby="look-preview-text">
    <span class="look-label" id="look-preview-text">{t('look.preview_text')}</span>
    <div class="segmented">
      {#each PREVIEW_TEXTS as v (v)}
        <button class="segopt" class:sel={seekbarLook.previewText === v} aria-pressed={seekbarLook.previewText === v} onclick={() => setPreviewText(v)}>
          {t(`look.preview_text_${v}`)}
        </button>
      {/each}
    </div>
  </div>

  <!-- The preview while the knob is dragged: on or off, so a switch, beside the preview's other two;
       like the text's, it follows nothing. -->
  <div class="look-switch" class:set-marked={mark.id === 'look.drag_preview'} data-set="look.drag_preview">
    <span class="look-label">{t('look.drag_preview')}</span>
    <button
      class="switch"
      class:on={seekbarLook.dragPreview}
      role="switch"
      aria-checked={seekbarLook.dragPreview}
      aria-label={t('look.drag_preview')}
      onclick={() => setDragPreview(!seekbarLook.dragPreview)}
    >
      <span class="switch-knob"></span>
    </button>
  </div>

  <div class="look-row" class:set-marked={mark.id === 'look.transport'} data-set="look.transport" role="group" aria-label={t('look.transport')}>
    {@render head('transport', t('look.transport'))}
    <div class="look-cards">
      {#each TRANSPORTS as v (v)}
        <button class="look-card" class:sel={look.transport === v} aria-pressed={look.transport === v} disabled={!can('transport', v)} onclick={() => choose('transport', v)}>
          {@render layoutPic(look.bar, v, look.density)}
          <span class="look-name">{t(`look.transport_${v}`)}</span>
        </button>
      {/each}
    </div>
  </div>
  {/if}

  <!-- The density: on or off, so a switch. It follows the bar like the rest
       until it is switched by hand, and says so the same way: the "auto" mark
       while it follows, the way back once it does not. -->
  <div class="look-switch" class:set-marked={mark.id === 'look.compact'} data-set="look.compact">
    <span class="look-label">{t('look.compact')}</span>
    {#if appearanceFollows('density')}
      <span class="look-auto">{t('look.auto')}</span>
    {:else}
      <button class="look-reset" onclick={() => reset('density')}>{t('look.reset')}</button>
    {/if}
    <button
      class="switch"
      class:on={look.density === 'compact'}
      role="switch"
      aria-checked={look.density === 'compact'}
      aria-label={t('look.compact')}
      disabled={!can('density', look.density === 'compact' ? 'regular' : 'compact')}
      onclick={() => choose('density', look.density === 'compact' ? 'regular' : 'compact')}
    >
      <span class="switch-knob"></span>
    </button>
  </div>

  {#if tight}{@render accentRow()}{/if}
</div>

<style>
  .look {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .look-row,
  .look-switch {
    border-radius: var(--r1);
  }

  .look-head {
    display: flex;
    align-items: center;
    height: 18px;
    margin-bottom: 4px;
  }

  .look-label {
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    margin-right: auto;
  }

  /* The name of what is chosen, beside the label. */
  .look-label.named {
    margin-right: 8px;
  }

  /* Following: a quiet word, not a control. */
  .look-auto {
    color: var(--fg3);
    font-size: 12px;
  }

  .look-reset {
    background: transparent;
    border: none;
    padding: 2px 0;
    color: var(--accent-text);
    font-size: 12px;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .look-reset:hover {
    color: var(--fg);
  }

  .look-cards {
    display: flex;
    gap: 8px;
  }

  /* The switch's row: the label, the mark or the way back, the switch. */
  .look-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 24px;
  }

  .look-card {
    flex: 1 1 0;
    min-width: 0;
    display: block;
    padding: 0;
    background: var(--card);
    border: 1.5px solid var(--line);
    border-radius: var(--r1);
    color: var(--fg2);
    overflow: hidden;
    cursor: pointer;
  }

  .look-card:hover {
    background: var(--card-hover);
  }

  .look-card.sel {
    border-color: var(--accent-hi);
    color: #ffffff;
  }

  .look-card.sel .look-name {
    font-weight: 600;
  }

  .look-card:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .look-card:disabled:hover {
    background: var(--card);
  }

  .look-name {
    display: block;
    padding: 4px 2px 5px;
    font-size: 12px;
    line-height: 16px;
    text-align: center;
  }

  .pic {
    position: relative;
    display: block;
    height: 58px;
    /* The disc's own darkest tone, for whatever a fraction of a pixel leaves uncovered. */
    background: #6b2208;
    overflow: hidden;
  }

  .pic.low {
    height: 46px;
  }

  /* The disc's face, edge to edge of the card: the frame at three times the card's width, its part
     inside the disc (from 23 to 57 % across, from 22 % down), so no sky and no edge of the frame is
     ever in the card, whatever its width or height (the owner, 2026-12-02: the dark sky over the limb
     read as a black edge along the card's top). `translateY` is of the picture's own height. */
  .pic-sun {
    position: absolute;
    top: 0;
    left: -70%;
    width: 300%;
    height: auto;
    transform: translateY(-22%);
  }

  .pic-bar {
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: 5px;
    height: 17px;
    border-radius: 5px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 7px;
  }

  .pic-bar.tall {
    height: 22px;
    gap: 4px;
  }

  /* Glass: a clear pane, told by its edge. */
  .pic-bar[data-pic-bar='glass'] {
    background: rgba(30, 26, 28, 0.5);
    border: 1px solid rgba(255, 255, 255, 0.35);
    padding: 0 6px;
  }

  /* Matte: the same panel, filled and without the edge. */
  .pic-bar[data-pic-bar='matte'] {
    background: rgba(24, 24, 30, 0.96);
  }

  /* The classic bar: no panel, a shade along the window's whole bottom. */
  .pic-bar[data-pic-bar='minimal'] {
    left: 0;
    right: 0;
    bottom: 0;
    border-radius: 0;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0), rgba(0, 0, 0, 0.85));
  }

  .pic-line {
    display: block;
    height: 2px;
    border-radius: 1px;
    background: #ffffff;
  }

  /* A theme card also shows a menu in the theme's material. */
  .pic-menu {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 44%;
    height: 22px;
    border-radius: 5px;
    padding: 5px;
  }

  .pic-menu[data-pic-theme='glass'] {
    background: rgba(26, 24, 28, 0.6);
    border: 1px solid rgba(255, 255, 255, 0.35);
    padding: 4px;
  }

  .pic-menu[data-pic-theme='matte'] {
    background: #1d1d23;
  }

  .pic-menu[data-pic-theme='minimal'] {
    border-radius: 2px;
    background: #0c0c0e;
  }

  .pic-text {
    display: block;
    height: 2px;
    margin-bottom: 4px;
    background: #ffffff;
  }

  .pic-text.a {
    width: 55%;
  }

  .pic-text.b {
    width: 80%;
    opacity: 0.5;
  }

  /* The preview's frame. */
  .pic-thumb {
    position: absolute;
    left: 34%;
    width: 28px;
    height: 16px;
    border-radius: 2px;
    border: 1px solid rgba(255, 255, 255, 0.7);
    background: #86b8c9;
  }

  .pic-thumb[data-pic-place='above'] {
    bottom: 25px;
  }

  /* By the seekbar: on a card of its own. */
  .pic-thumb[data-pic-place='near'] {
    bottom: 16px;
    box-shadow: 0 0 0 2px rgba(20, 20, 26, 0.85);
  }

  .pic-thumb[data-pic-place='overlap'] {
    bottom: 21px;
    border-radius: 2px 2px 0 0;
  }

  .pic-dots {
    display: flex;
    align-items: center;
    gap: 3px;
    height: 5px;
  }

  .pic-dot {
    display: block;
    width: 5px;
    height: 5px;
    border-radius: 3px;
    background: #ffffff;
  }

  .pic-dot.r {
    width: 12px;
    border-radius: 2px;
    margin-left: auto;
    opacity: 0.6;
  }

  /* Centered: the three transport dots in the middle. */
  .pic-bar[data-pic-transport='centered'] .pic-dot.a {
    margin-left: auto;
  }

  /* Compact: a lower bar, the seekbar's line shorter by the times at its two ends. */
  .pic-bar[data-pic-density='compact'] {
    height: 18px;
    gap: 2px;
  }

  .pic-bar[data-pic-density='compact'] .pic-line {
    margin: 0 13px;
  }

  /* Onboarding's panel. */
  .look.tight {
    gap: 12px;
  }

  .look.tight .look-cards {
    gap: 8px;
  }

  .look.tight .look-card {
    background: transparent;
    border: 0;
    border-radius: 0;
    overflow: visible;
  }

  .look.tight .pic {
    height: 52px;
    border: 1px solid var(--line);
    border-radius: var(--r1);
  }

  .look.tight .look-card:hover .pic {
    border-color: var(--line-hi);
  }

  .look.tight .look-card.sel .pic {
    border-color: var(--accent-hi);
    box-shadow: 0 0 0 1px var(--accent-hi);
  }

  .look.tight .look-name {
    padding: 5px 0 0;
  }

  .look.tight .segopt {
    padding: 3px 4px;
    font-size: 12.5px;
  }

</style>
