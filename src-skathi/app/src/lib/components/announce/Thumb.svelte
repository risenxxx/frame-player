<script lang="ts">
  /// A picture from the feed, fetched by the host (`announceMedia`, checked against the feed's
  /// checksum) and shown from a blob: the page itself never reaches for a feed's address. Until it
  /// arrives — or if it never does — the box keeps its size and its dark fill.
  import { mediaUrl } from '$lib/announce.svelte';

  interface Props {
    src: string;
    sha256: string;
    alt: string;
    class?: string;
  }
  let { src, sha256, alt, class: cls = '' }: Props = $props();

  let url = $state<string | null>(null);
  $effect(() => {
    let live = true;
    url = null;
    void mediaUrl(src, sha256).then((u) => {
      if (live) url = u;
    });
    return () => {
      live = false;
    };
  });
</script>

<div class="ann-media {cls}" role={alt ? 'img' : undefined} aria-label={alt || undefined}>
  {#if url}<img src={url} alt="" draggable="false" />{/if}
</div>

<style>
  .ann-media {
    overflow: hidden;
    background: #000;
  }

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
