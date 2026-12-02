<script lang="ts">
  /// The search over what was watched: the field, and how much it found.
  import { onMount } from 'svelte';
  import { home } from '$lib/home.svelte';
  import { t } from '$lib/i18n.svelte';
  import Glyph from './Glyph.svelte';

  let { found, onclose }: { found: string; onclose: () => void } = $props();

  let field = $state<HTMLInputElement | undefined>();
  onMount(() => field?.focus());
</script>

<div class="rsearch">
  <Glyph name="search" />
  <input type="text" spellcheck="false" placeholder={t('start.search')} aria-label={t('start.search')} bind:this={field} bind:value={home.query} />
  <span class="rfound" role="status">{found}</span>
  <button class="iconbtn sm" aria-label={t('start.search_clear')} onclick={onclose}>
    <Glyph name="cross" size={15} />
  </button>
</div>

<style>
  .rsearch {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    min-width: 0;
    height: 34px;
    padding: 0 3px 0 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg3);
  }

  .rsearch:focus-within {
    border-color: var(--accent-hi);
  }

  .rsearch input {
    flex: 1;
    min-width: 0;
    height: 26px;
    color: var(--fg);
    font-size: 14px;
  }

  .rsearch input:focus-visible {
    outline: none;
  }

  /* The clear button 3px from the field's inner edge above, below and at the right (32 inside the
     border, 26 high, the right padding 3), its corner the field's less that and the border. */
  .rsearch .iconbtn {
    width: 26px;
    height: 26px;
    border-radius: calc(var(--r1) - 4px);
  }

  .rfound {
    flex: none;
    font-size: 12.5px;
    line-height: 18px;
    white-space: nowrap;
  }
</style>
