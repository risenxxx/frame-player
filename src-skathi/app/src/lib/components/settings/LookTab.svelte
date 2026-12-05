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

  interface Props {
    /// Page-owned: it closes this sheet and whatever is playing first.
    onOnboarding: () => void;
  }

  let { onOnboarding }: Props = $props();
</script>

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
</style>
