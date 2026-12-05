<script lang="ts">
  /// What a click and a double click on the picture do: two rows of named actions, the same component
  /// and the same state in onboarding's Habits step (`tight`) and in Settings, General. The model and
  /// why telling a click from a double click never waits: `video-click.ts`.
  ///
  /// A double click cannot go fullscreen beside a click that does (the click went already): that choice
  /// is there, disabled, with the reason as its tooltip, and the stored choice comes back with another
  /// click, so the row never changes its shape.
  import { t } from '$lib/i18n.svelte';
  import { CLICK_CHOICES, DOUBLE_CHOICES, doubleInForce, doubleOffered } from '$lib/video-click';
  import { setVideoClicks, windowPrefs } from '$lib/window-prefs.svelte';

  interface Props {
    /// Onboarding's panel: narrower, each choice as wide as its name.
    tight?: boolean;
  }

  let { tight = false }: Props = $props();

  const two = $derived(doubleInForce(windowPrefs.clicks));
</script>

<div class="clicks" class:tight role="group" aria-label={t('set.video_click')}>
  <span class="clicks-key" id="clicks-one">{t('set.click_one')}</span>
  <div class="segmented" role="group" aria-labelledby="clicks-one">
    {#each CLICK_CHOICES as v (v)}
      <button class="segopt" class:sel={windowPrefs.clicks.one === v} aria-pressed={windowPrefs.clicks.one === v} onclick={() => setVideoClicks({ one: v })}>
        {t(`set.click_${v}`)}
      </button>
    {/each}
  </div>
  <span class="clicks-key" id="clicks-two">{t('set.click_two')}</span>
  <div class="segmented" role="group" aria-labelledby="clicks-two">
    {#each DOUBLE_CHOICES as v (v)}
      {@const offered = doubleOffered(windowPrefs.clicks.one, v)}
      <button
        class="segopt"
        class:sel={two === v}
        aria-pressed={two === v}
        disabled={!offered}
        data-tip={offered ? undefined : t('set.click_two_taken')}
        onclick={() => setVideoClicks({ two: v })}
      >
        {t(`set.click_${v}`)}
      </button>
    {/each}
  </div>
</div>

<style>
  /* Two rows sharing one column of names, so both rows of choices start at one edge. */
  .clicks {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    column-gap: 12px;
    row-gap: 6px;
  }

  .clicks-key {
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
    white-space: nowrap;
  }

  /* Onboarding: each choice as wide as its name (the longest is "Полный экран"), the panel's size. */
  .clicks.tight {
    column-gap: 10px;
  }

  .clicks.tight .clicks-key {
    font-size: 12.5px;
  }

  .clicks.tight .segopt {
    flex: 1 1 auto;
    padding: 3px 6px;
    font-size: 12.5px;
  }
</style>
