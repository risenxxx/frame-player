<script lang="ts">
  /// Previous / replay / next over the dimmed last frame, with a cancelable
  /// countdown on next.
  ///
  /// `keep-open=always` parks mpv on the last frame of *every* entry rather than
  /// only the last one, so this is the end of an episode as much as the end of a
  /// film — advancing is the player's job, not mpv's. Clicking the backdrop
  /// cancels the countdown: it is the largest possible target for "wait".
  ///
  /// The row is centred between the title bar and the control bar, as they are
  /// laid out: it keeps its place while they are away. How large it is comes
  /// from the room there (`endSize`), so a low window, the mini player among
  /// them, gets smaller frames, then no names, then glyphs, and never a button
  /// under the bar. No grid and no px track: KNOWN-ISSUES 54.
  import { bars } from '$lib/bars.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { END_MARGIN_X, endSize, entryName } from '$lib/end-layout';
  import { t } from '$lib/i18n.svelte';
  import { clickEndsDrag } from '$lib/input.svelte';
  import { keyLabel } from '$lib/keys.svelte';
  import { isNetworkSource } from '$lib/player.svelte';
  import { ADVANCE_MS, playlist, type PlaylistEntry } from '$lib/playlist.svelte';

  interface Props {
    prev: PlaylistEntry | null;
    next: PlaylistEntry | null;
    /// The countdown to the next entry is running, with this many whole seconds
    /// left.
    counting: boolean;
    left: number;
    /// Bumped each time a countdown starts. It keys the progress line so a fresh
    /// countdown replays the animation instead of inheriting a finished one.
    seq: number;
    /// The seekbar's preview is up, and stands where the row may be.
    away: boolean;
    oncancel: () => void;
    onopen: (entry: PlaylistEntry) => void;
    onreplay: () => void;
    /// Put the screen away to look at the last frame.
    onhide: () => void;
  }

  let { prev, next, counting, left, seq, away, oncancel, onopen, onreplay, onhide }: Props = $props();

  const size = $derived(endSize(bars.windowW - Math.max(0, bars.side - END_MARGIN_X), bars.windowPx, chrome.topBarPx, bars.reach));
  // Escape is reserved rather than bindable, so the key is spelled out here
  // instead of coming from `hint()`.
  const hideTip = $derived(t('osc.with_key', { label: t('end.hide_tip'), key: keyLabel('Escape') }));
  // The small card is narrower than the sentence, and what would be cut is the
  // number.
  const nextLabel = $derived(
    counting
      ? t(size.nameLines ? 'end.next_in' : 'end.next_in_short', { seconds: left })
      : t('end.next'),
  );
</script>

<div
  class="overlay endscreen afloat"
  style="--top: {chrome.topBarPx}px; --bottom: {bars.reach}px; --card: {size.card}px; --replay: {size.replay}px; --row-gap: {size.gap}px; --below: {size.below}px"
  role="presentation"
  data-drag-surface
  onclick={() => {
    // The backdrop moves the window as the picture under it would, and the
    // click a drag ends with is not a "wait".
    if (!clickEndsDrag()) oncancel();
  }}
