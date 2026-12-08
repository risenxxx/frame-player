<script lang="ts">
  /// The control bar: the menus that open above it, the seekbar and the
  /// control row, under one scrim. The page decides whether it exists at all
  /// (not on the start screen) and when it has faded far enough to leave
  /// (`gone`, from `faded`, which has to outlive this component); the mini
  /// player's tighter padding reads the page's root (`.player.mini`), so that
  /// one rule is written against the ancestor with `:global`.
  import CastMenu from '$lib/components/CastMenu.svelte';
  import ChapterMenu from '$lib/components/ChapterMenu.svelte';
  import Controls from '$lib/components/Controls.svelte';
  import QueueMenu from '$lib/components/QueueMenu.svelte';
  import SeekBar from '$lib/components/SeekBar.svelte';
  import TrackMenu from '$lib/components/TrackMenu.svelte';
  import { diag, runDiagnosis } from '$lib/cast-diagnosis.svelte';
  import { bars } from '$lib/bars.svelte';
  import { chrome, toggleFullscreen } from '$lib/chrome.svelte';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { overlays, toggleMenu } from '$lib/overlays.svelte';
  import { cycleLoop } from '$lib/player.svelte';
  import { removeFromQueue } from '$lib/playlist.svelte';
  import { resume } from '$lib/resume.svelte';
  import { seekbar } from '$lib/seekbar.svelte';
  import { addTrackFile, nudgeDelayHere, resetDelayHere, selectTrack } from '$lib/tracks.svelte';
  import { mini } from '$lib/window-prefs.svelte';

  interface Props {
    /// Faded out and taken off the page — see `faded`.
    gone: boolean;
  }

  let { gone }: Props = $props();
  // Version 2's glass prototype (FPUI_GLASS=native|mpv): a native layer at the bar's box.
  const glassLayer =
    typeof document !== 'undefined' && ['native', 'mpv'].includes(document.documentElement.dataset.glass ?? '');

  // The bar gives its own focus back as it goes. A press anywhere on it focuses it (`tabindex="-1"`, so
  // that the press takes the focus off a button), and Skathi draws a focused box with its `:focus` rung
  // over the animated style: the rung carries the cascade's later rules as declared, `.hidden`'s
  // `opacity: 0` among them, so a focused bar vanished in the fade's first frame and came back the same
  // way, every time until something else took the focus (KNOWN-ISSUES 104). A focused button in the bar
  // is left alone: only the bar's own box fades. `pre`, so the blur is in before the class is.
  $effect.pre(() => {
    if ((chrome.idle || chrome.oscAway) && bars.oscEl && document.activeElement === bars.oscEl) bars.oscEl.blur();
  });
</script>

<!-- The click handler is a guard, not an affordance: it stops a click on the
     bar reaching the video's play/pause. There is nothing here to activate
     from the keyboard — every control inside is a real button, reachable on
     its own — so a keydown handler would add a focus stop that leads nowhere.
     `role="toolbar"` already says what this is. The directive has to be a
     comment of its own and start with the word: prose in front of it and it
     is not seen at all. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="osc"
  class:hidden={chrome.idle || chrome.oscAway}
  class:gone
  class:pip={mini.on}
  bind:this={bars.oscEl}
  role="toolbar"
  tabindex="-1"
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
  onmouseenter={() => (chrome.oscHover = true)}
  onmouseleave={() => (chrome.oscHover = false)}
