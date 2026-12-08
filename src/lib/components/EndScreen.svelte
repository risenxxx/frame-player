<script lang="ts">
  /// Previous / replay / next, with a cancelable countdown on next.
  ///
  /// `keep-open=always` parks mpv on the last frame of *every* entry rather than
  /// only the last one, so this is the end of an episode as much as the end of a
  /// film — advancing is the player's job, not mpv's. Clicking the backdrop
  /// cancels the countdown: it is the largest possible target for "wait".
  import type { Snippet } from 'svelte';
  import { t } from '$lib/i18n.svelte';
  import { clickEndsDrag } from '$lib/input.svelte';
  import { keyLabel } from '$lib/keys.svelte';
  import { isNetworkSource } from '$lib/player.svelte';
  import { openEntry } from '$lib/playback.svelte';
  import { ADVANCE_MS, playlist, type PlaylistEntry } from '$lib/playlist.svelte';

  interface Props {
    prev: PlaylistEntry | null;
    next: PlaylistEntry | null;
    /// The countdown to the next entry is running.
    counting: boolean;
    /// Bumped each time a countdown starts. It keys the progress sweep so a
    /// fresh countdown replays the animation instead of inheriting a finished
    /// one.
    seq: number;
    oncancel: () => void;
    onreplay: () => void;
    /// Put the screen away to look at the last frame.
    onhide: () => void;
  }

  let { prev, next, counting, seq, oncancel, onreplay, onhide }: Props = $props();
  // Escape is reserved rather than bindable, so the key is spelled out here
  // instead of coming from `hint()`.
  const hideTip = $derived(t('osc.with_key', { label: t('end.hide_tip'), key: keyLabel('Escape') }));
</script>

<!-- keep-open=always parks mpv on the last frame of EVERY entry, not only
     the last one, so this is the end of an episode as much as the end of a
     film: previous / replay / next, with the countdown on next. Clicking
     the backdrop cancels the countdown — it is the largest possible target
     for "wait". -->
<div
  class="overlay clickthrough-bg endscreen afloat"
  role="presentation"
  data-drag-surface
  onclick={() => {
    // The backdrop moves the window as the picture under it would, and the
    // click a drag ends with is not a "wait".
    if (!clickEndsDrag()) oncancel();
  }}
