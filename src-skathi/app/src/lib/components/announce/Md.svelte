<script lang="ts">
  /// A text block of the feed's limited Markdown, drawn as text nodes — never
  /// `{@html}`. Links open in the browser, and only allowed hosts became links
  /// in the first place (md.ts).
  import { openUrl } from '$host/app';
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
        <strong>{span.text}</strong>
      {:else if span.bold}
        <strong>{span.text}</strong>
      {:else if span.italic}
        <em class="it">{span.text}</em>
      {:else}
        {span.text}
      {/if}
    {/each}
  </p>
{/each}

<style>
  p {
    margin: 0 0 10px;
    color: var(--fg2);
    font-size: 14px;
    line-height: 1.5;
  }

  strong {
    color: var(--fg);
    font-weight: 500;
  }

  a {
    color: var(--accent-text);
    text-decoration: underline;
  }

  a.b {
    font-weight: 500;
  }

  /* Version 2 ships no italic faces and the engine slants none, so emphasis is the text's brighter
     colour instead of a slant. */
  em.it,
  a.i {
    font-style: normal;
    color: var(--fg);
  }
</style>
