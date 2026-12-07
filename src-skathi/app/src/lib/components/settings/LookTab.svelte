<script lang="ts">
  /// Settings → Appearance: the way into the interactive setup, the five
  /// linked choices of the look (the same cards the setup shows) and the
  /// seekbar's own settings.
  import LookChoices from '$lib/components/LookChoices.svelte';
  import HomeLayoutCards from '$lib/components/settings/HomeLayoutCards.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { appearance } from '$lib/appearance.svelte';
  import { DIGITS_CHOICES, FACES, FACE_NAME } from '$lib/face';
  import { setDigits, setFace, typeface } from '$lib/face.svelte';
  import { t } from '$lib/i18n.svelte';
  import { onboardingOffered } from '$lib/onboarding.svelte';
  import {
    SEEKBAR_THICKNESS,
    seekbarLook,
    setSeekbarThickness,
    timeReadout,
    toggleRemaining,
  } from '$lib/seekbar.svelte';
  import { PRECISE_START_MAX, PRECISE_START_STEP, type PrecisePlace } from '$lib/precise-seek';
  import { precisePrefs, setPreciseOn, setPreciseStart } from '$lib/precise-prefs.svelte';

  interface Props {
    /// Page-owned: it closes this sheet and whatever is playing first.
    onOnboarding: () => void;
  }

  let { onOnboarding }: Props = $props();
</script>

<!-- Precise seeking, one switch per place the bar is held in (ROADMAP-v2 V2-15), and under a switch
     that is on, where above the bar it begins: a threshold of each place's own, since the mini player's
     bar sits near the bottom of a small picture and the window's does not. Not in onboarding. -->
{#snippet preciseSwitch(place: PrecisePlace, label: string)}
  <button
    class="switch"
    class:on={precisePrefs[place].on}
    role="switch"
    aria-checked={precisePrefs[place].on}
    aria-label={label}
    onclick={() => setPreciseOn(place, !precisePrefs[place].on)}
  >
    <span class="switch-knob"></span>
  </button>
{/snippet}

{#snippet preciseStart(place: PrecisePlace)}
  {@const start = precisePrefs[place].start}
    <div class="precise-start">
      <span class="precise-start-label">{t('set.precise_start')}</span>
      <div class="slider-row">
        <input
          type="range"
          class="set-slider"
          min="0"
          max={PRECISE_START_MAX}
          step={PRECISE_START_STEP}
          value={start}
          aria-label={t('set.precise_start')}
          aria-valuetext={t('set.precise_start_value', { value: start })}
          style="--progress: {(start / PRECISE_START_MAX) * 100}%"
          oninput={(e) => setPreciseStart(place, +e.currentTarget.value)}
          onchange={(e) => e.currentTarget.blur()}
        />
        <span class="slider-value">{t('set.precise_start_value', { value: start })}</span>
      </div>
    </div>
{/snippet}

<!-- Handed to the row only while its switch is on: an empty `below` would still take a line. -->
{#snippet startWindow()}{@render preciseStart('window')}{/snippet}
{#snippet startMini()}{@render preciseStart('mini')}{/snippet}

<!-- First on the tab: the same choices can be made on a live preview, and
     that is the easier way to make them. A compact row, text and one button
     of the sheet's own size, since it is a way in and not a setting. -->
{#if onboardingOffered()}
  <div class="set-group">{t('sec.onboarding')}</div>
  <div class="set-panel">
    <SettingRow id="set.onboarding_again" hint={t('set.onboarding_again_hint')}>
      <button class="btn-outline btn-sm" onclick={onOnboarding}>{t('set.onboarding_start')}</button>
    </SettingRow>
  </div>
{/if}

<!-- Only where the host can draw more than one look: version 1's window has
     the classic bar and nothing to choose between. -->
{#if appearance.caps.panel}
  <div class="set-group">{t('sec.look')}</div>
  <div class="set-panel">
    <div class="look-in">
      <LookChoices />
    </div>
    <div class="settings-foot set-note lines">{t('look.hint')}</div>
    <div class="settings-foot set-note lines">{t('set.preview_place_hint')}</div>
  </div>
{/if}

<div class="set-group">{t('sec.look_seekbar')}</div>
<div class="set-panel">
  <SettingRow id="set.seekbar_thickness" hint={t('set.seekbar_thickness_hint')}>
    <div class="segmented">
      {#each SEEKBAR_THICKNESS as v (v)}
        <button class="segopt" class:sel={seekbarLook.thickness === v} onclick={() => setSeekbarThickness(v)}>
          {t(`set.seekbar_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
  <SwitchRow
    id="set.time_left"
    hint={t('set.time_left_hint')}
    on={timeReadout.remaining}
    onclick={toggleRemaining}
  />
  <SettingRow id="set.precise_window" hint={t('set.precise_window_hint')} below={precisePrefs.window.on ? startWindow : undefined}>
    {@render preciseSwitch('window', t('set.precise_window'))}
  </SettingRow>
  <SettingRow id="set.precise_mini" hint={t('set.precise_mini_hint')} below={precisePrefs.mini.on ? startMini : undefined}>
    {@render preciseSwitch('mini', t('set.precise_mini'))}
  </SettingRow>
</div>

<!-- The text's face, and whose digits stand in it: "auto" is the text face's own, as the other
     "auto" choices of the look follow something else (the owner, task 13; «Детали 2» 17). Applies at
     once, everywhere. -->
<div class="set-group">{t('sec.look_type')}</div>
<div class="set-panel">
  <SettingRow id="set.font" hint={t('set.font_hint')}>
    <div class="segmented">
      {#each FACES as f (f)}
        <button class="segopt" class:sel={typeface.face === f} aria-pressed={typeface.face === f} onclick={() => setFace(f)}>
          {FACE_NAME[f]}
        </button>
      {/each}
    </div>
  </SettingRow>
  <SettingRow id="set.digits" hint={t('set.digits_hint')}>
    <div class="segmented">
      {#each DIGITS_CHOICES as f (f)}
        <button class="segopt" class:sel={typeface.digits === f} aria-pressed={typeface.digits === f} onclick={() => setDigits(f)}>
          {f === 'auto' ? t('set.digits_auto') : FACE_NAME[f]}
        </button>
      {/each}
    </div>
  </SettingRow>
</div>

<div class="set-group">{t('sec.look_home')}</div>
<div class="set-panel">
  <SettingRow id="set.home_layout" hint={t('set.home_layout_hint')}>
    {#snippet below()}<HomeLayoutCards />{/snippet}
  </SettingRow>
</div>

<style>
  .look-in {
    padding: 10px;
  }

  /* The threshold under its switch: the label on the left, the slider and its readout on the right. */
  .precise-start {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    column-gap: 24px;
    row-gap: 6px;
  }

  .precise-start-label {
    color: var(--fg2);
    font-size: 13px;
    line-height: 17px;
  }
</style>
