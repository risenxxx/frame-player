<script lang="ts">
  /// While the TV plays, this window is a remote — the picture is over there,
  /// so the video area becomes a status card: the owner's «Тихий центр» in the
  /// window and «Строка» in the mini player, on the accent's glow (2026-12-08).
  ///
  /// Opaque: mpv sits paused behind on the frame the cast started from, which
  /// the television has long moved past, so no part of it shows — not through
  /// the card, and not while the card is away for a fullscreen change (its
  /// ground is drawn once more under the whole interface, `sk-cast-ground` in
  /// shell/Root.svelte). It carries its own click handler because otherwise the
  /// gesture the player is built around — click to pause — simply stops
  /// existing the moment a cast starts.
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { cast, disconnectCast, castStateLabel } from '$lib/cast.svelte';
  import { seek } from '$lib/seek.svelte';
  import { mini } from '$lib/window-prefs.svelte';
  import CastIcon from './CastIcon.svelte';
  import Parts from './Parts.svelte';

  interface Props {
    /// What is playing, by the same name the title bar shows. One line: nothing
    /// in the page splits a name into a show and an episode, so the mock-up's
    /// second line (the episode) is not drawn.
    title: string;
    onclick: (e: MouseEvent) => void;
  }

  /// A double click is the picture's (`onVideoDblClick` on the page's root, where it bubbles): fullscreen,
  /// with the single click's pause still waiting cancelled before it reaches the television. The card had
  /// a handler of its own as well, and the two asked for fullscreen twice: in and straight back out.
  let { title, onclick }: Props = $props();
  const stateLine = $derived([
    cast.duration > 0 ? t('cast.position', { time: formatTime(cast.time), total: formatTime(cast.duration) }) : null,
    castStateLabel(),
  ]);
  /// The dot before the state: steady while it plays, dim while paused, the accent and pulsing while
  /// the television is not yet playing (connecting, preparing, converting, buffering).
  const dot = $derived(cast.state === 'playing' ? 'play' : cast.state === 'paused' ? 'hold' : 'wait');

  function endCast(e: MouseEvent) {
    e.stopPropagation();
    void disconnectCast();
  }
  const stop = (e: Event) => e.stopPropagation();
</script>

