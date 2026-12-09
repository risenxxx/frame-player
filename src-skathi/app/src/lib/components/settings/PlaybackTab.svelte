<script lang="ts">
  /// Settings → Playback: seek steps, the wheel, hover thumbnails, the queue.
  import { IS_MAC } from '$lib/platform';
  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import { hintPair } from '$lib/keys.svelte';
  import { playlist, setPlaylistPref } from '$lib/playlist.svelte';
  import {
    LONG_STEPS,
    SHORT_STEPS,
    WHEEL_MODES,
    SPEED_MODS,
    STEP_MAX,
    STEP_MIN,
    WHEEL_STEPS,
    seekSteps,
    setSeekStep,
    setSpeedMod,
    setWheelMode,
    setWheelPref,
    type StepKind,
  } from '$lib/seek-steps.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { EXACT_LIMIT_DEFAULT, EXACT_LIMIT_MAX, EXACT_LIMIT_MIN, EXACT_LIMIT_STEP, EXACT_MODES, type ExactMode } from '$lib/exact-mode';
  import { setExactLimit, setExactMode, thumbs } from '$lib/thumbs.svelte';
  import { WHEEL_SENS_STEPS, wheelSensIndex, type WheelPrefs } from '$lib/wheel';

  function seekStepOf(kind: StepKind): number {
    return kind === 'short' ? seekSteps.short : kind === 'long' ? seekSteps.long : seekSteps.wheelStep;
  }

  const SENS_LAST = WHEEL_SENS_STEPS.length - 1;

  function exactLimitText(ms: number): string {
    return t('set.seek_sec', { s: (ms / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 }) });
  }

  const EXACT_LABEL: Record<ExactMode, MessageKey> = {
    auto: 'set.thumb_exact_auto',
    always: 'set.thumb_exact_always',
    off: 'set.thumb_exact_off',
  };
</script>

