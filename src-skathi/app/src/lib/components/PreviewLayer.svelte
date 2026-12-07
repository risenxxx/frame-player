<script lang="ts">
  import { thumbs } from '$lib/thumbs.svelte';
</script>

<!-- The exact frame under a resting cursor, drawn by the host's preview core on a native layer under
     the page (V2-12), and for an HDR file playing as HDR the storyboard's cells as HDR pictures. The seekbar's popup is moved by a `transform`, and a transform does not reach a
     native layer: Skathi places one by its element's layout box alone. So the element is here, out
     of everything that moves, laid out at the box the popup's outline was measured at
     (`thumbs.liveBox`), and the popup itself paints nothing inside that outline. -->
{#if thumbs.layered && thumbs.liveBox}
  {@const b = thumbs.liveBox}
  <sk-layer
    name="preview"
    class="preview-layer"
    style="left: {b.x}px; top: {b.y}px; width: {b.w}px; height: {b.h}px; border-radius: {b.r}px"
  ></sk-layer>
{/if}

<style>
  .preview-layer {
    position: fixed;
    display: block;
    pointer-events: none;
  }
</style>
