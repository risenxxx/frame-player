<script lang="ts">
  /// The seekbar: the track, the chapter boundaries (notches on the classic
  /// bar, gaps on a panel), the A–B band, the buffered map for a torrent, and
  /// the hover preview.
  ///
  /// The gestures themselves are in `$lib/seek.svelte.ts` — this draws what they
  /// report and hands them the pointer events. The invariant that matters here
  /// is that the knob reads `seek.value`, never `player.timePos`: while a
  /// gesture owns the position those two disagree on purpose.
  import { formatTime, timeEm } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { playback } from '$lib/playback.svelte';
  import { THICKNESS_PX, barIsPanel, remainingSeconds, seekbarLook, timeReadout, toggleRemaining } from '$lib/seekbar.svelte';
  import { chapterTitle, player, type Chapter } from '$lib/player.svelte';
  import { onSeekCancel, onSeekDown, onSeekMove, onSeekUp, seek } from '$lib/seek.svelte';
  import { thumbLoaded, thumbs, thumbsClosed } from '$lib/thumbs.svelte';
  import { crop } from '$lib/crop.svelte';
  import { positionBuffered, torrent } from '$lib/torrent.svelte';
  import { cutSpan, pieceAt, pieceEdges, type Cut } from '$lib/seek-segments';

  interface Props {
    /// What the bar measures against — mpv's duration once it has one, and the
    /// remembered duration from the history while the file is still opening.
    barDuration: number;
    /// Chapter boundaries as percentages of the bar.
    chapterMarks: number[];
    abRegion: { left: number; width: number; armed: boolean } | null;
    hoverChapter: Chapter | null;
    hasThumbs: boolean;
    thumbAspect: string;
    mini: boolean;
  }

  let {
    barDuration,
    chapterMarks,
    abRegion,
    hoverChapter,
    hasThumbs,
    thumbAspect,
    mini,
  }: Props = $props();

  const hasFile = $derived(player.hasFile);
  /// Speed is 1× on a television, which plays at its own pace.
  const speed = $derived(playback.remote ? 1 : player.speed || 1);
  /// The mini player keeps the thin bar: in a 420px window a thick one is a
  /// stripe across the picture.
  const size = $derived(THICKNESS_PX[mini ? 'normal' : seekbarLook.thickness]);
  /// The preview stays in the document while it is closed, undisplayed: its
  /// frames are elements that have their pictures, and a popup made anew
  /// opened with an empty outlined frame until the first one decoded.
  const previewOpen = $derived(seek.hoverTime !== null && hasFile && player.duration > 0);
  $effect(() => {
    if (!previewOpen) thumbsClosed();
  });

  /// Where the preview sits against a bar that is a panel (`PREVIEW_PLACES`).
  /// The mini player has one place: its bar has no room for a line of text and
  /// a plate over it would cover most of a 237px window's picture.
  const place = $derived(barIsPanel() ? (mini ? 'above' : seekbarLook.previewPlace) : null);

  /// On a panel the chapter boundaries are gaps: the track is drawn as pieces
  /// with nothing between them, so the panel shows through whichever tone the
  /// bar has there. Each layer stops at a gap (the track, what a torrent has,
  /// the played part, the A–B band); the knob alone passes over one.
  ///
  /// A gap is a width in pixels (`--seek-gap`, the stylesheet's) at a position
  /// that is a share of the track, and a piece too short to draw gets no gap
  /// (`MIN_PIECE_PX`), so the track's width is measured. Until it has been,
  /// the track is one piece.
  const pieced = $derived(barIsPanel());
  let trackEl = $state<HTMLElement | null>(null);
  let trackW = $state(0);
  $effect(() => {
    const el = trackEl;
    if (!el || !pieced) return;
    const measure = () => {
      trackW = el.getBoundingClientRect().width;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });
  const edges = $derived(pieced ? pieceEdges(chapterMarks, trackW) : [0, 1]);
  /// Where each piece is. Its two edges are the boundaries themselves, and
  /// half a gap comes off each side that has a neighbour.
  const pieces = $derived(
    edges.slice(0, -1).map((from, i) => {
      const first = i === 0;
      const last = i === edges.length - 2;
      const a = Math.round(from * trackW);
      const w = Math.round(edges[i + 1] * trackW) - a;
      const left = first ? '0' : `calc(${a}px + var(--seek-gap, 2px) / 2)`;
      // The last piece ends where the track does, whatever its width is by now.
      const size = last ? 'right: 0' : `width: calc(${w}px - var(--seek-gap, 2px)${first ? ' / 2' : ''})`;
      return { first, last, style: `left: ${left}; ${size}` };
    }),
  );
  const played = $derived(barDuration > 0 ? Math.min(1, Math.max(0, seek.value / barDuration)) : 0);
  /// The piece the playhead is in: the ones before it are played whole, and it
  /// alone has a played part of its own. A number that changes at a boundary,
  /// so a tick of playback restyles one element, not one per chapter.
  const current = $derived(pieceAt(edges, played));
  const playedInPiece = $derived(
    current < pieces.length ? ((played - edges[current]) / (edges[current + 1] - edges[current])) * 100 : 0,
  );
  function byPiece(cuts: Cut[]): Cut[][] {
    const out: Cut[][] = pieces.map(() => []);
    for (const cut of cuts) out[cut.piece].push(cut);
    return out;
  }
  const bufferedCuts = $derived(
    byPiece(pieced ? torrent.buffered.flatMap(([from, to]) => cutSpan(edges, from, to)) : []),
  );
  const abCuts = $derived(
    byPiece(pieced && abRegion ? cutSpan(edges, abRegion.left / 100, (abRegion.left + abRegion.width) / 100) : []),
  );

  let tipEl = $state<HTMLElement | null>(null);
  let textEl = $state<HTMLElement | null>(null);
  let timeEl = $state<HTMLElement | null>(null);
  let totalEl = $state<HTMLElement | null>(null);
  /// The bar's own readouts step aside for a preview that comes down to their
  /// row: half a readout under a plate, or two times one over the other, is
  /// worse than the one the pointer is asking about.
  let hideTime = $state(false);
  let hideTotal = $state(false);
  $effect(() => {
    // Whatever moves or resizes the preview.
    void [seek.hoverX, seek.thumbW, seek.hoverTime, hoverChapter];
    if (!previewOpen || !tipEl || !textEl || place === null || place === 'above') {
      hideTime = hideTotal = false;
      return;
    }
    // `near` covers the bar with its whole plate, `overlap` with its text only.
    const box = (place === 'near' ? tipEl : textEl).getBoundingClientRect();
    const under = (el: HTMLElement | null) => {
      const r = el?.getBoundingClientRect();
      return !!r && box.left < r.right + 8 && box.right > r.left - 8 && box.top < r.bottom && box.bottom > r.top;
    };
    hideTime = under(timeEl);
    hideTotal = under(totalEl);
  });

  /// The readouts' width is the length's own, so that on the compact bar, where they stand beside the
  /// track, it does not move as the digits change. 44px at least, as before.
  const timeWidth = $derived(Math.max(44 / 14, timeEm(formatTime(barDuration))));
</script>

<div class="seekrow" class:mini style="--track-h: {size.track}px; --knob: {size.knob}px; --hit-pad: {size.pad}px">
  <span class="time" class:aside={hideTime} style:min-width="{timeWidth}em" bind:this={timeEl}>{formatTime(seek.value)}</span>
  <div
    class="seekwrap"
    class:held={seek.dragging}
    role="presentation"
    bind:this={seek.wrapEl}
    onpointerdown={onSeekDown}
    onpointermove={onSeekMove}
    onpointerup={onSeekUp}
    onpointercancel={onSeekCancel}
    onmouseleave={() => {
      if (!seek.dragging) seek.hoverTime = null;
    }}
  >
    {#if hasFile}
      <div
        class="hovertip"
        class:closed={!previewOpen}
        class:held={seek.dragging}
        data-place={place}
        bind:this={tipEl}
        style="left: {seek.hoverX}px; --thumb-w: {seek.thumbW}px"
      >
        {#if hasThumbs && seek.thumbW > 0}
        <!-- The box keeps the VIDEO's aspect, not a hardcoded 16:9. mpv
             reports `dwidth`/`dheight` — the size with the aspect already
             applied — as soon as a file opens, so this is exact and needs no
             frame to have arrived. Without it the placeholder was 16:9 and
             the first real frame resized the whole popup, which a 4:3 film
             or a phone clip did on every single hover. -->
        {@const aspect = thumbAspect}
        <!-- A position of a torrent that has not been downloaded cannot be
             decoded at all (see `positionBuffered`). An empty outlined box
             there reads as a preview that BROKE rather than one that was
             never coming — the mistake the end-of-file cards already learned
             not to make — so it says which it is. -->
        {@const previewable =
          !thumbs.partial || positionBuffered((seek.hoverTime ?? 0) / Math.max(1e-9, player.duration))}
        <!-- `fresh`: a file's first frame has no painted frame to lie over, so
             the box waits, unseen, for its picture. -->
        <div
          class="thumbwrap"
          class:loading={thumbs.loading && previewable}
          class:fresh={previewable && !!thumbs.src && !thumbs.base}
        >
          {#if previewable && thumbs.src}
            <!-- One element per frame this hover has shown, keyed by the frame:
                 the one that has painted the previous frame stays under the
                 newest while that decodes (`thumbs.base`), and the rest stay
                 hidden until the popup closes (`thumbs.kept`). -->
            {#each thumbs.kept as url (url)}
              <img
                class="thumb"
                class:floor={url !== thumbs.src}
                class:off={url !== thumbs.src && url !== thumbs.base}
                class:fadein={url === thumbs.fading}
                src={url}
                alt=""
                onload={() => thumbLoaded(url)}
                style="aspect-ratio: {aspect}; object-position: {crop.objectPosition}"
              />
            {/each}
          {:else if previewable}
            <div class="thumb placeholder" style="aspect-ratio: {aspect}"></div>
          {:else}
            <div class="thumb placeholder pending" style="aspect-ratio: {aspect}">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </div>
          {/if}
          <div class="spinner" class:on={thumbs.loading && previewable}></div>
        </div>
        {/if}
        {#if seek.hoverTime !== null}
          <div class="tiptext" bind:this={textEl}>
            <span>{formatTime(seek.hoverTime)}</span>
            {#if hoverChapter}
              <span class="hover-chapter">{chapterTitle(hoverChapter)}</span>
            {/if}
            {#if seek.dragging}
              <!-- Held: no frame (the picture is it), and the way to a finer drag (precise-seek.ts). -->
              <span class="hover-hint" class:on={seek.precise}>{t('seek.precise_hint')}</span>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    <!-- `ranged`: the source has a map of what is there (a torrent), for a
         stylesheet that draws the track differently under one. -->
    <div class="seektrack" class:ranged={torrent.buffered.length > 0} class:pieced bind:this={trackEl}>
      {#if pieced}
        <!-- A panel's track: one element per piece between two chapter
             boundaries, each carrying its own share of every layer, in the
             order the whole track has them. -->
        {#each pieces as piece, i (i)}
          <div
            class="seekpiece"
            class:first={piece.first}
            class:last={piece.last}
            class:played={i < current}
            style={piece.style}
          >
            {#each bufferedCuts[i] as cut (cut.left)}
              <div class="seekbuffered" style="left: {cut.left}%; width: {cut.width}%"></div>
            {/each}
            {#if i === current}
              <div class="seekfill" style="width: {playedInPiece}%"></div>
            {/if}
            {#each abCuts[i] as cut (cut.left)}
              <div
                class="abregion"
                class:disarmed={!abRegion?.armed}
                class:cut-head={!cut.head}
                class:cut-tail={!cut.tail}
                style="left: {cut.left}%; width: {cut.width}%"
              ></div>
            {/each}
          </div>
        {/each}
      {:else}
        <!-- What is on disk, drawn UNDER the played fill: the bar's job here
             is to answer "will a jump there land, or wait", which is the one
             question a torrent's seekbar is really read for. -->
        {#each torrent.buffered as [from, to] (from)}
          <div
            class="seekbuffered"
            style="left: {from * 100}%; width: {(to - from) * 100}%"
          ></div>
        {/each}
        <div class="seekfill" style="width: {played * 100}%"></div>
        {#if abRegion}
          <div
            class="abregion"
            class:disarmed={!abRegion.armed}
            style="left: {abRegion.left}%; width: {abRegion.width}%"
          ></div>
        {/if}
        {#each chapterMarks as mark, i (i)}
          <div class="chapmark" style="left: {mark}%"></div>
        {/each}
      {/if}
      <div class="seekknob" style="left: {played * 100}%"></div>
    </div>
  </div>
  <!-- A click switches between the length and what is left of it (in real
       time at the current speed). A button for the click, dressed as the
       readout it is. -->
  <button
    class="time time-toggle"
    class:aside={hideTotal}
    style:min-width="{timeReadout.remaining ? timeWidth + 0.67 : timeWidth}em"
    bind:this={totalEl}
    data-tip={t(timeReadout.remaining ? 'osc.time_show_total' : 'osc.time_show_left')}
    aria-label={t(timeReadout.remaining ? 'osc.time_show_total' : 'osc.time_show_left')}
    onclick={toggleRemaining}
  >
    {timeReadout.remaining && barDuration > 0
      ? `−${formatTime(remainingSeconds(barDuration, seek.value, speed))}`
      : formatTime(barDuration)}
  </button>
</div>

<style>
  /* Timecodes above the bar (current on the left, duration on the right), the
     bar full-width below: the DOM is unchanged, flex order does the arranging. */
  .seekrow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
  }

  .seekrow .time:first-child {
    order: 1;
    margin-right: auto;
    text-align: left;
  }

  .seekrow .time:last-child {
    order: 2;
    text-align: right;
  }

  .seekwrap {
    order: 3;
    /* The full row: its edges are the window's edge line, which is where the
       glyphs at the ends of the control row now end too (see `.controls` in
       Controls.svelte). It used to be 8px narrower on each side to meet those
       glyphs from the inside, when they stopped short of the bar's padding. */
    flex: 1 0 100%;
    margin: 6px 0 0;
    position: relative;
    display: flex;
    align-items: center;
    padding: var(--hit-pad, 6px) 0;
    cursor: pointer;
    touch-action: none;
  }

  .seektrack {
    position: relative;
    width: 100%;
    height: var(--track-h, 4px);
    border-radius: calc(var(--track-h, 4px) / 2);
    background: rgba(255, 255, 255, 0.28);
  }

  /* A panel's track is its pieces (see `pieced` above): the track itself
     paints nothing, so what is between two pieces is the panel. A piece has
     the track's tone and, wholly behind the playhead, the played part's. Its
     ends at a gap are all but square: a gap of two to four pixels between two
     round ends reads as two dots facing each other, not as a cut. */
  .seektrack.pieced {
    background: none;
  }

  .seekpiece {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: var(--seek-gap-r, 1px);
    background: rgba(255, 255, 255, 0.28);
  }

  .seekpiece.first {
    border-top-left-radius: calc(var(--track-h, 4px) / 2);
    border-bottom-left-radius: calc(var(--track-h, 4px) / 2);
  }

  .seekpiece.last {
    border-top-right-radius: calc(var(--track-h, 4px) / 2);
    border-bottom-right-radius: calc(var(--track-h, 4px) / 2);
  }

  .seekpiece.played {
    background: #fff;
  }

  /* The played part of the piece the playhead is in: it starts as the piece
     does and ends under the knob. */
  .seekpiece .seekfill {
    border-radius: var(--seek-gap-r, 1px) 0 0 var(--seek-gap-r, 1px);
  }

  .seekpiece.first .seekfill {
    border-radius: calc(var(--track-h, 4px) / 2) 0 0 calc(var(--track-h, 4px) / 2);
  }

  /* The A–B band cut by a gap ends square there. */
  .abregion.cut-head {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }

  .abregion.cut-tail {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }

  /* Below the played fill in DOM order, so the white overtakes it rather than
     the other way round. Dimmer than the fill and brighter than the track: it
     is neither what has been watched nor empty bar, and the three have to be
     distinguishable at a glance on a 4px strip. */
  .seekbuffered {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.3);
  }

  .seekfill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    border-radius: 2px;
    background: #fff;
  }

  /* The A–B segment. The accent because it lies over the bar's own white fill and
     the video behind it, where another white would simply vanish — the same
     exception .card-progress makes. Under the chapter notches and the knob in
     DOM order, so neither is swallowed by it. */
  .abregion {
    position: absolute;
    top: -2px;
    bottom: -2px;
    background: rgba(var(--accent-rgb), 0.55);
    border-radius: 2px;
    /* Its edge under an accent that is white, as the fill is. */
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    transition: background 0.15s ease;
  }

  /* Marks still set, loop not running (playback is past B). Faint rather than
     gone: the segment is still there to come back to, and mpv re-arms it by
     itself the moment playback is inside it again. */
  .abregion.disarmed {
    background: rgba(var(--accent-rgb), 0.2);
  }

  /* Chapter boundaries: a notch cut through both the fill and the empty part of
     the track, so it reads the same on either side of the playhead. Not part of
     the hit area — every pointer event on the bar belongs to .seekwrap, and a
     marker that swallowed a click would be a dead pixel column in the middle of
     the seekbar. */
  .chapmark {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: rgba(16, 16, 22, 0.9);
    pointer-events: none;
  }

  .seekknob {
    position: absolute;
    top: 50%;
    width: var(--knob, 12px);
    height: var(--knob, 12px);
    border-radius: 50%;
    background: #fff;
    /* No ring: a soft shadow parts the knob from the played white and from a bright picture
       (2026-12-02; the accent's ring measured 1.7-2.0 to a light panel and vanished under a white
       accent). Every bar style and the mini player. */
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
    transform: translate(-50%, -50%);
    transition: transform 0.12s ease;
    pointer-events: none;
  }

  .seekwrap:hover .seekknob {
    transform: translate(-50%, -50%) scale(1.3);
  }

  /* No container: a thumbnail with a white outline and a shadowed timestamp
     straight over the video */
  .hovertip {
    position: absolute;
    /* Clear of the knob, whatever its size: from the wrapper's bottom edge to
       the track's middle (`--hit-pad` + half the track), then the knob's
       radius at its 1.3 hover scale, and 8px of air. The timestamp used to sit
       2px above the wrapper, which the hovered knob reached into. 24px at the
       thin bar. */
    bottom: calc(var(--hit-pad, 6px) + var(--track-h, 4px) / 2 + var(--knob, 12px) * 0.65 + 8px);
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: #fff;
    font-size: 13px;
    pointer-events: none;
    white-space: nowrap;
    text-shadow: var(--ui-shadow);
  }

  .hovertip.closed {
    display: none;
  }

  /* The time and the chapter's title: the popup's own column, kept as one box
     so a placement can move the text apart from the frame. */
  .tiptext {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  /* Straight over the picture (the classic bar, and `above` on a panel) the two lines stand on a small
     plate: a shadow alone left them weak on white. The frame's own width is the widest it may be. */
  .hovertip:not([data-place='near']):not([data-place='overlap']) .tiptext {
    gap: 2px;
    max-width: var(--thumb-w, 184px);
    padding: 2px 8px 3px;
    border-radius: 7px;
    background: rgba(16, 16, 22, 0.72);
    text-shadow: none;
  }

  .hovertip:not([data-place='near']):not([data-place='overlap']) .hover-chapter {
    max-width: 100%;
    margin-top: 0;
  }

  /* A readout the preview has come down over (`hideTime`). Its box stays. */
  .time.aside {
    visibility: hidden;
  }

  .hovertip .thumbwrap {
    position: relative;
  }

  /* Capped at the thumbnail width on purpose: seek.hoverX is clamped assuming the
     tip is exactly that wide, so a long chapter title would push the whole
     popup past the window edge. */
  /* While the bar is held the popup is the time and this line, as wide as they need. */
  .hovertip.held .tiptext,
  .hovertip.held:not([data-place='near']):not([data-place='overlap']) .tiptext {
    max-width: none;
  }

  .hover-hint {
    color: #d6d6de;
    font-size: 12px;
    white-space: nowrap;
  }

  /* Above the bar: the drag is the precise one. */
  .hover-hint.on {
    color: #ffffff;
  }

  .hover-chapter {
    max-width: var(--thumb-w, 184px);
    margin-top: -4px;
    overflow: hidden;
    text-overflow: ellipsis;
    color: #d6d6de;
    font-size: 12px;
  }

  /* 184, border included — the outer width of the popup, which is the figure
     everything around it is written against: `.hover-chapter` caps itself at
     the same number, and `onSeekHover` clamps seek.hoverX by half of it. It is
     `--thumb-w`, which `onSeekHover` lowers when the window is too small for
     184 (a mini player dragged down: the frame ran off the top edge); the
     radius shrinks with it, or a 60px frame would be mostly corner. Those
     agreed with the rendered box while this said 180 and grew by its outline;
     with the border-box reset they agree with the declaration too.
     One consequence of the box changing meaning: `aspect-ratio` follows
     box-sizing, so the video's shape is now the shape of the outlined frame
     rather than of the picture inside it. That is a 2px inset on each side —
     under 2% of the ratio, taken by `object-fit: cover` — and the frame is the
     part anyone sees. */
  .hovertip .thumb {
    display: block;
    width: var(--thumb-w, 184px);
    /* Set inline from the video's own dimensions; this is the fallback for the
       moment before mpv has reported them. */
    aspect-ratio: 16 / 9;
    object-fit: cover;
    border-radius: min(10px, calc(var(--thumb-w, 184px) / 18));
    border: 2px solid rgba(255, 255, 255, 0.85);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
  }

  /* The frame before this one, under it until this one has its picture: the
     same box, by percentages (below), and neither the outline
     nor the shadow a second time, or both would thicken for as long as there
     are two. The newest is positioned as well, so that it paints over the
     floor that precedes it. */
  .hovertip img.thumb {
    position: relative;
    z-index: 1;
  }

  .hovertip .thumb.off {
    display: none;
  }

  /* Not `visibility`: what is not painted is not decoded either. */
  .hovertip .thumbwrap.fresh {
    opacity: 0;
  }

  .hovertip .thumb.floor {
    position: absolute;
    inset: 0;
    /* **Takes its size from the box it covers, never from a ratio of its own**
       (a layer with its own 16:9 came out 105px tall over an 80px box on a
       1920x816 rip). And 100%, not `auto`: an <img> is a REPLACED element, so
       `width: auto` takes its intrinsic size rather than resolving from the
       insets — measured, that made such a layer 484px tall. */
    width: 100%;
    height: 100%;
    aspect-ratio: auto;
    z-index: 0;
    border-color: transparent;
    box-shadow: none;
  }

  .hovertip .thumb.placeholder {
    background: rgba(16, 16, 22, 0.8);
  }

  /* The exact frame fetched when the cursor comes to rest is a different scene
     from the grid frame it replaces in roughly 40% of hovers, so it crosses
     over instead of cutting: it fades in over the frame it replaces, which
     stays under it, opaque, until the fade is over (`thumbs.fading`). Frames
     that merely track a moving cursor never get here and stay instant.
     Keep the duration under FADE_HOLD_MS in thumbs.svelte.ts, which is how
     long the frame underneath is held. */
  .hovertip .thumb.fadein {
    animation: thumb-cross 0.14s ease both;
  }

  /* The loader dims the frame it is replacing with a scrim OVER it, never by
     making the frame transparent (that showed what is behind the popup and
     read as blinking). `thumbs.loading` itself comes after LOADER_DELAY_MS in
     thumbs.svelte.ts, so a fast answer never raises it. `::after`: the frames
     are positioned, so it has to follow them to paint over them; the spinner
     is raised over it. */
  .thumbwrap .spinner {
    z-index: 3;
  }

  .thumbwrap.loading::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: min(10px, calc(var(--thumb-w, 184px) / 18));
    background: rgba(0, 0, 0, 0.35);
    z-index: 2;
    pointer-events: none;
  }

  .time {
    color: #e0e0e6;
    font-size: 12px;
    text-align: center;
    text-shadow: var(--ui-shadow);
  }

  /* Not "the preview failed" but "this part has not arrived". The arrow is the
     one already used by the download readout, so the two say the same thing in
     the same shape. */
  .hovertip .thumb.pending {
    display: grid;
    place-items: center;
    color: #6f6f7a;
  }

  .hovertip .thumb.pending svg {
    width: 22px;
    height: 22px;
  }
  /* The readout as a button: no box of its own, only the text it already
     was, and a pointer to say it can be clicked. */
  .time-toggle {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
  }

  .time-toggle:hover {
    color: #fff;
  }

  .seekrow.mini .time {
    font-size: 10.5px;
  }

  /* The mini player has no side clusters and no edge line to meet, so it keeps
     the insets the row used to have everywhere. */
  .seekrow.mini .time:first-child {
    margin-left: 8px;
  }

  .seekrow.mini .time:last-child {
    margin-right: 8px;
  }

  .seekrow.mini .seekwrap {
    flex-basis: calc(100% - 12px);
    margin: 2px 6px 0;
  }
  @keyframes thumb-cross {
    from {
      opacity: 0;
    }
  }
</style>