<!-- The pills are the common answers; the field beside them takes any other
     whole number of seconds, and shows the value when it is not a pill. It
     commits on Enter or on leaving it (a text field has no `change` here), so typing "45" does not pass through
     a 4-second step on the way. -->
{#snippet stepRow(kind: StepKind, choices: readonly number[], value: number)}
  <div class="step-row">
    <div class="segmented">
      {#each choices as v (v)}
        <button class="segopt" class:sel={value === v} onclick={() => setSeekStep(kind, v)}>
          {t('set.seek_sec', { s: v })}
        </button>
      {/each}
    </div>
    <label class="step-custom" class:sel={!choices.includes(value)}>
      <input
        type="number"
        min={STEP_MIN}
        max={STEP_MAX}
        step="1"
        placeholder={t('set.seek_other')}
        aria-label={t('set.seek_other')}
        value={choices.includes(value) ? '' : value}
        onblur={(e) => {
          const raw = e.currentTarget.value;
          if (raw !== '') setSeekStep(kind, Number(raw));
          e.currentTarget.value = choices.includes(seekStepOf(kind)) ? '' : String(seekStepOf(kind));
        }}
        onkeydown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <span>{t('set.seek_unit')}</span>
    </label>
  </div>
{/snippet}

<!-- A slider, not pills: the right rate is "a bit less than that", and a
     free-spinning thumb wheel wants a value no pill would offer. The stops are
     uneven (`WHEEL_SENS_STEPS`), dense below 100 where it matters; the slider
     stands on their index. Double-click is back to 100, as on the picture
     sliders, and the label's tip says so, as the context menu's do. -->
{#snippet sensSlider(k: 'sensY' | 'sensX')}
  {@const pct = seekSteps.wheelPrefs[k]}
  {@const idx = wheelSensIndex(pct)}
  <div class="slider-row">
    <input
      type="range"
      class="set-slider"
      min="0"
      max={SENS_LAST}
      step="1"
      value={idx}
      aria-label={t(k === 'sensY' ? 'set.wheel_sens_y' : 'set.wheel_sens_x')}
      aria-valuetext="{pct}%"
      style="--progress: {(idx / SENS_LAST) * 100}%"
      oninput={(e) => setWheelPref(k, WHEEL_SENS_STEPS[+e.currentTarget.value])}
      onchange={(e) => e.currentTarget.blur()}
      ondblclick={() => setWheelPref(k, 100)}
    />
    <span class="slider-value">{pct}%</span>
  </div>
{/snippet}

{#snippet reverse(k: keyof Pick<WheelPrefs, 'reverseY' | 'reverseX'>)}
  {@const on = seekSteps.wheelPrefs[k]}
  <button class="switch" class:on role="switch" aria-checked={on} aria-label={t(k === 'reverseY' ? 'set.wheel_reverse_y' : 'set.wheel_reverse_x')} onclick={() => setWheelPref(k, !on)}>
    <span class="switch-knob"></span>
  </button>
{/snippet}

<div class="set-group">{t('sec.seek')}</div>
<div class="set-panel">
  <!-- Pills rather than a slider: nobody wants a 7-second step, and five
       round numbers are quicker to hit than a thumb. The key names come from
       the binding table, because the keys can be moved. -->
  <SettingRow
    id="set.seek_short"
    hint={t('set.seek_short_hint', {
      keys: hintPair('seek_back', 'seek_fwd'),
      precise: hintPair('seek_back_precise', 'seek_fwd_precise'),
    })}
  >
    {@render stepRow('short', SHORT_STEPS, seekSteps.short)}
  </SettingRow>

  <SettingRow
    id="set.seek_long"
    hint={t('set.seek_long_hint', { keys: hintPair('seek_back_10', 'seek_fwd_10') })}
  >
    {@render stepRow('long', LONG_STEPS, seekSteps.long)}
  </SettingRow>

  <SettingRow id="set.wheel" hint={t(IS_MAC ? 'set.wheel_hint_mac' : 'set.wheel_hint_win')}>
    <div class="segmented">
      {#each WHEEL_MODES as m (m)}
        <button class="segopt" class:sel={seekSteps.wheel === m} onclick={() => setWheelMode(m)}>
          {t(m === 'seek' ? 'set.wheel_seek' : 'set.wheel_volume')}
        </button>
      {/each}
    </div>
  </SettingRow>

  <SettingRow id="set.wheel_step" hint={t('set.wheel_step_hint')}>
    {@render stepRow('wheel', WHEEL_STEPS, seekSteps.wheelStep)}
  </SettingRow>

  <!-- Key names, not words, so they are not in the dictionaries; the "off"
       pill is. Written the way each platform prints them. -->
  <SettingRow id="set.speed_wheel" hint={t('set.speed_wheel_hint')}>
    <div class="segmented">
      {#each SPEED_MODS as m (m)}
        <button class="segopt" class:sel={seekSteps.speedMod === m} onclick={() => setSpeedMod(m)}>
          {m === 'off' ? t('set.speed_wheel_off') : m === 'alt' ? (IS_MAC ? '⌥' : 'Alt') : IS_MAC ? '⌃⇧' : 'Ctrl+Shift'}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- Per axis rather than per device: the page cannot tell a thumb wheel from
       a trackpad's sideways swipe. The reverse hint goes under the first of the
       two switches; where the direction comes from is the same for both. -->
  <SettingRow id="set.wheel_sens_y" hint={t('set.wheel_sens_y_hint')} tip={t('adj.slider_tip')}>
    {@render sensSlider('sensY')}
  </SettingRow>

  <SettingRow id="set.wheel_sens_x" hint={t('set.wheel_sens_x_hint')} tip={t('adj.slider_tip')}>
    {@render sensSlider('sensX')}
  </SettingRow>

  <SettingRow id="set.wheel_reverse_y" hint={t(IS_MAC ? 'set.wheel_reverse_hint_mac' : 'set.wheel_reverse_hint_win')}>
    {@render reverse('reverseY')}
  </SettingRow>

  <SettingRow id="set.wheel_reverse_x">
    {@render reverse('reverseX')}
  </SettingRow>

  <SettingRow id="set.thumb_exact" hint={t('set.thumb_exact_hint')}>
    <div class="segmented">
      {#each EXACT_MODES as m (m)}
        <button class="segopt" class:sel={thumbs.mode === m} onclick={() => setExactMode(m)}>
          {t(EXACT_LABEL[m])}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- Auto's own question, so it stands only beside Auto: Always and Off do not ask it. -->
  {#if thumbs.mode === 'auto'}
    {@const ms = thumbs.limitMs}
    <SettingRow id="set.thumb_wait" hint={t('set.thumb_wait_hint')}>
      <div class="slider-row">
        <input
          type="range"
          class="set-slider"
          min={EXACT_LIMIT_MIN}
          max={EXACT_LIMIT_MAX}
          step={EXACT_LIMIT_STEP}
          value={ms}
          aria-label={t('set.thumb_wait')}
          aria-valuetext={exactLimitText(ms)}
          style="--progress: {((ms - EXACT_LIMIT_MIN) / (EXACT_LIMIT_MAX - EXACT_LIMIT_MIN)) * 100}%"
          oninput={(e) => setExactLimit(+e.currentTarget.value)}
          onchange={(e) => e.currentTarget.blur()}
          ondblclick={() => setExactLimit(EXACT_LIMIT_DEFAULT)}
        />
        <span class="slider-value">{exactLimitText(ms)}</span>
      </div>
    </SettingRow>
  {/if}
</div>

<div class="set-group">{t('sec.queue')}</div>
<div class="set-panel">
  <SwitchRow
    id="set.queue"
    hint={t('set.queue_hint')}
    on={playlist.queueFolder}
    onclick={() => setPlaylistPref('queueFolder', !playlist.queueFolder)}
  />

  <SwitchRow
    id="set.autoadvance"
    hint={t('set.autoadvance_hint')}
    on={playlist.autoAdvance}
    onclick={() => setPlaylistPref('autoAdvance', !playlist.autoAdvance)}
  />

  <SwitchRow
    id="set.autoskip_intro"
    hint={t('set.autoskip_intro_hint')}
    on={playlist.autoSkipIntro}
    onclick={() => setPlaylistPref('autoSkipIntro', !playlist.autoSkipIntro)}
  />
</div>

<style>
  .step-row {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    justify-content: flex-end;
    gap: 6px;
  }

  /* The pill row's own track, holding a field: selected when the value in force
     is the one typed here, as a pill is. */
  .step-custom {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 10px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg3);
    font-size: 13px;
    cursor: text;
  }

  .step-custom.sel {
    background: var(--selected);
    color: var(--on-selected);
  }

  .step-custom input {
    width: 44px;
    border: none;
    background: transparent;
    color: inherit;
    font-size: 13px;
    text-align: right;
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .step-custom input::-webkit-inner-spin-button,
  .step-custom input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .step-custom input:focus {
    outline: none;
  }

  .step-custom:focus-within {
    box-shadow: 0 0 0 1px var(--accent-hi);
  }
</style>
