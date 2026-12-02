<script lang="ts">
  /// Settings → Video: the picture (mpv's HDR rows, the SDR colour, the global
  /// picture adjustments), decoding and online quality.
  import { filmBehind } from '$lib/start-screen.svelte';
  import { IS_MAC } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import { frameStep, setFastBackStep } from '$lib/frame-step.svelte';
  import { applySdrColor, player } from '$lib/player.svelte';
  import {
    ADJUST_PARAMS,
    adjust,
    adjustLabel,
    bipolarFill,
    isZero,
    resetGlobalAdjust,
    setGlobalAdjust,
    signed,
    type AdjustParam,
  } from '$lib/picture-adjust.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { holdSlider } from '$lib/dom';
  import type { MpvSettings } from '$lib/settings/mpv-settings.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import MpvRows from '$lib/components/settings/MpvRows.svelte';

  interface Props {
    mpv: MpvSettings;
    /// The decoder mpv actually picked, read by the dialog when it opens.
    hwdecCurrent: string | null;
    /// The slider being dragged: a picture parameter here, an mpv key on the
    /// subtitles tab. The dialog's, because it is what turns the whole sheet
    /// see-through (`peek` on Dialog).
    peeking: string | null;
  }

  let { mpv, hwdecCurrent, peeking = $bindable() }: Props = $props();

  function startPeek(k: AdjustParam, e: PointerEvent) {
    if (e.button !== 0) return;
    // See-through only over a film (`filmBehind`): over the start screen nothing is hidden.
    if (filmBehind()) {
      peeking = k;
      chrome.tuning = true;
    }
    holdSlider(e, () => (peeking = null));
  }
</script>

<div class="set-group">{t('sec.picture')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="picture" />
  <!-- macOS only: the difference is between mpv and AVFoundation, and on
       Windows there is no system player whose curve anyone expects. A pill,
       not a switch — both positions are named ways of drawing, neither is
       "off". Kept by the player rather than in mpv.conf (see
       `applySdrColor`). -->
  {#if IS_MAC}
    <SettingRow id="vset.sdr_color" hint={t('vset.sdr_color_hint')}>
      <div class="segmented">
        <button
          class="segopt"
          class:sel={player.sdrColor === 'mpv'}
          onclick={() => applySdrColor('mpv')}
        >
          {t('vset.sdr_color_mpv')}
        </button>
        <button
          class="segopt"
          class:sel={player.sdrColor === 'system'}
          onclick={() => applySdrColor('system')}
        >
          {t('vset.sdr_color_system')}
        </button>
      </div>
    </SettingRow>
  {/if}
</div>

<!-- The global end of the picture adjustments; the file and playlist ends
     are in the context menu, next to the picture they are judged against.
     Dragging a slider here turns the sheet see-through for the same
     reason it does there. -->
<div class="set-group">{t('vset.adjust')}</div>
<div class="set-panel peek-keep" class:peeking={!!peeking}>
  {#each ADJUST_PARAMS as k (k)}
    {@const v = adjust.global?.[k] ?? 0}
    <SettingRow id={`adj.${k}`} live={peeking === k}>
      <div class="slider-row">
        <input
          type="range"
          class="bipolar set-slider"
          min="-100"
          max="100"
          step="1"
          value={v}
          style={bipolarFill(v)}
          aria-label={adjustLabel(k)}
          oninput={(e) => {
            chrome.tuning = true;
            setGlobalAdjust(k, +e.currentTarget.value);
          }}
          onpointerdown={(e) => startPeek(k, e)}
          ondblclick={() => setGlobalAdjust(k, 0)}
        />
        <span class="slider-value">{signed(v)}</span>
      </div>
    </SettingRow>
  {/each}
  <div class="adj-foot">
    <div class="settings-foot">
      {#if player.hasFile && !adjust.followsGlobal}
        {t(adjust.scope === 'folder' ? 'vset.adjust_own_folder' : 'vset.adjust_own_file')}
      {:else}
        {t('vset.adjust_hint')}
      {/if}
    </div>
    <button class="btn-outline btn-sm" disabled={isZero(adjust.global)} onclick={resetGlobalAdjust}>
      {t('adj.reset')}
    </button>
  </div>
</div>

<div class="set-group">{t('sec.decode')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="decode" />
  <!-- Kept by the player, not in mpv.conf: it is not an mpv option but a
       decision the frame stepper makes per file (frame-step.svelte.ts). -->
  <SwitchRow
    id="vset.fast_backstep"
    hint={t('vset.fast_backstep_hint')}
    on={frameStep.enabled}
    onclick={() => setFastBackStep(!frameStep.enabled)}
  />
  {#if hwdecCurrent}
    <div class="settings-foot set-note">
      {t('set.hwdec_foot', {
        value:
          hwdecCurrent === 'no' ? t('set.hwdec_sw') : t('set.hwdec_hw', { name: hwdecCurrent }),
      })}
    </div>
  {/if}
</div>

<div class="set-group">{t('sec.online')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="online" />
</div>

<style>
  .adj-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 24px;
    padding: 8px 10px 10px;
  }

  .adj-foot .settings-foot {
    flex: 1 1 240px;
  }

  /* While a slider is dragged only its own row is left, on a ground of its own
     (SettingRow's `live`): the sheet around it has gone transparent (Dialog's
     `peek`) and this card, which the page keeps, hides its other rows itself. */
  .set-panel.peek-keep.peeking {
    background: transparent;
    box-shadow: none;
  }

  .peek-keep > :global(*) {
    transition: opacity 0.15s ease;
  }

  .set-panel.peek-keep.peeking > :global(:not(.live)) {
    opacity: 0;
  }
</style>