>
  {#if glassLayer}<sk-layer name="glass" class="glass-layer"></sk-layer>{/if}
  {#if overlays.menu === 'queue'}
    <QueueMenu
      close={() => (overlays.menu = null)}
      onRemove={(index) => void removeFromQueue(index)}
    />
  {:else if overlays.menu === 'chapter'}
    <ChapterMenu close={() => (overlays.menu = null)} />
  {:else if overlays.menu === 'cast'}
    <CastMenu
      close={() => (overlays.menu = null)}
      diagBusy={diag.busy}
      onDiagnose={(device) => {
        overlays.menu = null;
        void runDiagnosis(device);
      }}
    />
  {:else if overlays.trackMenu}
    <!-- Keyed so a menu opened on the other kind starts on its first page. -->
    {#key overlays.trackMenu}
      <TrackMenu
        kind={overlays.trackMenu}
        close={() => (overlays.menu = null)}
        onSelect={(k, tr) => { overlays.menu = null; selectTrack(k, tr); }}
        onAddFile={(k) => void addTrackFile(k)}
        onNudgeDelay={nudgeDelayHere}
        onResetDelay={resetDelayHere}
      />
    {/key}
  {/if}

  <div class="oscscrim" class:hdr={hdrPicture.on} aria-hidden="true"></div>
  <SeekBar
    barDuration={resume.barDuration}
    chapterMarks={seekbar.chapterMarks}
    abRegion={seekbar.abRegion}
    hoverChapter={seekbar.hoverChapter}
    hasThumbs={seekbar.hasThumbs}
    thumbAspect={seekbar.thumbAspect}
    mini={mini.on}
  />
  <!-- The mini player has no row of buttons: its controls are in the picture (MiniButton.svelte). -->
  {#if !mini.on}
    <Controls
      mini={mini.on}
      fullscreen={chrome.fullscreen}
      openMenu={overlays.menu}
      onToggleMenu={toggleMenu}
      onCycleLoop={cycleLoop}
      onToggleFullscreen={() => void toggleFullscreen()}
    />
  {/if}
</div>

<style>
  .osc {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    /* No top padding: those 44px were pure gradient with no controls, yet they
       caught clicks (see .topbar). The gradient moved into .oscscrim, which
       reaches 64px over the bar and receives no events.
       20px at the sides is the window's one edge — see `.controls` in
       Controls.svelte, which is what else sits on it. */
    padding: 0 20px 12px;
    /* Its own stacking context, so that z-index: -1 on .oscscrim lowers the
       gradient under the controls without dropping it behind the whole bar. */
    isolation: isolate;
    /* `--chrome-fade`: see `.topbar`, and `chrome.unsteady` for why. */
    transition: opacity var(--chrome-fade, 0.25s) ease, transform var(--chrome-fade, 0.25s) ease;
  }

  /* An element and not a pseudo-element: Skathi paints no gradient on one (see `.topscrim`). */
  .oscscrim {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    top: -64px;
    /* Held for its first 30 %, then one S-curve up to nothing, in 16 steps (the owner's choice by eye).
       52 % at the line of times, where the bar begins: the six stops this replaces had 61 % there for
       4.5:1 over a white picture and this gives about 4.2:1. They changed slope at each stop, and every
       change read as an edge. */
    background: linear-gradient(
      to top,
      rgba(0, 0, 0, 0.760) 0%,
      rgba(0, 0, 0, 0.760) 6.25%,
      rgba(0, 0, 0, 0.760) 12.50%,
      rgba(0, 0, 0, 0.760) 18.75%,
      rgba(0, 0, 0, 0.760) 25%,
      rgba(0, 0, 0, 0.760) 31.25%,
      rgba(0, 0, 0, 0.752) 37.50%,
      rgba(0, 0, 0, 0.718) 43.75%,
      rgba(0, 0, 0, 0.650) 50%,
      rgba(0, 0, 0, 0.551) 56.25%,
      rgba(0, 0, 0, 0.431) 62.50%,
      rgba(0, 0, 0, 0.304) 68.75%,
      rgba(0, 0, 0, 0.187) 75%,
      rgba(0, 0, 0, 0.094) 81.25%,
      rgba(0, 0, 0, 0.033) 87.50%,
      rgba(0, 0, 0, 0.005) 93.75%,
      rgba(0, 0, 0, 0.000) 100%
    );
    pointer-events: none;
    /* MANDATORY. By the painting rules an absolutely positioned box lands
       ABOVE ordinary in-flow children (.seekrow, .controls), and the gradient
       darkened the buttons — they looked disabled. This did not happen before,
       because the gradient was the bar's own background and backgrounds are
       painted first. The same scheme works on .topbar without z-index only
       because its children are themselves absolutely positioned and come after
       the scrim in DOM order. */
    z-index: -1;
  }

  /* An HDR picture on a display showing it as HDR (hdr-picture.svelte.ts): from 0.88, and held for
     45 % (the owner's choice by eye on a MacBook's display). */
  @media (dynamic-range: high) {
    .oscscrim.hdr {
      background: linear-gradient(
        to top,
        rgba(0, 0, 0, 0.880) 0%,
        rgba(0, 0, 0, 0.880) 6.25%,
        rgba(0, 0, 0, 0.880) 12.50%,
        rgba(0, 0, 0, 0.880) 18.75%,
        rgba(0, 0, 0, 0.880) 25%,
        rgba(0, 0, 0, 0.880) 31.25%,
        rgba(0, 0, 0, 0.880) 37.50%,
        rgba(0, 0, 0, 0.880) 43.75%,
        rgba(0, 0, 0, 0.874) 50%,
        rgba(0, 0, 0, 0.826) 56.25%,
        rgba(0, 0, 0, 0.715) 62.50%,
        rgba(0, 0, 0, 0.551) 68.75%,
        rgba(0, 0, 0, 0.365) 75%,
        rgba(0, 0, 0, 0.195) 81.25%,
        rgba(0, 0, 0, 0.071) 87.50%,
        rgba(0, 0, 0, 0.011) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }

    /* Windows, the window in half float for the brighter text (shell/hdr-text.svelte.ts): the alpha that
       lets through what the stops above do in the 8-bit window, each through `halfFloatAlpha`. */
    :global(html[data-hdr-window]) .oscscrim.hdr {
      background: linear-gradient(
        to top,
        rgba(0, 0, 0, 0.958) 0%,
        rgba(0, 0, 0, 0.958) 6.25%,
        rgba(0, 0, 0, 0.958) 12.50%,
        rgba(0, 0, 0, 0.958) 18.75%,
        rgba(0, 0, 0, 0.958) 25%,
        rgba(0, 0, 0, 0.958) 31.25%,
        rgba(0, 0, 0, 0.958) 37.50%,
        rgba(0, 0, 0, 0.958) 43.75%,
        rgba(0, 0, 0, 0.955) 50%,
        rgba(0, 0, 0, 0.932) 56.25%,
        rgba(0, 0, 0, 0.871) 62.50%,
        rgba(0, 0, 0, 0.741) 68.75%,
        rgba(0, 0, 0, 0.547) 75%,
        rgba(0, 0, 0, 0.322) 81.25%,
        rgba(0, 0, 0, 0.117) 87.50%,
        rgba(0, 0, 0, 0.018) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }
  }

  .osc.hidden {
    opacity: 0;
    transform: translateY(10px);
    pointer-events: none;
  }

  /* Faded out and taken off the page: the seekbar under a transparent bar is
     still written on every video frame, and still painted. See `faded`. */
  .osc.gone {
    visibility: hidden;
  }

  /* The mini player: the seekbar 12px from the window's sides and bottom alike, its times over its
     ends (Overrides.svelte restates this over the panels' rules). */
  :global(.player.mini) .osc {
    padding: 0 12px 12px;
  }
</style>