>
  <div class="endbody" class:away data-drag-surface>
    <!-- The two sides are equal whatever is in them, so the replay button is in
         the middle with two cards, with one and with none: a queue has a first
         and a last entry, and the middle control must not jump between them. -->
    <div class="endrow" data-drag-surface>
      <div class="endside prev" data-drag-surface>
        {#if prev}{@render card(prev, 'prev')}{/if}
      </div>
      <!-- As tall as the frames, so that the button is level with them rather
           than with the frame and its caption. -->
      <div class="endmid" class:cards={size.card > 0} data-drag-surface>
        <button
          class="replay"
          data-tip={size.card ? undefined : t('osc.replay')}
          aria-label={t('osc.replay')}
          onclick={onreplay}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>
        </button>
      </div>
      <div class="endside" data-drag-surface>
        {#if next}{@render card(next, 'next')}{/if}
      </div>
    </div>
    {#if size.actions}
      <!-- Hiding is always on offer, not only while counting: the last frame is
           worth seeing whether or not anything is about to replace it. -->
      <div class="endactions" data-drag-surface>
        {#if counting}
          <!-- Without a card there is nowhere else for the seconds. -->
          {#if !size.card}<span class="endlabel">{nextLabel}</span>{/if}
          <button class="endpill" onclick={oncancel}>{t('end.cancel')}</button>
        {/if}
        <button
          class="endpill quiet"
          data-tip={hideTip}
          aria-label={hideTip}
          onclick={(e) => {
            e.stopPropagation();
            onhide();
          }}
        >
          <span>{t('end.hide')}</span>
          {#if size.nameLines}<kbd class="endkey">{keyLabel('Escape')}</kbd>{/if}
        </button>
      </div>
    {/if}
  </div>
</div>

{#snippet card(entry: PlaylistEntry, side: 'prev' | 'next')}
  {@const label = side === 'next' ? nextLabel : t('end.prev')}
  <button
    class={size.card ? 'endcard' : 'endglyph'}
    class:counting={side === 'next' && counting}
    data-tip={size.card && size.nameLines ? undefined : entry.title}
    aria-label={t(side === 'next' ? 'end.next_name' : 'end.prev_name', { title: entry.title })}
    onclick={(e) => {
      e.stopPropagation();
      onopen(entry);
    }}
    ondblclick={(e) => e.stopPropagation()}
  >
    {#if size.card}
      <span class="endstill" class:empty={!playlist.posters[entry.path]}>
        {#if playlist.posters[entry.path]}
          <img src={playlist.posters[entry.path]} alt="" />
        {:else if isNetworkSource(entry.path)}
          <!-- No frame is coming: a poster is decoded from the file, and this
               entry is a URL. An empty box reads as a preview that failed, so
               the card says what it is instead. -->
          <Glyph name="link" size={28} />
        {/if}
        <!-- The countdown, keyed so that a restarted one replays its animation.
             The accent, because it lies over an arbitrary frame. -->
        {#if side === 'next' && counting}
          {#key seq}
            <span class="endline"><i style="animation-duration: {ADVANCE_MS}ms"></i></span>
          {/key}
        {/if}
      </span>
      <span class="endlabel">{label}</span>
      {#if size.nameLines}
        <span class="endname" class:two={size.nameLines === 2}>
          {entryName(entry, isNetworkSource(entry.path))}
        </span>
      {/if}
    {:else}
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {#if side === 'prev'}
          <path fill="currentColor" d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
        {:else}
          <path fill="currentColor" d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
        {/if}
      </svg>
    {/if}
  </button>
{/snippet}

<style>
  /* The dim is what the text stands on: over a white frame the quieter level
     (--fg2 here) keeps 4.5:1 only from 0.72 up. */
  .endscreen {
    --fg2: #c6c6d0;
    display: block;
    background: rgba(6, 6, 9, 0.74);
    animation: end-in 0.2s ease;
  }

  .endbody {
    position: absolute;
    left: 16px;
    /* Beside the room's panel rather than under it. */
    right: max(16px, var(--side-reach, 0px));
    top: var(--top);
    bottom: var(--bottom);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--below);
    transition: opacity 0.15s ease;
  }

  /* The seekbar's preview is drawn over the lower half of this. A moment late:
     the pointer on its way to the bar's buttons crosses the seekbar and is not
     asking for a frame. */
  .endbody.away {
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease 0.15s;
  }

  .endrow {
    width: 100%;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    gap: var(--row-gap);
  }

  .endside {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
  }

  .endside.prev {
    justify-content: flex-end;
  }

  .endmid {
    flex: none;
    display: flex;
    align-items: center;
  }

  .endmid.cards {
    height: calc(var(--card) * 9 / 16);
  }

  .replay,
  .endglyph {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--replay);
    height: var(--replay);
    border: 1px solid var(--plate-line);
    border-radius: 50%;
    background: var(--plate);
    color: var(--fg);
    cursor: pointer;
  }

  .replay svg {
    width: calc(var(--replay) * 0.46);
    height: calc(var(--replay) * 0.46);
  }

  .endglyph svg {
    width: calc(var(--replay) * 0.5);
    height: calc(var(--replay) * 0.5);
  }

  .replay:hover,
  .endglyph:hover {
    background: rgba(40, 40, 50, 0.96);
  }

  /* The countdown where there is no card to draw its line on. */
  .endglyph.counting {
    border-color: var(--accent-hi);
    color: var(--accent-hi);
  }

  .endcard {
    flex: none;
    width: var(--card);
    display: flex;
    flex-direction: column;
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }

  /* The pair reads outwards from the replay button. */
  .endside.prev .endcard {
    text-align: right;
  }

  .endstill {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--card);
    height: calc(var(--card) * 9 / 16);
    border-radius: var(--r2);
    overflow: hidden;
    isolation: isolate;
    color: var(--fg2);
  }

  .endstill.empty {
    background: var(--plate);
  }

  .endstill img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    /* Never quite at scale 1, for the one-pixel jump at the end of the zoom
       back. */
    transform: scale(1.001);
    transition: transform 280ms cubic-bezier(0.2, 0.7, 0.3, 1);
  }

  .endcard:hover .endstill img,
  .endcard:focus-visible .endstill img {
    transform: scale(1.06);
  }

  /* The frame's own edge, drawn over the picture: a dark frame has none on the
     dimmed one behind it. */
  .endstill::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.16);
    pointer-events: none;
  }

  /* Label and name: LABEL_H and NAME_LINE_H in end-layout.ts are these. */
  .endlabel {
    display: block;
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .endcard .endlabel {
    margin-top: 8px;
  }

  .endname {
    display: block;
    font-size: 15px;
    line-height: 20px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .endname.two {
    /* One text and no span in it: an inline element is a box of its own to
       Skathi, the text after it starts a new line, and the clamp counts only
       that text. */
    white-space: normal;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }

  .endactions {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }

  .endpill {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 30px;
    padding: 0 12px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .endpill.quiet {
    background: transparent;
  }

  .endpill:hover {
    background: var(--fill-hover);
  }

  .endkey {
    padding: 0 6px;
    border: 1px solid var(--line-hi);
    border-radius: 5px;
    color: var(--fg2);
    font-family: inherit;
    font-size: 12px;
    line-height: 18px;
  }

  /* Drained rather than filled: what it reports is the time left. A transform,
     because a percentage width is not animated (KNOWN-ISSUES 54). */
  .endline {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 4px;
    background: rgba(0, 0, 0, 0.8);
  }

  .endline i {
    display: block;
    width: 100%;
    height: 100%;
    background: var(--accent-hi);
    transform-origin: left center;
    animation: end-drain 5000ms linear forwards;
  }

  @keyframes end-drain {
    from {
      transform: scaleX(1);
    }
    to {
      transform: scaleX(0);
    }
  }

  @keyframes end-in {
    from {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .endscreen {
      animation: none;
    }

    .endstill img {
      transition: none;
    }
  }
</style>
