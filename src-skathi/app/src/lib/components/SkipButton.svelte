<script lang="ts">
  /// "Skip intro" / "skip credits" / "next episode".
  ///
  /// Deliberately outside `.osc`: it has to stay up while the UI is idle, which
  /// is the entire point of it — and idle is precisely when it is wanted. That
  /// costs it a `z-index`, since `.osc` comes later in DOM order and its scrim
  /// reaches 44px above the controls. It stands on the bar's top edge all the
  /// same — from where the bar is laid out (`--bar-reach`, bars.svelte.ts), not
  /// from where it is drawn, so it does not hop when the bar comes and goes.
  ///
  /// Everything it shows about time comes from the position, never a CSS clock:
  /// the draining wash is `background-size` driven by `--skip-left` and the tail
  /// fade is an inline opacity, so it survives a seek into the middle of an
  /// opening and a paused film freezes the countdown with nobody arranging it.
  import { t } from '$lib/i18n.svelte';
  import type { PlaylistEntry } from '$lib/playlist.svelte';

  /// Which announcement chapter this is. The labels live here because nothing
  /// else names them; a `SkipKind` added without an entry is a type error at the
  /// call site, which is the point.
  const SKIP_LABEL = {
    intro: 'skip.intro',
    recap: 'skip.recap',
    preview: 'skip.preview',
    trailer: 'skip.trailer',
    credits: 'skip.credits',
    ad: 'skip.ad',
  } as const;

  /// The way out of a countdown, named after what it lets play. Only the kinds
  /// that take themselves (`takesItself` in endscreen.svelte.ts) have one.
  const WATCH_LABEL: Partial<Record<keyof typeof SKIP_LABEL, 'skip.watch_intro' | 'skip.watch_recap' | 'skip.watch_credits'>> = {
    intro: 'skip.watch_intro',
    recap: 'skip.watch_recap',
    credits: 'skip.watch_credits',
  };

  interface Props {
    /// `left` drives the draining wash and `fade` the tail, both computed from
    /// the position rather than from a CSS clock — see the note above.
    hint: {
      kind: keyof typeof SKIP_LABEL;
      left: number;
      fade: number;
      /// Set on the last chapter, where the button leaves the file entirely.
      entry: PlaylistEntry | null;
    };
    mini: boolean;
    /// A countdown that takes the offer by itself: whole seconds for the label,
    /// and the share left, which the fill grows against. Null without one.
    auto: { share: number; seconds: number } | null;
    onskip: () => void;
    /// Stop the countdown and let it play.
    onwatch: () => void;
  }

  let { hint, mini, auto, onskip, onwatch }: Props = $props();

  /// On the last chapter the button leaves the file entirely, and saying
  /// "skip credits" for something that starts the next episode would be a lie
  /// about where the click leads.
  const label = $derived(t(hint.entry ? 'skip.next_episode' : SKIP_LABEL[hint.kind]));
  const watch = $derived(WATCH_LABEL[hint.kind]);
</script>

