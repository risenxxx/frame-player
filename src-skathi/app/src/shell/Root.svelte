<script lang="ts">
  import Layout from '../routes/+layout.svelte';
  import Page from '../routes/+page.svelte';
  import Overrides from './Overrides.svelte';
  import { cast } from '$lib/cast.svelte';
</script>

<!-- mpv's picture, under the whole interface: what version 1's transparent window showed through.
     The host fills one of these, by route:
     - `<sk-surface name="video">`: the element's whole layout at about the video's pixel count,
       stretched over the element (Skathi's upscale, `image-rendering: auto`);
     - `<sk-surface name="overlay">`: subtitles and mpv's OSD drawn for the element's size, straight
       alpha. On Windows it is the bottom third of the video until the host reports text above
       that (`data-sk-overlay-band`, `data-sk-overlay-full`, set by start.ts);
     - `<sk-layer name="video">`: a native layer of the host's under this element (the macOS child
       route, the Windows `sklayer` route). It paints nothing on the other routes. -->
<sk-layer name="video" class="sk-video"></sk-layer>
<sk-surface name="video" class="sk-video"></sk-surface>
<sk-surface name="overlay" class="sk-video sk-overlay"></sk-surface>
<!-- While a television plays, the picture under the page is the frame the cast started from, paused, and
     nobody's to watch: this window is a remote (CastScreen.svelte). This is the casting screen's ground, the card's
     own glow (`.cast-ground`), over the picture and under the whole interface, so no frame of it shows for the
     length of the cast — not through the card, and not while the interface is away for a fullscreen change
     (`data-fs-anim` below hides `.sk-ui`, and this stays, drawn at the window's size at each step; it is the
     card's own ground, so the card's words simply go and come back on it). -->
{#if cast.remote}<div class="sk-cast-ground cast-ground"></div>{/if}
<div class="sk-ui"><Layout><Page /></Layout></div>
<Overrides />

<style>
  .sk-video {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: fill;
    image-rendering: auto;
  }
  /* The layer's picture for the glass is only the bottom strip of the video (backdrop.rs,
     FPUI_GLASS_STRIP), as wide as the box: fitted whole and at the bottom it lands on the video's own
     bottom rows. The whole picture (strip 0) fits the box either way. The native layer itself is
     placed by the element's box, not by these. */
  sk-layer.sk-video {
    object-fit: contain;
    object-position: 50% 100%;
  }
  .sk-overlay {
    pointer-events: none;
  }
  :global(html[data-sk-overlay-band]:not([data-sk-overlay-full])) .sk-overlay {
    top: auto;
    bottom: 0;
    height: calc(100% / 3);
  }
  /* Its picture is `.cast-ground` (app.css), the card's own: through a fullscreen change on Windows the
     page goes on being drawn with this alone, the glow where the card had it. */
  .sk-cast-ground {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }
  .sk-ui {
    position: fixed;
    inset: 0;
  }
  /* FPUI_FS_ANIM (host/fullscreen.ts `setFullscreen`): the picture moves on its own, so the interface is
     away for the transition, and the page's black veil for as long as the flag is on (it comes down
     before the host hears of the transition). The veil by name: `visibility: hidden` on `.sk-ui` did
     not take its fixed-position veil with it (measured: the veil's fade over the picture). */
  :global(html[data-fs-anim]) .sk-ui {
    opacity: 0;
  }
  :global(html[data-fs-anim-on] .veil) {
    display: none !important;
  }
  /* The page's drag attribute (TopBar) as Skathi's drag region (titleBarStyle "hidden"). */
  :global([data-drag-region]) {
    app-region: drag;
  }
  :global([data-drag-region] button), :global([data-drag-region] input), :global([data-drag-region] a) {
    app-region: no-drag;
  }
</style>
