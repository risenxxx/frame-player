<script lang="ts">
  /// "RTX OFF" out of the right edge, covered by "RTX ON", and gone: NVIDIA's
  /// upscaler has just taken the picture. A wink at the way the feature is
  /// advertised, and the one place that says so without the menu open. Drawn
  /// here from boxes and two words, with no mark of NVIDIA's own.
  import { t } from '$lib/i18n.svelte';

  interface Props {
    /// The upscaler is enlarging the picture now (`upscale.rtxOn`).
    on: boolean;
    /// The corner window has no room for it.
    mini: boolean;
  }

  let { on, mini }: Props = $props();

  /// The whole of it, in and out: the length of the `rtx-*` animations below.
  const LIFE_MS = 2250;

  let up = $state(false);

  /// `on` is read through to the state it is computed from, so a re-read of
  /// the driver's answer that came back the same (each opening of the Picture
  /// menu asks again) would rerun the effect below; a `$derived` lets through
  /// only a change of the value itself.
  const isOn = $derived(on);

  // Raised by the change to on, not by being on: it reports a moment.
  $effect(() => {
    if (!isOn) {
      up = false;
      return;
    }
    up = true;
    const end = setTimeout(() => (up = false), LIFE_MS);
    return () => clearTimeout(end);
  });

  /// "RTX ON" as its two words: the plate sets them on two lines.
  const words = $derived(t('upscale.rtx_on').split(' '));
  const offWords = $derived(t('upscale.rtx_off').split(' '));
</script>

{#snippet label(pair: string[])}
  <span class="rtx-words"><span class="rtx-name">{pair[0]}</span><span class="rtx-state">{pair[1] ?? ''}</span></span>
{/snippet}

{#if up && !mini}
  <div class="rtx-badge afloat" aria-hidden="true">
    <div class="rtx-back"></div>
    <div class="rtx-sec">{@render label(offWords)}</div>
    <!-- The green field carries its own words and is cut by the same edge, so
         it covers "OFF" as it comes out from under the stripe; its words are
         moved back by as much, and stand still. -->
    <div class="rtx-wipe">
      <div class="rtx-fill"><div class="rtx-still">{@render label(words)}</div></div>
    </div>
    <div class="rtx-stripe"></div>
  </div>
{/if}

<style>
  /* Against the right edge under the title bar, across from the popup on the
     left (Osd.svelte). Sizes in px throughout: the shapes are `path()` clips. */
  .rtx-badge {
    position: absolute;
    top: calc(var(--top-reach, 48px) + 12px);
    right: 0;
    width: 126px;
    height: 50px;
    pointer-events: none;
    /* A readout like the popup, and under it. */
    z-index: 79;
    animation: rtx-life 2.25s both;
  }

  .rtx-back,
  .rtx-sec,
  .rtx-wipe,
  .rtx-stripe {
    position: absolute;
    top: 0;
    left: 0;
    width: 126px;
    height: 50px;
  }

  /* The plate: its left edge leans, its right one is the window's. */
  .rtx-back {
    background: #2e2e2e;
    clip-path: path('M0 0H126V50H16Z');
  }

  /* The field the words stand on, up to the stripe. */
  .rtx-sec,
  .rtx-wipe {
    clip-path: path('M0 0H70L86 50H16Z');
  }

  .rtx-sec {
    background: #5b5b5b;
  }

  .rtx-stripe {
    background: #76b900;
    clip-path: path('M72 0H75.5L91.5 50H88Z');
  }

  .rtx-fill {
    position: absolute;
    top: 0;
    left: 0;
    width: 102px;
    height: 50px;
    background: #76b900;
    clip-path: path('M0 0H102V50H16Z');
    animation: rtx-fill 2.25s both;
  }

  .rtx-still {
    position: absolute;
    top: 0;
    left: 0;
    width: 102px;
    height: 50px;
    animation: rtx-still 2.25s both;
  }

  .rtx-words {
    position: absolute;
    top: 0;
    left: 23px;
    height: 50px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    color: #fff;
    line-height: 1;
    white-space: nowrap;
  }

  .rtx-name {
    font-size: 17px;
    font-weight: 400;
  }

  .rtx-state {
    font-size: 19px;
    font-weight: 800;
  }

  @keyframes rtx-life {
    0% {
      transform: translateX(105%);
      animation-timing-function: cubic-bezier(0.2, 0.9, 0.2, 1);
    }
    13% {
      transform: translateX(0);
    }
    89% {
      transform: translateX(0);
      animation-timing-function: ease-in;
    }
    100% {
      transform: translateX(105%);
    }
  }

  @keyframes rtx-fill {
    0%,
    24% {
      transform: translateX(86px);
      animation-timing-function: cubic-bezier(0.3, 0.8, 0.2, 1);
    }
    38%,
    100% {
      transform: translateX(0);
    }
  }

  /* The fill's own travel, backwards. */
  @keyframes rtx-still {
    0%,
    24% {
      transform: translateX(-86px);
      animation-timing-function: cubic-bezier(0.3, 0.8, 0.2, 1);
    }
    38%,
    100% {
      transform: translateX(0);
    }
  }

  /* No travel: the plate is simply there, saying ON, for its moment. */
  @media (prefers-reduced-motion: reduce) {
    .rtx-badge,
    .rtx-fill,
    .rtx-still {
      animation: none;
    }
  }
</style>
