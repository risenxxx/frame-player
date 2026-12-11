<script lang="ts">
  /// Onboarding's import step: what the copy of version 1 found here would bring, one switch per
  /// kind, all on. The counts are what the merge would take against what is here now, so a second
  /// import offers only what is new. While version 1 is running nothing is read: the step says so
  /// and waits (`import-v1.svelte.ts` looks again by itself); version 1 is never asked to quit.
  import { IS_WINDOWS } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import { chooseVersion1Folder, importV1 } from '$lib/import-v1.svelte';
  import type { Pick } from '$lib/import-v1/plan';
  import { fmtSize } from '$lib/units';

  /// The folder chosen was not a portable copy.
  let notACopy = $state(false);

  function label(pick: Pick): string {
    const n = importV1.counts[pick];
    if (pick === 'fonts') return t('onb.import_fonts', { n, size: fmtSize(importV1.data?.files.fontBytes ?? 0) });
    return t(`onb.import_${pick}`, { n });
  }

  async function choose() {
    notACopy = false;
    notACopy = (await chooseVersion1Folder().catch(() => 'cancelled')) === 'not-a-copy';
  }
</script>

<div class="im">
  {#if !importV1.source}
    <p class="im-line">{t('onb.import_none')}</p>
  {:else}
    <p class="im-line">
      {importV1.source.kind === 'portable' ? t('onb.import_found_portable', { folder: importV1.source.folder }) : t('onb.import_found')}
    </p>
    {#if importV1.waiting}
      <p class="im-wait" role="status">{t('onb.import_running')}</p>
    {:else if importV1.reading}
      <p class="im-wait" role="status">{t('onb.import_reading')}</p>
    {:else if importV1.kept}
      <p class="im-wait" role="status">{t('onb.import_kept')}</p>
    {:else if importV1.failed === 'read'}
      <p class="im-wait" role="status">{t('onb.import_failed')}</p>
    {:else if !importV1.offered.length}
      <p class="im-line">{t('onb.import_nothing_new')}</p>
      {#if importV1.torrents}
        <p class="im-note">{t('onb.import_torrents_stay', { n: importV1.torrents })}</p>
      {/if}
    {:else}
      {#if importV1.failed === 'copy'}
        <!-- The switches stay: what could not be copied can be left out and the rest brought. -->
        <p class="im-wait" role="status">{t('onb.import_copy_failed')}</p>
      {/if}
      <div class="im-switches">
        {#each importV1.offered as pick (pick)}
          <div class="im-switch">
            <span class="im-label">{label(pick)}</span>
            <button
              class="switch"
              class:on={importV1.picked[pick]}
              role="switch"
              aria-checked={importV1.picked[pick]}
              aria-label={label(pick)}
              disabled={importV1.busy}
              onclick={() => (importV1.picked[pick] = !importV1.picked[pick])}
            >
              <span class="switch-knob"></span>
            </button>
          </div>
        {/each}
      </div>
      {#if importV1.torrents}
        <p class="im-note">{t('onb.import_torrents_stay', { n: importV1.torrents })}</p>
      {/if}
      <p class="im-note">{t('onb.import_privacy')}</p>
      <p class="im-note">{t('onb.import_one_way')}</p>
    {/if}
  {/if}
  {#if IS_WINDOWS && !importV1.busy}
    <button class="im-choose" onclick={() => void choose()}>{t('onb.import_choose')}</button>
    {#if notACopy}<p class="im-note" role="status">{t('onb.import_not_a_copy')}</p>{/if}
  {/if}
</div>

<style>
  .im {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .im-line,
  .im-wait,
  .im-note {
    margin: 0;
    font-size: 13px;
    line-height: 18px;
  }

  .im-line {
    color: var(--fg2);
    overflow-wrap: anywhere;
  }

  .im-wait {
    color: var(--fg);
    font-weight: 500;
  }

  .im-switches {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 2px 0;
  }

  .im-switch {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 24px;
  }

  .im-label {
    flex: 1 1 auto;
    min-width: 0;
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    line-height: 18px;
  }

  .im-note {
    color: var(--fg3);
    font-size: 12px;
    line-height: 16px;
  }

  .im-choose {
    align-self: flex-start;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent-text);
    font: inherit;
    font-size: 13px;
    line-height: 18px;
    cursor: pointer;
  }

  .im-choose:hover {
    text-decoration: underline;
  }
</style>
