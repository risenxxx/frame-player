<script lang="ts">
  /// The frame at the head of a chapter's or a queue entry's row, with how far
  /// it was watched under it. Its box is there before the picture is, so that
  /// one arriving moves nothing; the list says which are wanted (`seen`).
  import { stillOf, type Wanted } from '$lib/stills.svelte';

  let { of, done = 0 }: { of: Wanted; done?: number } = $props();

  const url = $derived(stillOf(of));
</script>

<span class="menu-still" data-still={of.pos} data-still-path={of.path}>
  {#if url}<img src={url} alt="" draggable="false" />{/if}
  {#if done > 0}<span class="menu-still-bar"><span style="width: {done * 100}%"></span></span>{/if}
</span>

<style>
  .menu-still {
    position: relative;
    flex: none;
    display: block;
    width: 70px;
    height: 39px;
    border-radius: 6px;
    overflow: hidden;
    background: var(--fill);
  }

  .menu-still img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .menu-still-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    background: rgba(0, 0, 0, 0.8);
  }

  .menu-still-bar > span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }
</style>
