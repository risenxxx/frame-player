<script lang="ts">
  /// The announcement's button in the title bar, beside the update button.
  ///
  /// `accent` is version 1's answer to the feed's emphasis: an amber ring —
  /// the colour of Frame Player 2's icon — over a near-opaque dark fill, so it
  /// reads over a bright frame, with the tag as a large pill. `quiet` is a
  /// neutral outline. Folded, it is the mark alone with a dot: the film's
  /// title comes first (see announce/fit.ts), and the update button never
  /// gives way.
  ///
  /// A hidden copy at full width is always laid out beside it, so the fold is
  /// decided from the full width even while the mark is what is drawn.
  import type { Entry } from '$lib/announce/feed';
  import { localise } from '$lib/announce/feed';
  import { locale } from '$lib/i18n.svelte';
  import Mark from './Mark.svelte';

  interface Props {
    entry: Entry;
    folded: boolean;
    /// Outer widths, margin included, for the fold arithmetic.
    fullWidth?: number;
    drawnWidth?: number;
    onopen: () => void;
  }
  let { entry, folded, fullWidth = $bindable(0), drawnWidth = $bindable(0), onopen }: Props = $props();

  const lang = $derived(locale());
  const label = $derived(localise(entry.label, lang));
  const tag = $derived(entry.tag ? localise(entry.tag, lang) : null);
  const short = $derived(localise(entry.short, lang));
  const emphasis = $derived(entry.show.titlebar?.emphasis ?? 'quiet');

  /// The 8px gap to the update button is part of the button's footprint.
  const MARGIN = 8;
  let fullEl = $state<HTMLElement | null>(null);
  let drawnEl = $state<HTMLElement | null>(null);

  $effect(() => {
    const els = [fullEl, drawnEl].filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    const measure = () => {
      fullWidth = (fullEl?.offsetWidth ?? 0) + MARGIN;
      drawnWidth = (drawnEl?.offsetWidth ?? 0) + MARGIN;
    };
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of els) ro.observe(el);
    return () => ro.disconnect();
  });
</script>

{#snippet content()}
  <Mark size={13} />
  <span class="lbl">{label}</span>
  {#if tag}<em class="tag">{tag}</em>{/if}
{/snippet}

<span class="slot">
  <button
    bind:this={drawnEl}
    class="annbtn"
    class:accent={emphasis === 'accent' && !folded}
    class:quiet={emphasis === 'quiet' && !folded}
    class:folded
    data-tip={short}
    data-tip-below
    aria-label={tag ? `${label}, ${tag}: ${short}` : `${label}: ${short}`}
    onclick={onopen}
  >
    {#if folded}
      <Mark size={15} />
    {:else}
      {@render content()}
    {/if}
  </button>
  <!-- The measuring copy: laid out, never painted, never reached. -->
  <span bind:this={fullEl} class="annbtn measure" class:accent={emphasis === 'accent'} class:quiet={emphasis === 'quiet'} aria-hidden="true">
    {@render content()}
  </span>
</span>

<style>
  .slot {
    position: relative;
    display: flex;
    align-items: center;
    margin-right: 8px;
  }

  .annbtn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 25px;
    border: 0;
    border-radius: 999px;
    padding: 4px 12px;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.02em;
    line-height: 17px;
    white-space: nowrap;
    cursor: pointer;
    color: #f1f1f4;
    background: rgba(34, 34, 43, 0.92);
  }

  /* The ring is a border painted by a gradient under a fill clipped to the
     padding box: one element, no SVG stretched to its size. */
  .annbtn.accent {
    border: 1px solid transparent;
    padding: 3px 11px;
    color: #ffe9cd;
    background:
      linear-gradient(rgba(38, 27, 20, 0.96), rgba(38, 27, 20, 0.96)) padding-box,
      linear-gradient(100deg, #ffd08a, #f0843a 50%, #d4471f) border-box;
  }

  .annbtn.accent:hover {
    background:
      linear-gradient(rgba(66, 42, 25, 0.97), rgba(66, 42, 25, 0.97)) padding-box,
      linear-gradient(100deg, #ffd08a, #f0843a 50%, #d4471f) border-box;
  }

  .annbtn.quiet {
    border: 1px solid rgba(255, 255, 255, 0.2);
    padding: 3px 11px;
  }

  .annbtn.quiet:hover {
    background: rgba(56, 56, 68, 0.96);
    border-color: rgba(255, 255, 255, 0.36);
  }

  /* The large pill: inset 3px from the ring above and below (23px inside the
     ring, 17px pill) and 3.5px at the right (the 11px padding less 7.5px):
     at 150 % its right edge lands between device pixels and its antialiased
     edge made an equal 3px read narrower than the top and bottom. */
  .tag {
    font-style: normal;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 17px;
    border-radius: 999px;
    padding: 0 8px;
    margin-right: -7.5px;
    background: linear-gradient(100deg, #f5a24b, #e0622e);
    color: #241003;
  }

  .quiet .tag {
    background: rgba(255, 255, 255, 0.16);
    color: #f1f1f4;
  }

  .annbtn.folded {
    position: relative;
    width: 28px;
    height: 28px;
    padding: 0;
    justify-content: center;
    border: 1px solid rgba(255, 255, 255, 0.14);
  }

  .annbtn.folded:hover {
    background: rgba(56, 56, 68, 0.96);
  }

  /* The dot says there is something behind the mark. */
  .annbtn.folded::after {
    content: '';
    position: absolute;
    right: -1px;
    top: -1px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #f59a3e;
    box-shadow: 0 0 0 2px #101016;
  }

  .measure {
    position: absolute;
    right: 0;
    visibility: hidden;
    pointer-events: none;
  }
</style>
