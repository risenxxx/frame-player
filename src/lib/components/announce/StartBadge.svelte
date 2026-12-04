<script lang="ts">
  /// The start screen's announcement: one line over the player's name, which
  /// adds a row and moves nothing below the buttons. The tag, when the entry
  /// has one, leads as a pill; without it the mark does.
  import type { Entry } from '$lib/announce/feed';
  import { localise } from '$lib/announce/feed';
  import { locale } from '$lib/i18n.svelte';
  import Mark from './Mark.svelte';

  interface Props {
    entry: Entry;
    onopen: () => void;
  }
  let { entry, onopen }: Props = $props();

  const lang = $derived(locale());
  const tag = $derived(entry.tag ? localise(entry.tag, lang) : null);
  const short = $derived(localise(entry.short, lang));
  const quiet = $derived(entry.show.start?.emphasis === 'quiet');
</script>

<div class="badge-row">
  <button class="badge" class:quiet onclick={onopen}>
    {#if tag}
      <span class="tag">{tag}</span>
    {:else}
      <Mark size={17} />
    {/if}
    <span class="text">{short}</span>
    <svg class="arrow" viewBox="0 0 7 10" aria-hidden="true"><path d="M1 1l4 4-4 4" /></svg>
  </button>
</div>

<style>
  .badge-row {
    margin: 0 0 20px;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    max-width: 100%;
    padding: 5px 12px 5px 6px;
    border-radius: 999px;
    border: 1px solid rgba(245, 154, 62, 0.38);
    background: rgba(245, 154, 62, 0.07);
    color: #f3e6d6;
    font-size: 13px;
    line-height: 1.4;
    text-align: left;
    cursor: pointer;
  }

  .badge:hover {
    background: rgba(245, 154, 62, 0.15);
    border-color: rgba(245, 154, 62, 0.65);
  }

  .badge.quiet {
    border-color: rgba(255, 255, 255, 0.18);
    background: rgba(255, 255, 255, 0.05);
    color: #d6d6de;
  }

  .badge.quiet:hover {
    border-color: rgba(255, 255, 255, 0.32);
    background: rgba(255, 255, 255, 0.1);
  }

  .tag {
    flex: none;
    background: linear-gradient(100deg, #f5a24b, #dd5426);
    color: #241003;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 500;
    padding: 2px 9px;
    line-height: 16px;
  }

  .quiet .tag {
    background: rgba(255, 255, 255, 0.14);
    color: #e8e8ec;
  }

  .text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .arrow {
    width: 7px;
    height: 10px;
    flex: none;
    fill: none;
    stroke: #f5b46c;
    stroke-width: 1.6;
  }

  .quiet .arrow {
    stroke: #a0a0ad;
  }
</style>
