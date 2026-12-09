<script lang="ts">
  /// One torrent on disk, as a card of one size: its picture, its name, what it holds, where it was
  /// left, and the "…" of what can be done with it.
  ///
  /// One card per TORRENT rather than per file, which is why it does not repeat the cards beside it:
  /// those hold episodes with positions, and an episode that was never started stands nowhere else.
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { TORRENT_H, TORRENT_PICTURE } from '$lib/home-layout';
  import type { TorrentRow } from '$lib/torrent.svelte';
  import { fmtSize } from '$lib/units';
  import Blurred from '$lib/components/Blurred.svelte';
  import Glyph from './Glyph.svelte';

  interface Props {
    row: TorrentRow;
    width: number;
    /// Its picture, when it has one: a frame of a film fills the 16:9 slot, an upright poster stands
    /// whole in the middle of it, over a blurred copy of itself.
    poster: string | null;
    resume: { name: string; pos: number; dur: number } | null;
    /// The newer upload in the feed it came from.
    update: string | null;
    /// Its magnet is being resolved.
    opening: boolean;
    /// Being deleted.
    busy: boolean;
    /// Its menu is open.
    open: boolean;
    onOpen: () => void;
    onMenu: (at: { anchor: HTMLElement } | { x: number; y: number }, keyboard: boolean) => void;
  }

  let { row, width, poster, resume, update, opening, busy, open, onOpen, onMenu }: Props = $props();

  const name = $derived(row.name ?? t('start.torrent_unnamed'));
  const done = $derived(resume && resume.dur > 0 ? Math.min(1, resume.pos / resume.dur) : 0);

  /// The picture's own size, once it has loaded: its shape is read from it, never from where the
  /// picture came from. Until then the slot shows its ground, so a poster is never seen cropped.
  let natural = $state<{ src: string; w: number; h: number } | null>(null);
  const shape = $derived(poster && natural?.src === poster ? natural : null);
  /// Narrower than the slot by more than a hair: shown whole, at the slot's height.
  const upright = $derived(!!shape && shape.w / shape.h < 16 / 9 - 0.05);
  const uprightW = $derived(shape ? Math.round((TORRENT_H * shape.w) / shape.h) : 0);

  function measured(e: Event) {
    const img = e.currentTarget as HTMLImageElement;
    if (poster && img.naturalWidth > 0 && img.naturalHeight > 0) natural = { src: poster, w: img.naturalWidth, h: img.naturalHeight };
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="tcard"
  class:busy
  role="listitem"
  data-card
  style="--w: {width}px; --pic: {TORRENT_PICTURE}px; width: {width}px; height: {TORRENT_H}px"
  oncontextmenu={(e) => {
    e.preventDefault();
    e.stopPropagation();
    onMenu({ x: e.clientX, y: e.clientY }, false);
  }}
>
  <!-- Openable on the magnet, which the info hash supplies when nothing was remembered; only a folder
       from the older name-based layout has nothing to open with. -->
  <button
    class="tcard-open card-open"
    disabled={!row.magnet || opening}
    data-tip={row.magnet ? (resume ? t('start.torrent_continue_tip', { name: resume.name }) : t('start.torrent_open')) : t('start.torrent_unknown')}
    data-tip-below
    onclick={onOpen}
  >
    <span class="tcard-poster" style="width: {TORRENT_PICTURE}px">
      {#if poster}
        {#if upright}
          <!-- Baked, not filtered: a `filter: blur()` is drawn again with every frame. -->
          <span class="tcard-wash"><Blurred src={poster} /><span class="tcard-dim"></span></span>
        {/if}
        <img
          src={poster}
          alt=""
          draggable="false"
          class:shown={!!shape}
          class:upright
          style={upright ? `width: ${uprightW}px` : ''}
          onload={measured}
        />
      {:else}
        <Glyph name="film" size={24} />
      {/if}
    </span>
    <span class="tcard-text">
      <span class="tcard-name">{name}</span>
      {#if opening}
        <!-- Resolving a magnet is a second at best, and the card answers the click at once. -->
        <span class="tcard-line working"><span class="tcard-spin" {@attach spin}></span><span>{t('torrent.resolving')}</span></span>
      {:else}
        <span class="tcard-line">
          {#if row.known?.feed}<span class="tag" data-tip={t('start.torrent_feed_tip')}>{t('start.torrent_feed')}</span>{/if}
          {#if row.known}<span>{t('start.torrent_files', { count: row.known.videos })}</span>{/if}
          <span class="tcard-size">{fmtSize(row.size)}</span>
        </span>
        {#if resume}
          <span class="tcard-line cut">
            {t('start.torrent_resume', { name: resume.name, time: formatTime(Math.max(0, resume.dur - resume.pos)) })}
          </span>
        {/if}
        {#if update}<span class="tcard-line cut new" data-tip={t('start.torrent_update_tip', { title: update })} data-tip-below>{t('start.torrent_update')}</span>{/if}
      {/if}
    </span>
  </button>
  {#if done > 0}
    <span class="tcard-bar" style="left: {TORRENT_PICTURE}px"><span style="width: {done * 100}%"></span></span>
  {/if}
  <button
    class="card-more tcard-more"
    class:open
    aria-label={t('start.card_more', { name })}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={(e) => onMenu({ anchor: e.currentTarget }, e.detail === 0)}
  >
    <Glyph name="dots" />
  </button>
</div>

<style>
  .tcard {
    position: relative;
    flex: none;
    border-radius: var(--r2);
    background: var(--card);
    overflow: hidden;
  }

  :global(html[data-theme='minimal']) .tcard {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--line);
  }

  .tcard-open {
    display: flex;
    align-items: stretch;
    width: 100%;
    height: 100%;
    border-radius: var(--r2);
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }

  .tcard-open:hover:not(:disabled) {
    background: var(--hover);
  }

  .tcard-open:focus-visible {
    outline-offset: -2px;
  }

  /* From the older layout, or opened with the history off: the data is there and can be removed, and
     there is no magnet to reopen it with. Dimmed rather than hidden, it is on the disk either way. */
  .tcard-open:disabled {
    cursor: default;
    color: var(--fg3);
  }

  .tcard-poster {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    height: 100%;
    border-radius: var(--r2) 0 0 var(--r2);
    overflow: hidden;
    background: var(--card-hi);
    color: var(--fg3);
  }

  .tcard-poster img {
    grid-area: 1 / 1;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    opacity: 0;
  }

  .tcard-poster img.shown {
    opacity: 1;
  }

  /* Its width is written from its own shape, so nothing of it is cut and no engine's `contain` is
     relied on. */
  .tcard-poster img.upright {
    position: relative;
    justify-self: center;
  }

  /* Under an upright poster: its own colours, far out of focus and a little darker, so the poster
     reads as the thing in front. */
  .tcard-wash {
    position: absolute;
    inset: 0;
  }

  .tcard-dim {
    position: absolute;
    inset: 0;
    background: rgb(0 0 0 / 0.28);
  }

  /* Sized, not grown: a grown item keeps its width when its words change (KNOWN-ISSUES 56); and in the
     card's own px, not a share of it, which is kept when the card gets another width (60). */
  .tcard-text {
    flex: none;
    width: calc(var(--w) - var(--pic));
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    padding: 0 12px 2px;
  }

  .tcard-name {
    display: block;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    text-overflow: ellipsis;
    overflow-wrap: anywhere;
    max-width: calc(var(--w) - var(--pic) - 48px);
    margin-bottom: 2px;
    font-size: 13.5px;
    line-height: 18px;
    font-weight: 500;
  }

  .tcard-line {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(var(--w) - var(--pic) - 24px);
    overflow: hidden;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
    white-space: nowrap;
  }

  .tcard-line.cut {
    display: block;
    text-overflow: ellipsis;
  }

  /* The one line of the card in the accent: the thing on it worth acting on. */
  .tcard-line.new {
    color: var(--accent-text);
  }

  .tcard-line .tag {
    line-height: 16px;
  }

  .tcard-size {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Wraps: beside a 16:9 picture the words of some languages are longer than the line, and a status
     cut short says nothing. Two lines under a two-line name still fit the card. */
  .tcard-line.working {
    align-items: flex-start;
    color: var(--fg2);
    white-space: normal;
  }

  .tcard-line.working > span:last-child {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .tcard-spin {
    flex: none;
    width: 11px;
    height: 11px;
    border-radius: 50%;
    border: 1.5px solid var(--line-hi);
    border-top-color: var(--fg2);
    margin-top: 3px;
  }

  .tcard-bar {
    position: absolute;
    right: 0;
    bottom: 0;
    height: 3px;
    background: var(--fill);
    pointer-events: none;
  }

  .tcard-bar span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }

  .tcard-more {
    position: absolute;
    right: 6px;
    top: 6px;
  }

  .tcard.busy {
    opacity: 0.5;
    pointer-events: none;
  }
</style>
