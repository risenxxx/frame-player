<script lang="ts">
  /// A text block of the feed's limited Markdown, drawn as text nodes — never
  /// `{@html}`. Links open in the browser, and only allowed hosts became links
  /// in the first place (md.ts).
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { parseMd } from '$lib/announce/md';

  interface Props {
    src: string;
  }
  let { src }: Props = $props();
  const paragraphs = $derived(parseMd(src));

  function open(e: MouseEvent, href: string) {
    e.preventDefault();
    void openUrl(href).catch(() => {});
  }
</script>

{#each paragraphs as spans, i (i)}
  <p>
    {#each spans as span, j (j)}
      {#if span.href}
        <a href={span.href} onclick={(e) => open(e, span.href!)} class:b={span.bold} class:i={span.italic}>{span.text}</a>
      {:else if span.bold && span.italic}
        <strong><em>{span.text}</em></strong>
      {:else if span.bold}
        <strong>{span.text}</strong>
      {:else if span.italic}
        <em>{span.text}</em>
      {:else}
        {span.text}
      {/if}
    {/each}
  </p>
{/each}

<style>
  p {
    margin: 0 0 10px;
    color: #c3c3cd;
    font-size: 14px;
    line-height: 1.5;
  }

  strong {
    color: #e8e8ec;
    font-weight: 500;
  }

  a {
    color: #f5b46c;
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: rgba(245, 180, 108, 0.45);
  }

  a:hover {
    color: #ffd9a6;
  }

  a.b {
    font-weight: 500;
  }

  a.i {
    font-style: italic;
  }
</style>
