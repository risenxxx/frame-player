<script lang="ts">
  /// The mini player's own controls, as the system's picture in picture has them (the owner,
  /// 2026-12-02): the way back to the window in the top left corner and play and pause in the middle of
  /// the picture. No close button (the owner, later the same day): the keys and the window's own close
  /// stay. The seekbar with its two times is the control bar's
  /// (Osc.svelte, `.pip`), which has no row of buttons here. All of it fades with the rest of the
  /// interface (`.idle-ui` on the page's root) and is not there outside the mini player. A click on
  /// the picture and the keys do what they did.
  ///
  /// The corner is a rounded square as the system's: its radius is no answer to the window's own
  /// corner, which the system decides, and it stands 10px in from it.
  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { t } from '$lib/i18n.svelte';
  import { withKey } from '$lib/keys.svelte';
  import { playback, togglePause } from '$lib/playback.svelte';
  import { player } from '$lib/player.svelte';
  import { seek } from '$lib/seek.svelte';
  import { thumbs } from '$lib/thumbs.svelte';
  import { mini, toggleMini } from '$lib/window-prefs.svelte';

  const stop = (e: Event) => e.stopPropagation();

  /// The hover preview's picture where the host draws it (an HDR file playing as HDR, and the exact frame
  /// under a resting cursor: `thumbs.layered`) is a native layer under the whole page, so this button,
  /// page content, would paint over it where the two meet; the preview's outline, page content too and
  /// later in the page, stays over the button. The button is therefore cut where that layer is: a
  /// `clip-path` with the layer's rounded box as a hole, in the button's own coordinates, so what is left
  /// of it is what the page's own frame (an SDR storyboard cell) would have left uncovered.
  let playEl = $state<HTMLElement | null>(null);
  let playCut = $state('');
  $effect(() => {
    const b = thumbs.layered ? thumbs.liveBox : null;
    if (!b || !playEl || b.w <= 0 || b.h <= 0) {
      playCut = '';
      return;
    }
    const el = playEl;
    // The box changes on a hover move, but an exact frame can also arrive while the window is resized by
    // hand, and nothing reads a box from script then: put off to the release (`deferWhileResizing`).
    const measure = () => {
      const r = el.getBoundingClientRect();
      const x = b.x - r.left;
      const y = b.y - r.top;
      if (x >= r.width || y >= r.height || x + b.w <= 0 || y + b.h <= 0) {
        playCut = '';
        return;
      }
      playCut = cutOut(x, y, b.w, b.h, b.r, r.width, r.height);
    };
    if (deferWhileResizing(measure)) return () => forgetDeferred(measure);
    measure();
  });

  /// `clip-path` keeping everything around the button (its shadow too) but a rounded box at `x, y`.
  function cutOut(x: number, y: number, w: number, h: number, radius: number, bw: number, bh: number): string {
    const m = 24; // past the drop shadow's reach on every side
    // The hole inside the outer box: a part of it outside would count as inside under `evenodd`. Nothing of
    // the button is drawn out there, so a corner cut off this way changes nothing that shows.
    const x0 = Math.max(x, -m);
    const y0 = Math.max(y, -m);
    w = Math.min(x + w, bw + m) - x0;
    h = Math.min(y + h, bh + m) - y0;
    x = x0;
    y = y0;
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    const f = (n: number) => Math.round(n * 100) / 100;
    const outer = `M${-m} ${-m}H${f(bw + m)}V${f(bh + m)}H${-m}Z`;
    const hole =
      `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)}` +
      `V${f(y + h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}` +
      `H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)}` +
      `V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`;
    return `path(evenodd, "${outer} ${hole}") border-box`;
  }
</script>

{#if mini.on}
  <!-- The way back goes too while the seekbar is held: in the smallest mini player (240x135) the drag's
       hint reaches it. -->
  <button
    class="minibtn mini-corner back"
    class:away={seek.dragging}
    data-tip={withKey(t('ctx.mini_exit'), 'mini')}
    aria-label={t('ctx.mini_exit')}
    ondblclick={stop}
    onclick={(e) => {
      e.stopPropagation();
      void toggleMini();
    }}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M17.5 17.5 7 7M7 15V7h8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
  {#if player.hasFile}
    <!-- Away while the seekbar is held: the drag's popup stands where it is, and in the smallest mini
         player the two would overlap. Not rendered rather than faded: the class's opacity was not
         drawn over this button's drop-shadow (task 11's captures), and a hidden button takes no click. -->
    {#if !seek.dragging}
    <button
      bind:this={playEl}
      class="mini-play"
      class:hdr={hdrPicture.on}
      style:clip-path={playCut || null}
      data-tip={withKey(t('osc.play'), 'pause')}
      aria-label={t('osc.play')}
      ondblclick={stop}
      onclick={(e) => {
        e.stopPropagation();
        togglePause();
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {#if playback.paused}
          <path fill="currentColor" d="M8 5.5v13c0 .8.9 1.3 1.6.8l10-6.5a1 1 0 0 0 0-1.6l-10-6.5c-.7-.5-1.6 0-1.6.8z" />
        {:else}
          <rect x="6" y="5" width="4" height="14" rx="2" fill="currentColor" />
          <rect x="14" y="5" width="4" height="14" rx="2" fill="currentColor" />
        {/if}
      </svg>
    </button>
    {/if}
  {/if}
{/if}

<style>
  .mini-corner {
    position: absolute;
    top: 10px;
    z-index: 20;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: rgba(28, 28, 34, 0.62);
    backdrop-filter: blur(12px);
    color: #f2f2f6;
    cursor: pointer;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .mini-corner.back {
    left: 10px;
  }

  .mini-corner.away {
    opacity: 0;
    pointer-events: none;
  }

  .mini-corner svg {
    width: 16px;
    height: 16px;
  }

  .mini-corner:hover {
    background: rgba(48, 48, 58, 0.8);
    color: #fff;
  }

  /* Play and pause in the picture's middle, white with a shade under it and no plate, as the system's. */
  .mini-play {
    position: absolute;
    left: 50%;
    top: 50%;
    z-index: 20;
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    margin: -32px 0 0 -32px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: #fff;
    cursor: pointer;
    filter: drop-shadow(0 1px 6px rgba(0, 0, 0, 0.55));
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  /* Across the picture, the plate in its middle: a box hung from the middle shrank to the half of the
     width right of it and cut the line in the smallest mini player. */
  .mini-play svg {
    width: 44px;
    height: 44px;
  }

  .mini-play:hover {
    background: rgba(0, 0, 0, 0.18);
  }

  /* Over an HDR picture shown as HDR the shade alone does not hold the white mark: a plate under it. */
  @media (dynamic-range: high) {
    .mini-play.hdr {
      background: rgba(0, 0, 0, 0.85);
    }

    .mini-play.hdr:hover {
      background: rgba(0, 0, 0, 0.92);
    }

    /* Windows, the window in half float (shell/hdr-text.svelte.ts `halfFloatAlpha`): what 0.85 and 0.92
       let through in the 8-bit window. */
    :global(html[data-hdr-window]) .mini-play.hdr {
      background: rgba(0, 0, 0, 0.944);
    }

    :global(html[data-hdr-window]) .mini-play.hdr:hover {
      background: rgba(0, 0, 0, 0.974);
    }
  }

  :global(.player.mini.idle-ui) .mini-corner,
  :global(.player.mini.idle-ui) .mini-play {
    opacity: 0;
    pointer-events: none;
  }

  .mini-corner:focus-visible,
  .mini-play:focus-visible {
    outline: 2px solid var(--accent-hi);
    outline-offset: 2px;
  }
</style>