<div class="skiprow afloat" class:mini style="opacity: {hint.fade}">
  {#if auto && watch}
    <button
      class="skipwatch"
      onclick={(e) => {
        e.stopPropagation();
        onwatch();
      }}
      ondblclick={(e) => e.stopPropagation()}
    >
      {t(watch)}
    </button>
  {/if}
  <!-- While it counts down the wash fills towards the moment it is taken,
       instead of draining with the time the offer stays up: the same bar,
       read the other way, because now it says when, not how long. -->
  <button
    class="skipbtn" class:counting={auto !== null}
    style="--skip-left: {auto ? 1 - auto.share : hint.left}"
    onclick={(e) => {
      e.stopPropagation();
      onskip();
    }}
    ondblclick={(e) => e.stopPropagation()}
  >
  <span class="skip-label">
    {auto ? t('skip.auto_in', { action: label, seconds: auto.seconds }) : label}
  </span>
  <!-- Filled, like every other glyph in this player. The stroked chevrons
       that were here read as a web-page affordance among a set of solid
       Material-shaped icons. Not the OSC's next-file glyph (▶|) either:
       that one already means "next entry in the playlist". -->
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" />
  </svg>
  </button>
</div>

<style>
  /* Sits where the track menus do (same right edge, just above the bar), and is
     hidden whenever one of them is open rather than fighting it for the space.
     The surface is the shared plate, not an accent fill — over arbitrary
     video the accent shouts, and it means "on/selected" everywhere else. */
  .skiprow {
    position: absolute;
    /* The window's edge line — see `.controls` in Controls.svelte — unless the
       bar is a panel standing further in than that, or the room's panel is
       there. */
    right: max(20px, var(--bar-inset-x, 0px), var(--side-low, 0px));
    /* 10px over the bar's top edge, wherever the bar's theme and layout put
       it. This was `108px`, a 98px bar and the gap added up by hand, and a
       bar that stands off the window's edge ran 14px under the button. */
    bottom: calc(var(--bar-reach, 98px) + 10px);
    /* Above the bar, below everything in the popup scale (.osd is 30). The OSC
       is the reason this is needed at all: its scrim reaches 44px above the
       controls, and .osc comes later in DOM order with a stacking context of
       its own — so without a z-index the gradient washes over the top half of
       the button, tinting it unevenly against its own shadow. */
    z-index: 20;
    display: flex;
    align-items: stretch;
    gap: 8px;
    transition: opacity 0.3s ease;
    /* Entrance only, and a fixed duration: the button's lifetime is now the
       chapter's, so anything keyed to percentages of it would stretch a 0.2 s
       fade into three seconds on a minute-long opening. The exit is the fade
       carried by the inline opacity, which is driven by the same clock as the
       bar. */
    animation: skip-in 0.18s ease;
  }

  .skipbtn,
  .skipwatch {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 11px 18px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    /* The remaining time is the background IMAGE, drained by animating
       background-size. It was a scaled pseudo-element, and a transform distorts
       what it scales: the wash's own corners flattened as it narrowed, and its
       increasingly square left edge crept out from under the button's rounded
       one. A background is clipped by the border-radius by definition, so there
       is nothing left to distort or to escape — and it removes the ::before,
       and with it the z-index/isolation pair that gotcha 9 forces on every
       absolutely positioned pseudo-element in this file.
       White rather than accent: this reports a value, it does not offer a
       choice — the rule that keeps .seekfill white. */
    background-color: var(--plate);
    backdrop-filter: var(--plate-blur);
    background-image: linear-gradient(rgba(255, 255, 255, 0.1), rgba(255, 255, 255, 0.1));
    background-repeat: no-repeat;
    background-position: left center;
    background-size: calc(var(--skip-left, 1) * 100%) 100%;
    /* The width comes from the playback position, which arrives a handful of
       times a second — the transition is what turns those steps into a glide.
       It also means the bar cannot lie after a seek, and that a paused film
       freezes it without anyone arranging for that. */
    transition: background-size 0.3s linear;
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 15px;
    font-weight: 500;
    cursor: pointer;
  }

  /* A countdown fills brighter than the offer's drain: it is about to act. */
  .skipbtn.counting {
    background-image: linear-gradient(rgba(255, 255, 255, 0.2), rgba(255, 255, 255, 0.2));
  }

  /* The way out: the same plate without a fill, and quieter text, so the eye
     goes to what will happen and the hand finds how to stop it. */
  .skipwatch {
    background-image: none;
    color: var(--fg2);
  }

  .skipwatch:hover {
    background-color: #2a2a33;
    border-color: rgba(255, 255, 255, 0.24);
    color: var(--fg);
  }

  /* Only the color: `background` shorthand here would drop the drain gradient. */
  .skipbtn:hover {
    background-color: #2a2a33;
    border-color: rgba(255, 255, 255, 0.24);
  }

  /* The label never wraps: the button is anchored to the right edge, and a
     second line would push the chevron off its baseline. */
  .skip-label {
    white-space: nowrap;
  }

  .skipbtn svg {
    width: 17px;
    height: 17px;
    opacity: 0.75;
  }

  .skipbtn:hover svg {
    opacity: 1;
  }

  .skiprow.mini {
    right: max(12px, var(--bar-inset-x, 0px));
    /* 13px over the shortened bar, which is 75px tall: 6px of padding, a
       34px play row with its 4px margin, and a seek row of a 14px timecode
       line above a ~19px track. At 72 from the window's edge the pill sat on
       the timecodes. */
    bottom: calc(var(--bar-reach, 75px) + 13px);
    gap: 6px;
  }

  .mini .skipbtn,
  .mini .skipwatch {
    gap: 8px;
    padding: 9px 16px;
    font-size: 13px;
  }

  .mini .skipbtn svg {
    width: 15px;
    height: 15px;
  }
  @keyframes skip-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
