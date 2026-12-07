<script lang="ts">
  /// The way to a finer drag while the seekbar is held (precise-seek.ts): at the top of the picture, in
  /// the middle, on a slight shade, in the window and in the mini player alike (the owner, task 13 and
  /// after it). The popup by the track keeps the time, the chapter and nothing else; there the line
  /// stood beside them and pushed them up, in a mini player it had no room at all.
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { t } from '$lib/i18n.svelte';
  import { player } from '$lib/player.svelte';
  import { seek } from '$lib/seek.svelte';
  import { mini } from '$lib/window-prefs.svelte';
</script>

{#if player.hasFile && seek.dragging}
  <div class="precise-hint" class:mini={mini.on} class:hdr={hdrPicture.on} aria-hidden="true">
    <span class:on={seek.precise}>{t('seek.precise_hint')}</span>
  </div>
{/if}

<style>
  .precise-hint {
    position: absolute;
    /* Under the title bar, where the OSD stands (`--top-reach`, bars.svelte.ts). */
    top: calc(var(--top-reach, 48px) + 12px);
    left: 10px;
    right: 10px;
    z-index: 20;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }

  .precise-hint.mini {
    top: 10px;
  }

  .precise-hint > span {
    min-width: 0;
    padding: 4px 12px 5px;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.45);
    color: #d6d6de;
    font-size: 12.5px;
    line-height: 16px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .precise-hint.mini > span {
    padding: 3px 10px 4px;
    font-size: 11.5px;
    line-height: 15px;
  }

  /* Above the bar: the drag is the precise one. */
  .precise-hint > span.on {
    color: #fff;
  }

  /* Over an HDR picture shown as HDR, 45 % lets a highlight through brighter than the line. 82 % left
     the resting line at 3.0 to 1 over a highlight in an 8-bit window; 90 % is counted to give 4.6. */
  @media (dynamic-range: high) {
    .precise-hint.hdr > span {
      background: rgba(0, 0, 0, 0.9);
    }

    /* Windows, the window in half float (shell/hdr-text.svelte.ts `halfFloatAlpha`): what 0.9 lets
       through in the 8-bit window. */
    :global(html[data-hdr-window]) .precise-hint.hdr > span {
      background: rgba(0, 0, 0, 0.967);
    }
  }
</style>