>
  <div class="endrow" data-drag-surface>
    {#if prev}
      {@render endCard(prev, 'prev')}
    {/if}
    <button class="replay" onclick={onreplay} aria-label={t('osc.replay')}>
      <svg viewBox="0 0 24 24" width="48" height="48"><path fill="currentColor" d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>
    </button>
    {#if next}
      {@render endCard(next, 'next')}
    {/if}
  </div>
  <!-- Hiding is always on offer, not only while counting: the last frame is
       worth seeing whether or not anything is about to replace it. Beside the
       cancel rather than in a corner, where the window's own buttons are. -->
  <div class="endactions">
    {#if counting}
      <button class="endpill" onclick={oncancel}>{t('end.cancel')}</button>
    {/if}
    <button
      class="endpill"
      data-tip={hideTip}
      aria-label={hideTip}
      onclick={(e) => {
        e.stopPropagation();
        onhide();
      }}>{t('end.hide')}</button
    >
  </div>
</div>

  {#snippet endCard(entry: PlaylistEntry, side: 'prev' | 'next')}
<button
  class="endcard"
  class:prev={side === 'prev'}
  onclick={(e) => {
    e.stopPropagation();
    oncancel();
    // Through the verb, not straight to the queue: a room or a television
    // decides what opening another entry means, as it does for every other
    // way in.
    openEntry(entry);
  }}
>
  <span class="card-poster" class:empty={!playlist.posters[entry.path]}>
    {#if playlist.posters[entry.path]}
      <img src={playlist.posters[entry.path]} alt="" />
    {:else if isNetworkSource(entry.path)}
      <!-- No frame is coming: a poster is decoded from the file, and this
           entry is a URL. An empty outlined rectangle reads as a preview
           that failed, so the card says what it is instead. -->
      <span class="card-link">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M10 13.5a4.6 4.6 0 0 0 6.9.5l2.7-2.7a4.6 4.6 0 0 0-6.5-6.5L11.5 6.4"/>
            <path d="M14 10.5a4.6 4.6 0 0 0-6.9-.5l-2.7 2.7a4.6 4.6 0 0 0 6.5 6.5l1.6-1.6"/>
          </g>
        </svg>
      </span>
    {/if}
    <!-- The countdown, keyed so a restarted one gets a fresh element and
         therefore replays its animation instead of inheriting a finished
         one. Indigo like .card-progress, and for the same reason: it lies
         over an arbitrary video frame, where white disappears. -->
    {#if side === 'next' && counting}
      {#key seq}
        <span class="endprogress" style="--advance: {ADVANCE_MS}ms"></span>
      {/key}
    {/if}
  </span>
  <span class="card-left">{t(side === 'next' ? 'end.next' : 'end.prev')}</span>
  <span class="card-name">{entry.title}</span>
</button>
  {/snippet}

<style>
  .clickthrough-bg {
    background: rgba(0, 0, 0, 0.35);
  }

  button.replay {
    background: rgba(20, 20, 28, 0.75);
    border: none;
    border-radius: 50%;
    width: 96px;
    height: 96px;
    display: grid;
    place-items: center;
    color: #e8e8ec;
    cursor: pointer;
  }

  button.replay:hover {
    background: rgba(40, 40, 54, 0.85);
  }

  /* The start screen's half of this pair lives in start/RecentRail.svelte
     with its markup, and the reasons are written there: no ring, the frame
     comes closer inside its own box, `isolation` for WebKit's rounded
     corners. These cards carry no progress, so that half stays there. */
  .endcard .card-poster {
    isolation: isolate;
  }

  /* Never quite at scale 1, for the one-pixel jump at the end of the zoom
     back — see the same rule in RecentRail.svelte. */
  .endcard .card-poster img {
    transform: scale(1.001);
    transition: transform 280ms cubic-bezier(0.2, 0.7, 0.3, 1);
    will-change: transform;
  }

  .endcard:hover .card-poster img,
  .endcard:focus-visible .card-poster img {
    transform: scale(1.06);
  }

  @media (prefers-reduced-motion: reduce) {
    .endcard .card-poster img {
      transition: none;
    }
  }

  /* These lie over an arbitrary final frame, and that frame is as often black
     as anything — where the start screen's 0.07 hairline and a recess darker
     than its surroundings vanish together, and a poster that is itself a dark
     frame has no edge at all. So the end screen's cards always carry a frame
     that reads on both extremes: a light hairline drawn *over* the picture
     (on `::after`, since an inset shadow on the box itself is painted under
     the <img>), and a dark ring plus a soft shadow outside it for a bright
     frame. The empty state takes the replay button's surface instead of the
     recess, so the three read as one set either side of the middle. */
  .endcard .card-poster {
    box-shadow:
      0 0 0 1px rgba(0, 0, 0, 0.4),
      0 6px 24px rgba(0, 0, 0, 0.45);
  }

  .endcard .card-poster::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.16);
    pointer-events: none;
  }

  .endcard .card-poster.empty {
    background: rgba(20, 20, 28, 0.75);
  }

  /* End of an entry: previous / replay / next. Three columns of fixed width,
     each child pinned to its own, so the replay button stays in the middle
     whichever card is missing — a queue has a first and a last entry, and the
     middle control jumping sideways between episodes would be the most visible
     thing on the screen. A flex row with fixed-width cards promised the same
     and did not keep it: a card that is not rendered takes no room, and the
     button and the one card left were centred as a pair. */
  .endscreen {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 20px;
  }

  .endrow {
    display: grid;
    /* `minmax(0, …)` so a narrow window shrinks the two card columns alike,
       as the flex row's shrinking cards did, and the middle stays the middle. */
    grid-template-columns: minmax(0, 220px) auto minmax(0, 220px);
    /* The full set's width, or the window's when that is less: sized from its
       content, a short title and a poster still loading would leave the card
       columns nothing to grow into. Two cards, the button, two gaps. */
    width: min(100%, calc(2 * 220px + 96px + 2 * 32px));
    align-items: center;
    gap: 32px;
  }

  .endrow > .endcard.prev {
    grid-column: 1;
  }

  .endrow > .replay {
    grid-column: 2;
  }

  .endrow > .endcard:not(.prev) {
    grid-column: 3;
  }

  .endcard {
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: 0;
    background: none;
    border: none;
    text-align: left;
    color: inherit;
    cursor: pointer;
  }

  /* The pair reads outwards from the replay button: "next" under the card on
     the left, "previous" under the card on the right, each aligned to the edge
     it sits against. Both labels were left-aligned before, which put them at
     the same side of the screen and made the row look like one thing pushed
     off-center rather than two choices either side of a middle. */
  .endcard.prev {
    text-align: right;
  }

  /* These sit directly on the final frame of the film — a 0.35 scrim is not a
     background — so both lines carry the shadow every other caption over the
     video does. And the label is the start screen's gray lifted to something
     that survives a bright frame: at #8f8f9c on a snow scene it was invisible,
     which is exactly where the viewer is looking for "what is next". A rule
     that has to beat `.card-name`/`.card-left` is written to win rather than
     left to source order (see the queue rows and the torrent list). */
  .endcard .card-name {
    margin-top: 2px;
    color: #f2f2f6;
    text-shadow: var(--ui-shadow);
  }

  /* The label is the first line under the poster here, where on the start
     screen that is `.card-name` — which carries the 6px for it. `.card-left`
     has none of its own, because there it follows the name rather than the
     picture, so without this the caption sat flush against the frame. Same 6px
     as the start card, so the two read as one object seen twice. */
  .endcard .card-left {
    margin-top: 6px;
    color: #d2d2dc;
    text-shadow: var(--ui-shadow);
  }

  /* The countdown drains rather than fills: what it reports is the time left,
     and it lies over an arbitrary video frame, which is why it is indigo like
     .card-progress and not white like every other readout. */
  .endprogress {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 3px;
    background: #6366f1;
    animation: end-advance var(--advance) linear forwards;
  }

  .endactions {
    display: flex;
    gap: 10px;
  }

  .endpill {
    padding: 8px 18px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 999px;
    background: rgba(16, 16, 22, 0.92);
    color: #e8e8ec;
    font-size: 13px;
    cursor: pointer;
  }

  .endpill:hover {
    background: rgba(32, 32, 42, 0.94);
    border-color: rgba(255, 255, 255, 0.24);
  }
  @keyframes end-advance {
    from {
      width: 100%;
    }
    to {
      width: 0;
    }
  }
</style>