{#snippet hereIcon()}
  <!-- A screen with an arrow coming down into it: the picture comes back here. -->
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3" y="5" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" />
    <path d="M9 21h6M12 8.5v5.5m0 0-2.2-2.2M12 14l2.2-2.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
{/snippet}

<!-- The status card covers the video area, so without a handler of its own
     the gesture the player is built around — click to pause — simply stops
     existing the moment a cast starts. It routes to the same deferred path
     as the video underneath. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- It stands for the picture in the drag too (`data-drag-surface`, read by
     `onVideoPointerDown`): a press on the card's ground or its words moves the
     window as a press on the picture does, the button keeps its own press.
     The words take no pointer (below), so a press on them is the box's. -->
<div
  class="overlay castscreen"
  data-drag-surface
  onclick={(e) => {
    if ((e.target as HTMLElement).dataset.dragSurface === undefined) return;
    onclick(e);
  }}
>
  {#if mini.on}
    <!-- The mini player (M1, «Строка»). Its own controls stay its own (MiniButton.svelte): the way back
         in the top left corner, play and pause in the middle, the seekbar with its two times along the
         bottom, all shown under the pointer. At rest: the television in a chip top left, the title and
         the state bottom left. Under the pointer the chip steps right of the way back, and ending the
         cast takes the free top right corner; the title gives way to the seekbar. -->
    <!-- Away while the seekbar is held: the finer drag's hint (PreciseHint.svelte) stands in the same place. -->
    {#if !seek.dragging}
      <span class="cs-mini-chip">
        <CastIcon kind={cast.kind ?? 'tv'} size={14} />
        <span class="cs-mini-name">{cast.deviceName ?? ''}</span>
      </span>
    {/if}
    <span class="cs-mini-line">
      <span class="cs-mini-title">{title}</span>
      <span class="cs-mini-state">{castStateLabel()}</span>
    </span>
    <button
      class="cs-mini-end"
      data-tip={t('cast.disconnect')}
      aria-label={t('cast.disconnect')}
      onclick={endCast}
      ondblclick={stop}
    >
      {@render hereIcon()}
    </button>
  {:else}
    <!-- The window (F1, «Тихий центр»): one centred column between the bars. -->
    <div class="castscreen-box" data-drag-surface>
      <span class="castscreen-on">
        <CastIcon kind={cast.kind ?? 'tv'} size={19} />
        <span class="castscreen-name">{cast.deviceName ?? ''}</span>
      </span>
      <span class="castscreen-title">{title}</span>
      <span class="castscreen-state">
        <i class="castscreen-dot {dot}"></i>
        <Parts line={stateLine} wrap center />
      </span>
      <button
        class="btn-outline castscreen-off"
        data-tip={t('cast.disconnect')}
        aria-label={t('cast.disconnect')}
        onclick={endCast}
        ondblclick={stop}
      >
        {@render hereIcon()}
        {t('cast.continue_here')}
      </button>
      {#if cast.volumeFixed}<span class="castscreen-note">{t('cast.volume_fixed')}</span>{/if}
      {#if cast.notice}<span class="castscreen-note">{cast.notice}</span>{/if}
    </div>
  {/if}
</div>

<style>
  /* The accent's glow (the owner's «Свечение акцента»): a near-black radial ground, and over it the
     accent at about a quarter, fading to nothing about the middle. Still: nothing here moves. Opaque
     everywhere, the near-black being the last layer and the colour under both: the window is
     transparent, and the paused frame is behind. While the card is away for a fullscreen change the
     plain ground under the interface (`sk-cast-ground`, shell/Root.svelte) and on macOS the video
     layer's cover stand in, #08080c both. Until beta.86 the card was 84 % with a blur, letting the
     paused frame ghost through as "what is on the TV"; it read as a stale picture. */
  .overlay.castscreen {
    background-color: #08080c;
    background-image:
      radial-gradient(60% 55% at 50% 46%, rgba(var(--accent-rgb), 0.26) 0%, rgba(var(--accent-rgb), 0) 70%),
      radial-gradient(120% 90% at 50% 40%, #15151c 0%, #0a0a0e 72%);
  }

  /* White, the accent without a colour, is a grey fog at a quarter: a softer one. */
  :global(html[data-accent-white]) .overlay.castscreen {
    background-image:
      radial-gradient(60% 55% at 50% 46%, rgba(var(--accent-rgb), 0.12) 0%, rgba(var(--accent-rgb), 0) 70%),
      radial-gradient(120% 90% at 50% 40%, #15151c 0%, #0a0a0e 72%);
  }

  /* Between the two bars. */
  .castscreen-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 9px;
    max-width: 100%;
    padding: var(--top-reach, 48px) 40px var(--bar-reach, 98px);
    color: var(--fg);
    text-align: center;
  }

  /* The words are the card's ground for a press: a drag started on the title
     moves the window, and a click on it is the box's click. */
  .castscreen-on,
  .castscreen-title,
  .castscreen-state,
  .castscreen-note {
    pointer-events: none;
  }

  .castscreen-on {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    color: var(--fg2);
    font-size: 14px;
  }

  .castscreen-on :global(.cast-icon) {
    flex: none;
  }

  .castscreen-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  /* 34px at a 960px window. Balanced wrapping (`text-wrap: balance`) is not drawn by Skathi: the
     measure is held a little narrower instead, so a second line is not a single word. */
  .castscreen-title {
    max-width: min(680px, calc(var(--win-w) - 80px));
    font-size: 34px;
    line-height: 1.15;
    font-weight: 600;
    letter-spacing: var(--tight2);
    overflow-wrap: anywhere;
    /* Three lines at most, two in a low window: a longer name pushed the button under the control bar. */
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
  }

  .castscreen-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    max-width: 100%;
    color: var(--fg2);
    font-size: 14px;
  }

  .castscreen-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
  }

  .castscreen-dot.hold {
    background: var(--fg3);
  }

  .castscreen-dot.wait {
    background: var(--accent-hi);
    animation: castscreen-pulse 1.2s ease-in-out infinite alternate;
  }

  /* Its own keyframes: Svelte scopes them with the component's rules. */
  @keyframes castscreen-pulse {
    to {
      opacity: 0.25;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .castscreen-dot.wait {
      animation: none;
    }
  }

  /* A quiet outlined button (`.btn-outline`), the glyph before the words. */
  button.castscreen-off {
    margin-top: 12px;
    padding-left: 13px;
  }

  button.castscreen-off svg {
    flex: none;
    width: 18px;
    height: 18px;
  }

  .castscreen-note {
    max-width: min(440px, calc(var(--win-w) * 0.8));
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  @media (max-width: 639px) {
    .castscreen-title {
      font-size: 26px;
    }
  }

  @media (max-height: 420px) {
    .castscreen-box {
      gap: 4px;
    }

    .castscreen-title {
      font-size: 22px;
      -webkit-line-clamp: 2;
      line-clamp: 2;
    }

    button.castscreen-off {
      margin-top: 4px;
      min-height: 30px;
      padding: 4px 12px 4px 10px;
      font-size: 13px;
    }

    button.castscreen-off svg {
      width: 16px;
      height: 16px;
    }
  }

  /* The mini player (the block above). Its corners are 30px squares 10px in (MiniButton.svelte), play a
     64px circle in the middle, the seekbar with its times the bottom 46px or so (`.osc.pip` in
     Overrides.svelte), all of them there only under the pointer (`.idle-ui` away). */
  .cs-mini-chip {
    position: absolute;
    top: 13px;
    left: 10px;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    /* Room for both corners, so only the chip's place changes under the pointer, never its width. */
    max-width: calc(100% - 96px);
    height: 24px;
    padding: 0 9px 0 7px;
    border-radius: 999px;
    background: var(--fill);
    color: var(--fg2);
    font-size: 12px;
    pointer-events: none;
    /* Right of the way back while the corners are shown. */
    transform: translateX(38px);
    transition: transform var(--chrome-fade, 0.25s) ease;
  }

  :global(.player.mini.idle-ui) .cs-mini-chip {
    transform: none;
  }

  /* Under 150px of height the chip's line meets play's circle (its top is half the height less 32px):
     under the pointer the chip goes, and comes back at rest. */
  @media (max-height: 149px) {
    .cs-mini-chip {
      opacity: 0;
      transition:
        transform var(--chrome-fade, 0.25s) ease,
        opacity var(--chrome-fade, 0.25s) ease;
    }

    :global(.player.mini.idle-ui) .cs-mini-chip {
      opacity: 1;
    }
  }

  .cs-mini-chip :global(.cast-icon) {
    flex: none;
    color: var(--accent-hi);
  }

  .cs-mini-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  .cs-mini-line {
    position: absolute;
    left: 11px;
    right: 11px;
    bottom: 11px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    color: var(--fg);
    pointer-events: none;
    /* Under the pointer the seekbar and its times are where the line is: it goes. */
    opacity: 0;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  :global(.player.mini.idle-ui) .cs-mini-line {
    opacity: 1;
  }

  .cs-mini-title,
  .cs-mini-state {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cs-mini-title {
    font-size: 12.5px;
    line-height: 16px;
    font-weight: 600;
  }

  .cs-mini-state {
    color: var(--fg2);
    font-size: 11.5px;
    line-height: 15px;
  }

  /* The smallest sizes: the title alone. */
  @media (max-height: 159px) {
    .cs-mini-state {
      display: none;
    }
  }

  /* Tall enough that the two lines stand clear of the times under them and of play over them (its
     lower edge is half the height less 32px over the bottom): the line stays, lifted over the times. */
  @media (min-height: 250px) {
    .cs-mini-line {
      opacity: 1;
      transform: translateY(-40px);
      transition: transform var(--chrome-fade, 0.25s) ease;
    }

    :global(.player.mini.idle-ui) .cs-mini-line {
      transform: none;
    }
  }

  button.cs-mini-end {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 20;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: rgba(28, 28, 34, 0.62);
    color: #f2f2f6;
    cursor: pointer;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  button.cs-mini-end:hover {
    background: rgba(48, 48, 58, 0.8);
    color: #fff;
  }

  button.cs-mini-end svg {
    width: 16px;
    height: 16px;
  }

  :global(.player.mini.idle-ui) button.cs-mini-end {
    opacity: 0;
    pointer-events: none;
  }
</style>
