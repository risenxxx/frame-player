<script lang="ts">
  /// Onboarding's second step, the habits: the three choices people differ on, as pictures (a click
  /// on the picture, the wheel, the home screen), then three switches (the next file by itself, the
  /// time left, the history with one line on where it is kept). Every one is the setting itself,
  /// applied as it is picked, with the same default as in the settings.
  ///
  /// A picture says what it does: a click's says what a single click and what a double click does,
  /// each on a row of its own, and "nothing" is drawn as nothing (a dash). Only the chosen picture
  /// moves, and none does under reduced motion.
  import HomeLayoutCards from '$lib/components/settings/HomeLayoutCards.svelte';
  import { history, toggleHistory } from '$lib/history.svelte';
  import { t } from '$lib/i18n.svelte';
  import { playlist, setPlaylistPref } from '$lib/playlist.svelte';
  import { WHEEL_MODES, seekSteps, setWheelMode } from '$lib/seek-steps.svelte';
  import { timeReadout, toggleRemaining } from '$lib/seekbar.svelte';
  import { VIDEO_CLICK_CHOICES, setVideoClick, windowPrefs, type VideoClick } from '$lib/window-prefs.svelte';

  /// What a single and a double click do under each value, as the player does it (`onVideoClick`).
  const DOES: Record<VideoClick, { one: 'pause' | 'full' | null; two: 'pause' | 'full' | null }> = {
    both: { one: 'pause', two: 'full' },
    fullscreen: { one: null, two: 'full' },
    pause: { one: 'pause', two: null },
  };
</script>

{#snippet mouse()}
  <svg class="hb-mouse" viewBox="0 0 12 18" aria-hidden="true">
    <rect x="1" y="1" width="10" height="16" rx="5" fill="none" stroke="currentColor" stroke-width="1.4" />
    <path d="M1.7 6.6V6a4.3 4.3 0 0 1 4.3-4.3v4.9z" fill="currentColor" />
  </svg>
{/snippet}

{#snippet result(what: 'pause' | 'full' | null)}
  {#if what === 'pause'}
    <svg class="hb-res" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 2h2.8v10H3zM8.2 2H11v10H8.2z" fill="currentColor" /></svg>
  {:else if what === 'full'}
    <svg class="hb-res" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M1.5 5V1.5H5M9 1.5h3.5V5M12.5 9v3.5H9M5 12.5H1.5V9" fill="none" stroke="currentColor" stroke-width="1.7" />
    </svg>
  {:else}
    <span class="hb-none"></span>
  {/if}
{/snippet}

<div class="hb">
  <div class="hb-row" role="group" aria-label={t('set.video_click')}>
    <span class="hb-label">{t('set.video_click')}</span>
    <div class="hb-cards">
      {#each VIDEO_CLICK_CHOICES as v (v)}
        <button
          class="hb-card"
          class:sel={windowPrefs.videoClick === v}
          aria-pressed={windowPrefs.videoClick === v}
          aria-label={t(`set.video_click_${v}`)}
          data-tip={t(`set.video_click_${v}`)}
          onclick={() => setVideoClick(v)}
        >
          <span class="hb-pic clicks">
            <span class="hb-click one">
              {@render mouse()}<span class="hb-pips"><i></i></span><span class="hb-out">{@render result(DOES[v].one)}</span>
            </span>
            <span class="hb-click two">
              {@render mouse()}<span class="hb-pips"><i></i><i></i></span><span class="hb-out">{@render result(DOES[v].two)}</span>
            </span>
          </span>
          <span class="hb-name">{t(`onb.click_${v}`)}</span>
        </button>
      {/each}
    </div>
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

  /* A click: two rows, the single click's and the double click's. */
  .hb-pic.clicks {
    flex-direction: column;
    justify-content: center;
    gap: 4px;
  }

  .hb-click {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 16px;
  }

  .hb-mouse {
    display: block;
    flex: none;
    width: 10px;
    height: 15px;
    color: rgba(255, 255, 255, 0.72);
  }

  /* The clicks: one dot or two. */
  .hb-pips {
    display: flex;
    gap: 2px;
    width: 12px;
  }

  .hb-pips i {
    display: block;
    width: 4px;
    height: 4px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.72);
  }

  .hb-out {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
  }

  .hb-res {
    display: block;
    width: 13px;
    height: 13px;
  }

  /* Nothing happens: a dash. */
  .hb-none {
    display: block;
    width: 9px;
    height: 2px;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.3);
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

  /* Only the chosen picture moves. A cycle of 2.8s: the single click (its dot, then what it does),
     a pause, the double click (two dots, then what it does). Opacity and transform only. */
  .hb-card.sel .hb-click.one .hb-pips i,
  .hb-card.sel .hb-click.one .hb-out {
    animation: hb-one 2.8s ease-in-out infinite;
  }

  .hb-card.sel .hb-click.two .hb-pips i,
  .hb-card.sel .hb-click.two .hb-out {
    animation: hb-two 2.8s ease-in-out infinite;
  }

  .hb-card.sel .hb-click.two .hb-pips i + i {
    animation-name: hb-two-b;
  }

  @keyframes hb-one {
    0%,
    40%,
    100% {
      opacity: 0.45;
    }
    8%,
    30% {
      opacity: 1;
    }
  }

  @keyframes hb-two {
    0%,
    48%,
    92%,
    100% {
      opacity: 0.45;
    }
    54%,
    82% {
      opacity: 1;
    }
  }

  @keyframes hb-two-b {
    0%,
    54%,
    92%,
    100% {
      opacity: 0.45;
    }
    60%,
    82% {
      opacity: 1;
    }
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
    .hb-card.sel .hb-click .hb-pips i,
    .hb-card.sel .hb-click .hb-out,
    .hb-card.sel .hb-roll,
    .hb-card.sel .hb-level,
    .hb-card.sel .hb-played,
    .hb-card.sel .hb-rail {
      animation: none;
    }
  }
</style>
