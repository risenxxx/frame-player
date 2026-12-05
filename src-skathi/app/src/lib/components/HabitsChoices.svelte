<script lang="ts">
  /// Onboarding's second step, the habits: the three choices people differ on (a click and a double
  /// click on the picture, as two rows of named actions shared with Settings, ClickChoices.svelte; the
  /// wheel and the home screen, as pictures), then three switches (the next file by itself, the time
  /// left, the history with one line on where it is kept). Every one is the setting itself, applied as
  /// it is picked, with the same default as in the settings. The picture behind the panel obeys the
  /// click and the wheel while this step is up (Onboarding.svelte), so a choice can be tried at once.
  ///
  /// Only the chosen picture moves, and none does under reduced motion.
  import ClickChoices from '$lib/components/ClickChoices.svelte';
  import HomeLayoutCards from '$lib/components/settings/HomeLayoutCards.svelte';
  import { history, toggleHistory } from '$lib/history.svelte';
  import { t } from '$lib/i18n.svelte';
  import { playlist, setPlaylistPref } from '$lib/playlist.svelte';
  import { WHEEL_MODES, seekSteps, setWheelMode } from '$lib/seek-steps.svelte';
  import { timeReadout, toggleRemaining } from '$lib/seekbar.svelte';
</script>

<div class="hb">
  <div class="hb-row">
    <span class="hb-label">{t('set.video_click')}</span>
    <ClickChoices tight />
  </div>

  <div class="hb-row" role="group" aria-label={t('set.wheel')}>
    <span class="hb-label">{t('set.wheel')}</span>
    <div class="hb-cards">
      {#each WHEEL_MODES as m (m)}
        <button class="hb-card" class:sel={seekSteps.wheel === m} aria-pressed={seekSteps.wheel === m} onclick={() => setWheelMode(m)}>
          <span class="hb-pic wheel">
            <span class="hb-wmouse">
              <svg class="hb-mouse big" viewBox="0 0 12 18" aria-hidden="true">
                <rect x="1" y="1" width="10" height="16" rx="5" fill="none" stroke="currentColor" stroke-width="1.2" />
              </svg>
              <span class="hb-roll"></span>
            </span>
            {#if m === 'volume'}
              <svg class="hb-spk" viewBox="0 0 14 14" aria-hidden="true"><path d="M1.5 5h2.5l3.5-3v10L4 9H1.5z" fill="currentColor" /></svg>
              <span class="hb-track"><span class="hb-level"></span></span>
            {:else}
              <span class="hb-track"><span class="hb-played"></span><span class="hb-rail"><span class="hb-knob"></span></span></span>
            {/if}
          </span>
          <span class="hb-name">{t(m === 'seek' ? 'set.wheel_seek' : 'set.wheel_volume')}</span>
        </button>
      {/each}
    </div>
  </div>

  <div class="hb-row">
    <span class="hb-label">{t('sec.look_home')}</span>
    <HomeLayoutCards low />
  </div>

  <div class="hb-switches">
    <div class="hb-switch">
      <span class="hb-label">{t('set.autoadvance')}</span>
      <button
        class="switch"
        class:on={playlist.autoAdvance}
        role="switch"
        aria-checked={playlist.autoAdvance}
        aria-label={t('set.autoadvance')}
        onclick={() => setPlaylistPref('autoAdvance', !playlist.autoAdvance)}
      >
        <span class="switch-knob"></span>
      </button>
    </div>
    <div class="hb-switch">
      <span class="hb-label">{t('set.time_left')}</span>
      <button
        class="switch"
        class:on={timeReadout.remaining}
        role="switch"
        aria-checked={timeReadout.remaining}
        aria-label={t('set.time_left')}
        onclick={toggleRemaining}
      >
        <span class="switch-knob"></span>
      </button>
    </div>
    <div class="hb-switch">
      <span class="hb-label">{t('set.history')}</span>
      <button
        class="switch"
        class:on={history.prefs.enabled}
        role="switch"
        aria-checked={history.prefs.enabled}
        aria-label={t('set.history')}
        aria-describedby="hb-history-note"
        onclick={toggleHistory}
      >
        <span class="switch-knob"></span>
      </button>
    </div>
    <p class="hb-note" id="hb-history-note">{t('onb.habits_history_note')}</p>
  </div>
</div>

<style>
  .hb {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .hb-label {
    display: block;
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    line-height: 18px;
  }

  .hb-row > .hb-label {
    margin-bottom: 4px;
  }

  .hb-cards {
    display: flex;
    gap: 8px;
  }

  /* LookChoices' cards, and HomeLayoutCards' beside them. */
  .hb-card {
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

  .hb-card:hover {
    background: var(--card-hover);
  }

  .hb-card.sel {
    border-color: var(--accent-hi);
    color: #ffffff;
  }

  .hb-card.sel .hb-name {
    font-weight: 600;
  }

  .hb-name {
    display: block;
    padding: 4px 2px 5px;
    font-size: 12px;
    line-height: 16px;
    text-align: center;
  }

  .hb-pic {
    position: relative;
    display: flex;
    height: 46px;
    background: var(--base);
    color: #ffffff;
  }

  /* The wheel: a mouse, and what its wheel moves. */
  .hb-pic.wheel {
    align-items: center;
    gap: 8px;
    padding: 0 14px;
  }

  .hb-wmouse {
    position: relative;
    flex: none;
    width: 14px;
    height: 21px;
  }

  .hb-mouse {
    display: block;
    flex: none;
    color: rgba(255, 255, 255, 0.72);
  }

  .hb-mouse.big {
    width: 14px;
    height: 21px;
  }

  .hb-roll {
    position: absolute;
    left: 6px;
    top: 4px;
    width: 2px;
    height: 5px;
    border-radius: 1px;
    background: #ffffff;
  }

  .hb-spk {
    display: block;
    flex: none;
    width: 12px;
    height: 12px;
    margin-right: -3px;
  }

  .hb-track {
    position: relative;
    flex: 1 1 auto;
    height: 3px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.3);
  }

  .hb-level,
  .hb-played {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 100%;
    border-radius: 2px;
    background: #ffffff;
    transform-origin: 0 50%;
    transform: scaleX(0.45);
  }

  /* The knob's own track's width, so that it moves by a share of the track (a translation in % is of
     the box it is on). */
  .hb-rail {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    bottom: 0;
  }

  .hb-knob {
    position: absolute;
    left: 45%;
    top: -3.5px;
    width: 10px;
    height: 10px;
    margin-left: -5px;
    border-radius: 5px;
    background: #ffffff;
  }

  .hb-switches {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 2px;
  }

  .hb-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 24px;
  }

  .hb-switch > .hb-label {
    flex: 1 1 auto;
    min-width: 0;
  }

  .hb-switch > .switch {
    flex: none;
    margin-top: 0;
  }

  .hb-note {
    margin: -3px 0 0;
    color: var(--fg3);
    font-size: 12px;
    line-height: 16px;
  }

  .hb-card.sel .hb-roll {
    animation: hb-roll 2.4s ease-in-out infinite;
  }

  .hb-card.sel .hb-level,
  .hb-card.sel .hb-played {
    animation: hb-fill 2.4s ease-in-out infinite;
  }

  .hb-card.sel .hb-rail {
    animation: hb-knob 2.4s ease-in-out infinite;
  }

  @keyframes hb-roll {
    0%,
    100% {
      transform: translateY(0);
    }
    50% {
      transform: translateY(5px);
    }
  }

  @keyframes hb-fill {
    0%,
    100% {
      transform: scaleX(0.45);
    }
    50% {
      transform: scaleX(0.8);
    }
  }

  /* The knob rides with the played part: 35% of the track further at the turn. */
  @keyframes hb-knob {
    0%,
    100% {
      transform: translateX(0);
    }
    50% {
      transform: translateX(35%);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .hb-card.sel .hb-roll,
    .hb-card.sel .hb-level,
    .hb-card.sel .hb-played,
    .hb-card.sel .hb-rail {
      animation: none;
    }
  }
</style>
