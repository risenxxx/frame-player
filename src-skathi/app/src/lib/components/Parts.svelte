<script lang="ts">
  /// A line of facts about one thing, with `Sep` between them: "S01E04 · 29:40 left", "2024 · Drama ·
  /// 2 h 9 min". A part that is missing is left out with its separator, so a line never starts or ends
  /// with one, or has two in a row. One line by default, each part cut with an ellipsis when the row
  /// is too narrow (the longest gives the most); `wrap` lets the parts go onto further lines whole.
  ///
  /// A row of boxes rather than text with a box in it: to Skathi an element among text breaks the
  /// line whatever `white-space` says (KNOWN-ISSUES 60's card caption), so each part is its own box.
  import { parts, type Part } from '$lib/parts';
  import Sep from './Sep.svelte';

  interface Props {
    line: readonly Part[];
    wrap?: boolean;
    /// Its lines centred, for a centred block of text (the cast screen, the audio screen).
    center?: boolean;
  }

  let { line, wrap = false, center = false }: Props = $props();
  const shown = $derived(parts(...line));
</script>

<span class="parts" class:wrap class:center
  >{#each shown as part, i (i)}{#if i}<Sep />{/if}<span class="part">{part}</span>{/each}</span
>

<style>
  .parts {
    display: flex;
    align-items: baseline;
    min-width: 0;
    max-width: 100%;
  }

  .part {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .parts.wrap {
    flex-wrap: wrap;
  }

  .parts.center {
    justify-content: center;
  }

  .parts.wrap > .part {
    overflow: visible;
    white-space: normal;
  }
</style>
