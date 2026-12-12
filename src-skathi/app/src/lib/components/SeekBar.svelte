<script lang="ts">
  /// The seekbar: the track, the chapter boundaries (notches on the classic
  /// bar, gaps on a panel), the A–B band, the buffered map for a torrent, and
  /// the hover preview.
  ///
  /// The gestures themselves are in `$lib/seek.svelte.ts` — this draws what they
  /// report and hands them the pointer events. The invariant that matters here
  /// is that the knob reads `seek.value`, never `player.timePos`: while a
  /// gesture owns the position those two disagree on purpose.
  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { observedSize } from '$lib/dom';
  import { formatTime, timeEm } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { playback } from '$lib/playback.svelte';
  import { THICKNESS_PX, barIsPanel, hoverRest, previewShown, remainingSeconds, seekbarLook, timeReadout, toggleRemaining } from '$lib/seekbar.svelte';
  import { hoverEngaged } from '$lib/hover-rest';
  import { untrack } from 'svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { chapterTitle, isNetworkSource, player, positionNow, type Chapter } from '$lib/player.svelte';
  import { parseTorrentUrl } from '$lib/source';
  import { isIdeographic } from '$lib/ideographic';
  import { step } from '$lib/step-engine.svelte';
  import { onSeekCancel, onSeekDown, onSeekMove, onSeekUp, seek } from '$lib/seek.svelte';
  import { thumbLoaded, thumbs, thumbsClosed } from '$lib/thumbs.svelte';
  import { crop } from '$lib/crop.svelte';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { positionBuffered, torrent } from '$lib/torrent.svelte';
  import { cutSpan, hotPiece, pieceAt, pieceEdges, readoutAside, type Cut } from '$lib/seek-segments';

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
  ///
  /// With the preview switched off for a drag (Settings → Appearance, `seekbarLook.dragPreview`) a press
  /// closes it, in every place and in the mini player, and it opens again at the next hover move after the
  /// release (`seek.held`). Closed, it is no box for the readouts to step aside from either.
  ///
  /// A hover opens it only once it has rested on the bar (`hoverRest`, ROADMAP-v2 V2-16): a pointer passing
  /// over on its way elsewhere opens nothing. A press opens it at once.
  const previewOpen = $derived(
    previewShown(
      hoverEngaged(seek.hoverTime !== null, seek.rested, seek.dragging) && hasFile && player.duration > 0,
      seek.held,
      seekbarLook.dragPreview,
    ),
  );
  $effect(() => {
    hoverRest.set(seek.hoverTime !== null, seek.dragging);
  });
  $effect(() => () => hoverRest.reset());
  $effect(() => {
    if (!previewOpen) thumbsClosed();
  });

  /// Where the preview sits against a bar that is a panel (`PREVIEW_PLACES`).
  /// The mini player has a place of its own, whatever the bar: the frame low, by the
  /// track, over one line of time and chapter (the owner, task 13: the three lines
  /// of `above` stood over most of a 237px window's picture), and the precise
  /// drag's hint at the top of the picture rather than in the popup.
  const place = $derived(mini ? 'mini' : barIsPanel() ? seekbarLook.previewPlace : null);
  /// The time and the chapter side by side rather than one over the other (Settings → Appearance,
  /// `seekbarLook.previewText`). The mini player has its row anyway.
  const textRow = $derived(!mini && seekbarLook.previewText === 'row');

  /// A held bar takes the frame away (the picture is the frame) and the next hover brings it back.
  /// `near` stands on a plate, which would jump between the two sizes: there the frame stays in the
  /// document, `away`, and the plate's own stylesheet (Overrides.svelte) folds it down to the text and
  /// opens it again; so it has a size of its own in px, which a transition can run between.
  const frameAway = $derived(seek.thumbW === 0);
  const frameKept = $derived(place === 'near');
  /// The plate's opening (0.2 s in Overrides.svelte) and a frame of slack.
  const NEAR_OPEN_MS = 240;
  const frameH = $derived.by(() => {
    const [w, h] = thumbAspect.split('/').map(Number);
    return w > 0 && h > 0 ? (seek.frameW * h) / w : (seek.frameW * 9) / 16;
  });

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
    if (!el) return;
    const measure = () => {
      trackW = el.getBoundingClientRect().width;
    };
    measure();
    // The entry's width, not the box read again; and none while the window is
    // resized by hand, when the bar is away (`deferWhileResizing`).
    const observer = new ResizeObserver((entries) => {
      if (deferWhileResizing(measure)) return;
      trackW = observedSize(entries[entries.length - 1]).width;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      forgetDeferred(measure);
    };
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
  /// Between mpv's reports the knob and the played part glide on the clock. mpv reports the position once
  /// per video frame, 24 times a second for a film, and the bar drew each report as it came: on a 240 Hz
  /// display the knob stood still for ten frames and then jumped two or three device pixels (measured).
  /// Now it moves a device pixel at a time, when the clock says playback has reached the next one: a timer
  /// set for that moment rather than a frame loop, so a two-hour film costs a restyle every few seconds
  /// and nothing is drawn for a pixel nobody would see. Only while the bar is up, playing, and the
  /// position is mpv's (no gesture, no frame step, not a television); never backwards by a pixel or two,
  /// which a report a little behind the clock would otherwise do.
  /// A report re-runs it at once, so a jump from the keyboard is drawn when mpv reports it, not when the
  /// timer would have come.
  let glide = $state<number | null>(null);
  let shown = -1;
  $effect(() => {
    const w = trackW * (window.devicePixelRatio || 1);
    const owned = seek.dragging || seek.scrubbing || seek.settling || step.on;
    void [player.timePos, seek.value];
    if (chrome.idle || chrome.oscAway || !hasFile || player.paused || player.eofReached || playback.remote || owned || barDuration <= 0 || w < 1) {
      glide = null;
      shown = -1;
      return;
    }
    const rate = speed;
    let timer = 0;
    const next = () => {
      const at = positionNow(0.25);
      let px = Math.floor((at / barDuration) * w);
      if (px < shown && shown - px <= 2) px = shown;
      if (px !== shown) {
        shown = px;
        glide = Math.min(barDuration, Math.max(0, at));
      }
      const due = ((((px + 1) / w) * barDuration - at) / rate) * 1000;
      timer = setTimeout(next, Math.min(250, Math.max(4, due))) as unknown as number;
    };
    untrack(next);
    return () => clearTimeout(timer);
  });
  /// The position the bar draws, held while nothing shows it. mpv reports `time-pos` once per video frame
  /// and the bridge writes each report into `seek.value`; with the bars away the knob and the played part
  /// still took every one of them as a new `left` and `width`, and Skathi laid out, restyled and drew the
  /// whole page for it, once per video frame for the whole film (measured: 24 page frames a second on a
  /// 24 fps film with the bars hidden, and they were the only writes to the document). Away, the value
  /// stands where it was and nothing that draws it runs again; the bars coming back take the live one in the same
  /// pass, before their fade has drawn a frame, so nothing shown is ever stale. A gesture owns the
  /// position whether or not the bar is up (the wheel and the digit keys move it with the bars away), and
  /// is followed as before. Only the drawing waits: `seek.value` and `player.timePos` stay exact for
  /// every reader that is not a picture (the room, the history, the skip offer, the frame step).
  /// A developer driver can hold the bar shown over the idle state with `data-glass-shown` on the root
  /// (`FPUI_GLASS_BENCH_PHASES`, the `hold` step, `FPUI_GLASS_SHOWN`; Overrides.svelte draws it then). An
  /// attribute is not reactive, so the value is still read on every report while away, which costs a
  /// comparison and no write: the derived value stays `held`, and nothing downstream runs.
  let held = 0;
  const barValue = $derived.by(() => {
    const live = seek.value;
    const owned = seek.dragging || seek.scrubbing || seek.settling || step.on;
    const away = (chrome.idle || chrome.oscAway) && !document.documentElement.hasAttribute('data-glass-shown');
    if (away && !owned) return held;
    held = live;
    return held;
  });
  const shownValue = $derived(glide ?? barValue);
  const played = $derived(barDuration > 0 ? Math.min(1, Math.max(0, shownValue / barDuration)) : 0);
  /// The piece the playhead is in: the ones before it are played whole, and it
  /// alone has a played part of its own. A number that changes at a boundary,
  /// so a tick of playback restyles one element, not one per chapter.
  const current = $derived(pieceAt(edges, played));
  const playedInPiece = $derived(
    current < pieces.length ? ((played - edges[current]) / (edges[current + 1] - edges[current])) * 100 : 0,
  );
  /// The piece under the pointer is drawn thicker, as a chapter is on YouTube: the piece and every layer
  /// in it (what the source has, the played part, the A–B band) grow together about the track's middle
  /// line by a transform (`.seekpiece.hot`), so nothing around the bar moves and the hit band stays what
  /// it was. While the bar is held it is the piece of the drag's place, the one the preview names. Under
  /// the same gate as the preview (`hoverEngaged`): a pointer passing over the bar thickens nothing. Only
  /// where there is more than one piece: a file without chapters (or with one) used to thicken whole, which
  /// told nothing the knob and the preview do not, and arrived after the rest's delay as a jump of the whole
  /// bar for no visible reason (the owner, 2026-12-10). Not in the mini player, whose whole track grows
  /// (Overrides.svelte). A number that changes only where the hover crosses a boundary, so a pointer
  /// moving inside one chapter restyles nothing.
  const hot = $derived(
    mini ||
      !pieced ||
      pieces.length < 2 ||
      !(barDuration > 0) ||
      !hoverEngaged(seek.hoverTime !== null, seek.rested, seek.dragging)
      ? -1
      : hotPiece(edges, (seek.hoverTime ?? 0) / barDuration),
  );
  function byPiece(cuts: Cut[]): Cut[][] {
    const out: Cut[][] = pieces.map(() => []);
    for (const cut of cuts) out[cut.piece].push(cut);
    return out;
  }
  /// What the source has ahead of the playhead, as fractions of the bar: a
  /// torrent's map of the pieces on disk, or for any other stream the one band
  /// from the playhead to the end of mpv's cache (`demuxer-cache-time`). Both
  /// answer the question the bar is read for — will a jump there land, or wait.
  const streamBand = $derived.by((): [number, number][] => {
    const end = player.cacheTime;
    // Not while a gesture owns the knob: `played` is then the gesture's place,
    // and the cache end is still the one from before the seek, so the band
    // would mark what lies between them as cached.
    if (seek.dragging || seek.scrubbing || seek.settling) return [];
    if (end === null || !(barDuration > 0)) return [];
    if (!isNetworkSource(player.filePath) || parseTorrentUrl(player.filePath ?? '')) return [];
    const to = Math.min(1, end / barDuration);
    return to > played ? [[played, to]] : [];
  });
  const bands = $derived(torrent.buffered.length > 0 ? torrent.buffered : streamBand);
  const bufferedCuts = $derived(
    byPiece(pieced ? bands.flatMap(([from, to]) => cutSpan(edges, from, to)) : []),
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
  /// worse than the one the pointer is asking about. A readout steps aside only
  /// where the preview's box, as it is drawn (a long chapter's title capped and
  /// cut with an ellipsis), comes within `ASIDE_GAP_PX` of the readout's own box
  /// (`previewCovers`), and comes back only `ASIDE_HOLD_PX` farther
  /// (`readoutAside`): one rule for every place, every bar (the classic one too,
  /// whose plate ran over the length unhidden) and both systems. It was 8px of
  /// air, which hid a readout 6px clear of the text (measured, task 15).
  ///
  /// The preview's middle is the pointer's own place (`seek.hoverX`, written by
  /// the handler before any of this), not read from the layout: a read made while
  /// Skathi dispatches an input event may answer from the last painted frame
  /// (best-practices, "Measure layout at the right time"), which put the box
  /// where the previous move had left it. Its width and height, which no move
  /// changes, come from the layout, and once more after the frame is painted, for
  /// a box that has just opened or whose text has just changed.
  /// The outline the host's exact frame shows through (`thumbs.live`): its
  /// inside is where `PreviewLayer` lays the native layer out, measured here
  /// after whatever moved the popup, because the popup is placed by a
  /// transform and a native layer follows layout alone.
  let liveEl = $state<HTMLElement | null>(null);
  $effect(() => {
    // `hoverChapter`: a title appearing under a resting pointer moves the stacked frame up.
    void [seek.hoverX, seek.thumbW, seek.frameW, thumbs.layered, textRow, place, hoverChapter];
    if (!liveEl) {
      thumbs.liveBox = null;
      return;
    }
    const el = liveEl;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const edge = 2;
      thumbs.liveBox = {
        x: r.left + edge,
        y: r.top + edge,
        w: Math.max(0, r.width - 2 * edge),
        h: Math.max(0, r.height - 2 * edge),
        r: Math.max(0, Math.min(10, seek.frameW / 18) - edge),
      };
    };
    measure();
    // `near`'s plate opens its frame from nothing over 0.2 s (Overrides.svelte, `.thumbwrap`), so the
    // box read here is the first step of that: the layer was laid out at the plate's middle, a point,
    // and the frame opened empty until the next hover move. Once more after the opening has ended.
    if (place !== 'near') return;
    const later = setTimeout(measure, NEAR_OPEN_MS);
    return () => clearTimeout(later);
  });

  let hideTime = $state(false);
  let hideTotal = $state(false);
  $effect(() => {
    // Whatever moves or resizes the preview.
    void [seek.hoverX, seek.thumbW, seek.frameW, seek.hoverTime, hoverChapter, textRow];
    const wrap = seek.wrapEl;
    if (!previewOpen || !tipEl || !textEl || !wrap) {
      hideTime = hideTotal = false;
      return;
    }
    const x = seek.hoverX;
    const check = () => {
      if (!tipEl || !textEl) return;
      // `near` covers the bar with its whole plate, every other place with its text only (on its small
      // plate where it has one, which is the text's own box). A plate whose frame is going away is
      // measured as it will be: its text and the plate's 6px around it (the box of the plate itself is
      // still folding).
      const plate = place === 'near' && !frameAway;
      const r = (plate ? tipEl : textEl).getBoundingClientRect();
      const pad = place === 'near' && !plate ? 6 : 0;
      const mid = wrap.getBoundingClientRect().left + x;
      // With a memory (`readoutAside`): the text's width changes with its digits, and near an end of the
      // bar, where its middle is clamped, one threshold put a readout aside and back at every other move.
      const under = (was: boolean, el: HTMLElement | null) =>
        !!el && readoutAside(was, mid, r.width + 2 * pad, r.top - pad, r.bottom + pad, el.getBoundingClientRect());
      hideTime = under(untrack(() => hideTime), timeEl);
      hideTotal = under(untrack(() => hideTotal), totalEl);
    };
    check();
    const frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  });

  /// The readouts' width is the length's own, so that on the compact bar, where they stand beside the
  /// track, it does not move as the digits change. 44px at least, as before.
  const timeWidth = $derived(Math.max(44 / 14, timeEm(formatTime(barDuration))));
</script>

<div class="seekrow" class:mini style="--track-h: {size.track}px; --knob: {size.knob}px; --hit-pad: {size.pad}px">
  <span class="time" class:aside={hideTime} style:min-width="{timeWidth}em" bind:this={timeEl}>{formatTime(barValue)}</span>
  <div
    class="seekwrap"
    class:held={seek.dragging}
    role="presentation"
    bind:this={seek.wrapEl}
    onpointerdown={(e) => onSeekDown(e, mini ? 'mini' : 'window')}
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
        class:hdr={hdrPicture.on}
        class:closed={!previewOpen}
        class:held={seek.dragging}
        class:nochap={!hoverChapter}
        class:row={textRow}
        data-place={place}
        bind:this={tipEl}
        style="{place === 'mini' ? `transform: translateX(${seek.hoverX - trackW / 2}px)` : `left: ${seek.hoverX}px`}; --thumb-w: {seek.frameW}px"
      >
        {#if hasThumbs && (!frameAway || frameKept)}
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
          class:loading={thumbs.loading && previewable && thumbs.live === null}
          class:fresh={previewable && !!thumbs.src && !thumbs.base}
          class:away={frameAway}
          class:live={previewable && thumbs.layered}
          class:storyboard-hdr={previewable && thumbs.cell !== null}
          style:width={frameKept && !frameAway ? `${seek.frameW}px` : null}
          style:height={frameKept && !frameAway ? `${frameH}px` : null}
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
          {#if previewable && thumbs.layered}
            <!-- The exact frame, drawn by the host's preview core on a layer of
                 its own under the page (and, for an HDR file playing as HDR,
                 the storyboard's cells too): the page paints the outline and
                 nothing inside it, and its own frames fade out over it. -->
            <div class="thumb livebox" bind:this={liveEl}></div>
          {/if}
          <!-- The ring turns only while it is shown, and is removed with it: a Web
               Animation cancelled on teardown (`$lib/loop`), since a CSS one kept
               the window redrawing after the popup closed. -->
          <div class="spinner" class:on={thumbs.loading && previewable && thumbs.live === null}>{#if previewOpen && thumbs.loading && previewable && thumbs.live === null}<span class="spinner-ring" {@attach spin}></span>{/if}</div>
        </div>
        {/if}
        {#if seek.hoverTime !== null}
          <div class="tiptext" bind:this={textEl}>
            <span>{formatTime(seek.hoverTime)}</span>
            {#if hoverChapter}
              {@const title = chapterTitle(hoverChapter)}
              <span class="hover-chapter" class:ideo={isIdeographic(title)}>{title}</span>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
    <!-- `ranged`: the source has a map of what is there (a torrent's pieces, a
         stream's cache), for a stylesheet that draws the track differently
         under one. -->
    <div class="seektrack" class:ranged={bands.length > 0} class:pieced bind:this={trackEl}>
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
            class:hot={i === hot}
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
        {#each bands as [from, to] (from)}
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
      ? `−${formatTime(remainingSeconds(barDuration, barValue, speed))}`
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

  /* The piece under the pointer (`hot`): 6px to 10px on a panel's track, the 4px the mini player's
     whole track grows by, about its middle line; a transform, so the layout, the hit band and the knob's
     place are what they were, the gaps keep their width, and every layer in the piece grows with it. The
     mini player's 0.15 s. */
  .seekpiece {
    transition: transform 0.15s ease;
  }

  .seekpiece.hot {
    transform: scaleY(1.6667);
  }

  @media (prefers-reduced-motion: reduce) {
    .seekpiece {
      transition: none;
    }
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
     plate: a shadow alone left them weak on white. The frame's own width is the widest it may be.
     The text stands at one distance from the plate's four edges as the eye measures it: from the
     digits' tops, from the last line's baseline, from the glyphs' sides, 9px each at 2x (it was 5.5
     above, 7 below and 8.5 at the sides; the owner, task 15). The lines' heights are said, because
     the distances are counted from them and a line's height is what differs between systems.
     The mini player's one line has its own (Overrides.svelte). */
  .hovertip:not([data-place='near']):not([data-place='overlap']) .tiptext {
    gap: 2px;
    max-width: var(--thumb-w, 184px);
    padding: 6px 8.5px 5.5px;
    border-radius: 8px;
    background: rgba(16, 16, 22, 0.72);
    line-height: 16px;
    text-shadow: none;
  }

  /* Over an HDR picture shown as HDR, 72 % lets a highlight through brighter than the two lines. */
  @media (dynamic-range: high) {
    .hovertip.hdr:not([data-place='near']):not([data-place='overlap']) .tiptext {
      background: rgba(16, 16, 22, 0.85);
    }

    /* Windows, the window in half float (shell/hdr-text.svelte.ts `halfFloatAlpha`): what 0.85 lets
       through in the 8-bit window. */
    :global(html[data-hdr-window]) .hovertip.hdr:not([data-place='near']):not([data-place='overlap']) .tiptext {
      background: rgba(16, 16, 22, 0.944);
    }
  }

  .hovertip:not([data-place='near']):not([data-place='overlap']) .hover-chapter {
    max-width: 100%;
    margin-top: 0;
    line-height: 15px;
  }

  /* One row (`textRow`, a setting): the time and the chapter's title side by side, as the mini player
     has them, on the same baselines; the time whole and the title cut where the frame's width ends. */
  .hovertip.row .tiptext {
    flex-direction: row;
    align-items: baseline;
    gap: 6px;
    max-width: var(--thumb-w, 184px);
  }

  .hovertip.row .tiptext > span:first-child {
    flex: none;
  }

  .hovertip.row .hover-chapter {
    min-width: 0;
    margin-top: 0;
  }

  /* An ideographic title (Han, kana, Hangul: `isIdeographic`) on the time's middle instead. It has no
     alphabetic baseline: its em box hangs below it, so on the 13px digits' baseline a 12px title stood
     3px (device) below them and its middle 1.4px lower, in every face (task 31); centred, the two middles
     meet. A Latin or Cyrillic title stays on the baseline, which it shares to 0.3px; its middle is lower
     by the 1px of size between the two, as any smaller text's on a shared baseline is. */
  .hovertip.row .hover-chapter.ideo {
    align-self: center;
  }

  /* The classic bar (the minimal theme) draws one row with no plate: the line is low, over the bar's
     own darkening, as its time readouts are, and takes their shadow. */
  .hovertip.row:not([data-place]) .tiptext {
    padding: 0;
    border-radius: 0;
    background: none;
    text-shadow: var(--ui-shadow);
  }

  /* The denser plate over an HDR picture (above) outranks the rule before this one; the classic bar's
     row stays without a plate there too. */
  @media (dynamic-range: high) {
    .hovertip.hdr.row:not([data-place]) .tiptext {
      background: none;
    }

    /* …and over the half-float rule, which is more specific than the line above. */
    :global(html[data-hdr-window]) .hovertip.hdr.row:not([data-place]) .tiptext {
      background: none;
    }
  }

  /* A readout the preview has come down over (`hideTime`). Its box stays. */
  .time.aside {
    visibility: hidden;
  }

  .hovertip .thumbwrap {
    position: relative;
  }

  /* Capped at the frame's width on purpose, the frame shown or not (`seek.frameW`): seek.hoverX is
     clamped by the popup's width, so a long chapter title would push the whole popup past the window
     edge; and a held bar's popup, which has no frame, keeps the width it had and will have, so the
     text does not change its width as the bar is let go. The mini player's one line is the
     exception: held, the time and the title as far as the bar's width allows, 6px in from each end.
     Its box is the bar's whole width moved by the pointer's offset from the middle (`style` above),
     not a box at the pointer: an absolute box at `left: x` is as wide as the bar is to the right of
     x at most, so the title was cut at half the bar in the middle and at a few letters near the end,
     and the clamp, which reads that cut width, let it stay there (the owner, beta.74). */
  .hovertip[data-place='mini'] {
    left: 0;
    right: 0;
  }

  .hovertip.held[data-place='mini'] .tiptext {
    max-width: calc(100% - 12px);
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

  /* The host's layer lies UNDER the page, so it shows only where the page
     paints nothing: the box is the outline alone, over the page's frames,
     which fade out to uncover it (the same 0.14 s the exact frame used to
     fade in over the grid one). Sized by the box it covers, as the floor is. */
  .hovertip .thumb.livebox {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    aspect-ratio: auto;
    z-index: 2;
    box-shadow: none;
  }

  .hovertip .thumbwrap.live img.thumb {
    animation: thumb-out 0.14s ease both;
  }

  /* No storyboard frame yet (a long 4K file's first seconds): the box that stands in for one is
     dark, and over the layer it would be a dark glass on the frame. */
  .hovertip .thumbwrap.live .thumb.placeholder {
    background: none;
  }

  /* The storyboard drawn by the host too (an HDR file shown as HDR): the box
     that stood in for the first cell fades out over the layer as the page's
     frames do, so the layer's first placement, a frame or two after the
     answer, never shows as a hole in the popup. */
  .hovertip .thumbwrap.storyboard-hdr .thumb.placeholder {
    background: rgba(16, 16, 22, 0.8);
    animation: thumb-out 0.14s ease both;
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
  @keyframes thumb-out {
    from {
      opacity: 1;
    }
    to {
      opacity: 0;
    }
  }

  @keyframes thumb-cross {
    from {
      opacity: 0;
    }
  }
</style>
