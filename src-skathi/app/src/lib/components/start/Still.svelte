<script lang="ts">
  /// The picture of a card: the frame it was left at and how far that is, or
  /// what stands for a frame there is none of — a link's tile, a file that is
  /// gone, the plain ground a frame will arrive on.
  ///
  /// Its box is its width by 16:9 whatever it holds, so that a picture arriving
  /// moves nothing.
  import { isNetworkSource } from '$lib/player.svelte';
  import { linkHost, type RecentItem } from '$lib/recents';
  import { parseTorrentUrl } from '$lib/source';
  import Blurred from '$lib/components/Blurred.svelte';
  import Glyph from './Glyph.svelte';

  interface Props {
    item: RecentItem;
  }

  let { item }: Props = $props();

  const torrent = $derived(parseTorrentUrl(item.path) !== null);
  const done = $derived(item.dur > 0 ? Math.min(100, (item.pos / item.dur) * 100) : 0);

  /// The picture's own shape, once it has loaded. A frame of a film fills the 16:9 box; an upright one
  /// (a phone's video) stands whole in the middle of it, over a blurred copy of itself, as a torrent's
  /// upright poster does (TorrentCard); `cover` cut it to a strip as wide as the card. Its width is
  /// written as a share of the box, so no engine's `contain` is relied on.
  let natural = $state<{ src: string; w: number; h: number } | null>(null);
  const shape = $derived(item.poster && natural?.src === item.poster ? natural : null);
  const upright = $derived(!!shape && shape.w / shape.h < 16 / 9 - 0.05);
  const uprightShare = $derived(shape ? ((shape.w / shape.h) * 9 * 100) / 16 : 100);

  function measured(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (item.poster && img.naturalWidth > 0 && img.naturalHeight > 0) natural = { src: item.poster, w: img.naturalWidth, h: img.naturalHeight };
  }
</script>

<span class="still" class:gone={item.missing}>
  {#if item.missing}
    <span class="still-tile"><Glyph name="folder" size={26} /></span>
  {:else if item.poster}
    {#if upright}
      <!-- Baked, not filtered: a `filter: blur()` is drawn again with every frame. -->
      <span class="still-wash"><Blurred src={item.poster} /><span class="still-dim"></span></span>
    {/if}
    <img
      src={item.poster}
      alt=""
      draggable="false"
      class:upright
      style={upright ? `width: ${uprightShare}%; left: ${(100 - uprightShare) / 2}%` : ''}
      onload={measured}
    />
  {:else if torrent}
    <span class="still-tile"><Glyph name="film" size={24} /></span>
  {:else if isNetworkSource(item.path)}
    <span class="still-tile">
      <Glyph name="link" size={22} />
      <span class="still-host">{linkHost(item.path)}</span>
    </span>
  {/if}
  {#if !item.missing && done > 0}
    <span class="still-bar"><span style="width: {done}%"></span></span>
  {/if}
</span>

<style>
  .still {
    position: relative;
    display: block;
    flex: none;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: var(--r1);
    overflow: hidden;
    background: var(--card-hi);
  }

  .still.gone {
    background: var(--card);
    box-shadow: inset 0 0 0 1px var(--line);
  }

  /* Under the pointer (or the keyboard's focus) on the card, the frame comes closer and the progress
     line thickens, as version 1's rail did. Never quite at scale 1: a picture on fractional
     coordinates is snapped at an exact identity and not while scaled, which was a one-pixel jump at
     the end of the zoom back. */
  .still img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scale(1.001);
    transition: transform 280ms cubic-bezier(0.2, 0.7, 0.3, 1);
  }

  /* Whole, at the box's height, its width set from its shape (`uprightShare`). */
  .still img.upright {
    position: absolute;
    top: 0;
  }

  .still-wash {
    position: absolute;
    inset: 0;
  }

  .still-dim {
    position: absolute;
    inset: 0;
    background: rgb(0 0 0 / 0.28);
  }

  :global(.card-open:hover) .still img,
  :global(.card-open:focus-visible) .still img {
    transform: scale(1.06);
  }

  .still-tile {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 0 12px;
    color: var(--fg3);
  }

  .still-host {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
    line-height: 17px;
  }

  /* 6px drawn at 4, and the whole 6 under the pointer: thickened with `scaleY` from its bottom
     edge, never with `height`, so nothing is laid out again. */
  .still-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 6px;
    /* Dark enough over any picture for every accent to be 3:1 on it. */
    background: rgba(0, 0, 0, 0.8);
    transform: scaleY(0.6667);
    transform-origin: bottom;
    transition: transform 140ms ease;
  }

  :global(.card-open:hover) .still-bar,
  :global(.card-open:focus-visible) .still-bar {
    transform: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .still img,
    .still-bar {
      transition: none;
    }
  }

  .still-bar span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }
</style>
