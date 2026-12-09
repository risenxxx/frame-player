<script lang="ts">
  /// What changed in the version just updated to: the summary and each change's headline, from the
  /// package's own notes (`whats-new.svelte.ts`). The details are a paragraph each and are on the
  /// release's page, one press away.
  import { openUrl } from '$host/app';
  import Dialog from '$lib/components/Dialog.svelte';
  import { t } from '$lib/i18n.svelte';
  import type { ReleaseNotes } from '$lib/release-notes';
  import { releaseUrl } from '$lib/whats-new.svelte';

  interface Props {
    version: string;
    notes: ReleaseNotes | null;
    onclose: () => void;
  }

  let { version, notes, onclose }: Props = $props();
</script>

<Dialog title={t('whatsnew.title', { version })} variant="diag" scrollable {onclose}>
  {#if notes && (notes.summary || notes.items.length)}
    {#if notes.summary}<p class="wn-summary">{notes.summary}</p>{/if}
    {#if notes.items.length}
      <ul class="wn-list">
        {#each notes.items as item, i (i)}
          <li><span class="wn-dot" aria-hidden="true"></span>{item}</li>
        {/each}
      </ul>
    {/if}
  {:else}
    <p class="wn-summary">{t('whatsnew.none')}</p>
  {/if}
  {#snippet footer()}
    <button class="btn-fill" onclick={() => void openUrl(releaseUrl(version)).catch(() => {})}>{t('whatsnew.full')}</button>
  {/snippet}
</Dialog>

<style>
  .wn-summary {
    margin: 0 0 12px;
    color: var(--fg);
    font-size: 14px;
    line-height: 1.45;
  }

  /* Skathi draws no list markers: each line has a dot of its own, on the first line of the text. */
  .wn-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0 0 4px;
    list-style: none;
    color: var(--fg2);
    font-size: 13px;
    line-height: 1.4;
  }

  .wn-list li {
    display: flex;
    gap: 10px;
  }

  .wn-dot {
    flex: none;
    width: 5px;
    height: 5px;
    margin-top: 7px;
    border-radius: 50%;
    background: var(--fg3);
  }
</style>
