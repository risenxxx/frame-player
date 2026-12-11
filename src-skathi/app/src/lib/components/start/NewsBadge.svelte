<script lang="ts">
  import AppMark from '../AppMark.svelte';
  /// An announcement over the name: a word for what it is, a line, and what a click shows — "What's
  /// new" after an update, or an entry of the announcement feed. With neither the start screen
  /// renders none and keeps its place (`NameBlock`). `quiet`: the feed asked for no accent.
  interface Props {
    tag?: string;
    text: string;
    quiet?: boolean;
    onclick: () => void;
  }

  let { tag, text, quiet = false, onclick }: Props = $props();
</script>

<button class="news" class:quiet {onclick}>
  {#if tag}
    <span class="news-tag">{tag}</span>
  {:else}
    <AppMark class="news-mark" />
  {/if}
  <span class="news-text">{text}</span>
  <svg class="news-go" viewBox="0 0 7 10" aria-hidden="true">
    <path d="M1.5 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
</button>

<style>
  .news {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    max-width: 100%;
    height: 32px;
    padding: 0 13px 0 5px;
    border: 1px solid rgba(var(--accent-hi-rgb), 0.46);
    border-radius: 999px;
    color: var(--fg);
    font-size: 13px;
    line-height: 20px;
    cursor: pointer;
  }

  .news.quiet {
    border-color: var(--line-hi);
  }

  .news:hover {
    background: rgba(var(--accent-hi-rgb), 0.18);
  }

  .news-tag {
    flex: none;
    padding: 1px 10px;
    border-radius: 999px;
    background: rgba(var(--accent-hi-rgb), 0.2);
    color: var(--accent-text);
    font-size: 12px;
    line-height: 20px;
    font-weight: 500;
    white-space: nowrap;
  }

  .news :global(.news-mark) {
    flex: none;
    width: 16px;
    height: 16px;
    margin-left: 8px;
  }

  .news-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .news-go {
    flex: none;
    width: 7px;
    height: 10px;
    color: var(--accent-text);
  }
</style>
