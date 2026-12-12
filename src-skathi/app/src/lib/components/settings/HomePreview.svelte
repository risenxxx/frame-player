<script lang="ts">
  /// The home screen of one layout, small: the 1280x800 home laid out at the picture's own size, with the
  /// viewer's own recent videos and torrents where there are some, and sample films where there are
  /// none (the owner's choice: an empty home's grey places said nothing about the layout). The
  /// samples are invented titles over drawn landscapes, never real films. It takes no pointer and no key.
  ///
  /// Not the home drawn at 1280x800 and scaled down: under `transform: scale(0.28)` a 1px border is a
  /// quarter of a pixel and the small boxes land between pixels, so on Windows they vanished or flickered
  /// with the pixel they fell on. Every length here is the home's own times the scale, rounded to whole
  /// device pixels and never under one (`px`), and the cards are given whole-pixel widths, so each edge is
  /// on a pixel at any display scale.
  import { APP_NAME } from '$lib/app-name';
  import { history } from '$lib/history.svelte';
  import type { HomeLayout } from '$lib/home-layout';
  import { t } from '$lib/i18n.svelte';
  import { opening } from '$lib/open.svelte';
  import Still from '$lib/components/start/Still.svelte';

  let { layout, width }: { layout: HomeLayout; width: number } = $props();

  const W = 1280;
  const H = 800;
  const k = $derived(width / W);
  const dpr = window.devicePixelRatio || 1;
  /// A length of the home in the picture's CSS pixels: whole device pixels, at least one.
  const px = (n: number) => Math.max(1, Math.round(n * k * dpr)) / dpr;
  /// The home's lengths (its own pixels), as CSS variables of the picture.
  const LENGTHS = {
    top: 120, side: 80, bottom: 60, 'center-side': 40, 'center-bottom': 24, 'col-top': 60, 'col-w': 460, 'col-pad-top': 80, 'col-pad': 48, 'main-top': 40,
    'name-gap': 14, 'title-h': 64, 'hint-h': 24, 'ways-gap': 12, 'ways-top': 10, 'way-y': 12, 'way-x': 26,
    'way-h': 24, 'way-r': 10, 'body-top': 70, 'tabs-gap': 22, 'tabs-below': 16, 'head-below': 14, 'head-h': 24,
    'rail-gap': 16, 'rail-below': 30, 'card-gap': 8, 'name-h': 22, 'pic-r': 9, seen: 3,
    'tor-h': 108, 'tor-pic': 192, 'tor-gap': 12, 'tor-x': 12, 'tor-r': 12, 'tor-bar': 3, hair: 1,
  } as const;
  /// Type sizes: not rounded, the rasterizer takes any size; their line boxes are lengths above.
  const FONTS = { title: 52, 'title-col': 44, text: 18, small: 16 } as const;
  /// The width the rails and the torrents share, as the layout has it.
  const room = $derived(
    layout === 'columns' ? width - px(460) - 2 * px(48) : width - 2 * px(layout === 'center' ? 40 : 80),
  );
  /// The cards of a rail, as many as it shows, in whole device pixels across the width they share.
  const cardW = $derived.by(() => {
    const count = layout === 'columns' ? 3 : 5;
    return Math.floor(((room - (count - 1) * px(16)) * dpr) / count) / dpr;
  });
  /// A torrent's card: two side by side, as on the home, each the home's 340 where that fits.
  const torW = $derived(Math.min(px(340), Math.floor(((room - px(12)) * dpr) / 2) / dpr));
  const vars = $derived(
    [
      ...Object.entries(LENGTHS).map(([name, n]) => `--hp-${name}: ${px(n)}px`),
      ...Object.entries(FONTS).map(([name, n]) => `--hp-f-${name}: ${(n * k).toFixed(3)}px`),
      `--hp-card-w: ${cardW}px`,
      `--hp-tor-w: ${torW}px`,
      `--hp-pic-h: ${Math.round(((cardW * 9) / 16) * dpr) / dpr}px`,
    ].join('; '),
  );

  /// Five cards' worth: the newest that are there, then samples.
  const cards = $derived.by(() => {
    const items = history.recent.filter((i) => !i.missing).slice(0, 5);
    return Array.from({ length: 5 }, (_, i) => items[i] ?? null);
  });
  const torrents = $derived(
    Array.from({ length: 3 }, (_, i) => opening.rows[i] ?? null),
  );
  const FILMS = ['prev.film_1', 'prev.film_2', 'prev.film_3', 'prev.film_4', 'prev.film_5'] as const;
  const TORRENTS = ['prev.torrent_1', 'prev.torrent_2', 'prev.torrent_3'] as const;
  /// How far each sample has been watched, and its picture's palette: sky, sun, hill.
  const SEEN = [0.62, 0.18, 0.85, 0.4, 0.27];
  const PALETTES = [
    ['#f7b267', '#f4845f', '#fff1d6', '#6b2d5c', '#3a1640'],
    ['#1d3557', '#457b9d', '#e6f1ff', '#14213d', '#0b1222'],
    ['#a8dadc', '#e9f5db', '#fffbe6', '#52796f', '#2f3e46'],
    ['#ffcad4', '#f4acb7', '#fff5f7', '#9d8189', '#5e4b56'],
    ['#0b132b', '#3a506b', '#f9e79f', '#1c2541', '#050a18'],
  ];
  const palette = (i: number) => {
    const [sky1, sky2, sun, hill1, hill2] = PALETTES[i];
    return `--sky1: ${sky1}; --sky2: ${sky2}; --sun: ${sun}; --hill1: ${hill1}; --hill2: ${hill2}`;
  };
  /// How far a sample has been watched, in whole device pixels of its card.
  const seen = (i: number, of = cardW) => Math.round(of * SEEN[i] * dpr) / dpr;
  const left = $derived(layout === 'columns');
</script>

{#snippet name()}
  <div class="hp-name" class:left>
    <div class="hp-title">{APP_NAME}</div>
    <div class="hp-hint">{t('start.hint')}</div>
    <div class="hp-ways">
      <span class="hp-way first">{t('start.open')}</span>
      <span class="hp-way">{t('start.link')}</span>
      <span class="hp-way">{t('start.catalog')}</span>
    </div>
  </div>
{/snippet}

{#snippet rail(count: number)}
  <div class="hp-head"><span>{t('start.recent')}</span></div>
  <div class="hp-rail">
    {#each cards.slice(0, count) as item, i (i)}
      <div class="hp-card">
        {#if item}
          <span class="hp-still"><Still {item} /></span>
          <span class="hp-cardname">{item.title ?? item.name}</span>
        {:else}
          <span class="hp-sample" style={palette(i)}>
            <span class="hp-sun"></span>
            <span class="hp-hill"></span>
            <span class="hp-seen" style="width: {seen(i)}px"></span>
          </span>
          <span class="hp-cardname">{t(FILMS[i])}</span>
        {/if}
      </div>
    {/each}
  </div>
{/snippet}

{#snippet list()}
  <div class="hp-head"><span>{t('start.torrents')}</span></div>
  <div class="hp-tgrid">
    {#each torrents as row, i (i)}
      <div class="hp-tor">
        {#if row}
          <span class="hp-tpic"></span>
        {:else}
          <span class="hp-tpic hp-sample" style={palette(i)}><span class="hp-sun"></span><span class="hp-hill"></span></span>
        {/if}
        <span class="hp-rowname">{row?.name ?? t(TORRENTS[i])}</span>
        {#if !row}<span class="hp-tbar" style="width: {seen(i, torW - px(192))}px"></span>{/if}
      </div>
    {/each}
  </div>
{/snippet}

<div class="hp" style="width: {width}px; height: {px(H)}px; {vars}" aria-hidden="true">
  <div class="hp-home {layout}">
    {#if layout === 'columns'}
      <div class="hp-side">{@render name()}</div>
      <div class="hp-main">
        {@render rail(3)}
        {@render list()}
      </div>
    {:else if layout === 'classic'}
      {@render name()}
      <div class="hp-body">
        {@render rail(5)}
        {@render list()}
      </div>
    {:else}
      {@render name()}
      <div class="hp-body bottom">
        <div class="hp-tabs"><span class="on">{t('start.recent')}</span><span>{t('start.torrents')}</span></div>
        {@render rail(5)}
      </div>
    {/if}
  </div>
</div>

<style>
  .hp {
    position: relative;
    overflow: hidden;
    border-radius: 6px;
    background: var(--base);
    pointer-events: none;
  }

  .hp-home {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: var(--hp-top) var(--hp-side) var(--hp-bottom);
    color: var(--fg);
  }

  .hp-home.center {
    padding: var(--hp-top) var(--hp-center-side) var(--hp-center-bottom);
  }

  .hp-home.columns {
    flex-direction: row;
    align-items: stretch;
    padding: var(--hp-col-top) 0 0;
  }

  .hp-side {
    flex: none;
    width: var(--hp-col-w);
    padding: var(--hp-col-pad-top) var(--hp-col-pad) 0;
    border-right: var(--hp-hair) solid var(--line);
  }

  .hp-main {
    flex: 1;
    min-width: 0;
    padding: var(--hp-main-top) var(--hp-col-pad) 0;
  }

  .hp-name {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--hp-name-gap);
  }

  .hp-name.left {
    align-items: flex-start;
  }

  .hp-title {
    font-size: var(--hp-f-title);
    font-weight: 700;
    line-height: var(--hp-title-h);
  }

  /* The name on one line in the column, as the home has it. */
  .hp-name.left .hp-title {
    font-size: var(--hp-f-title-col);
    white-space: nowrap;
  }

  .hp-hint {
    color: var(--fg2);
    font-size: var(--hp-f-text);
    line-height: var(--hp-hint-h);
  }

  .hp-ways {
    display: flex;
    gap: var(--hp-ways-gap);
    margin-top: var(--hp-ways-top);
  }

  .hp-name.left .hp-ways {
    flex-direction: column;
    align-self: stretch;
  }

  .hp-way {
    padding: var(--hp-way-y) var(--hp-way-x);
    border: var(--hp-hair) solid var(--line-hi);
    border-radius: var(--hp-way-r);
    font-size: var(--hp-f-text);
    font-weight: 500;
    line-height: var(--hp-way-h);
    text-align: center;
  }

  .hp-way.first {
    border-color: transparent;
    background: var(--accent-rest);
    color: var(--on-accent);
  }

  .hp-body {
    align-self: stretch;
    margin-top: var(--hp-body-top);
  }

  .hp-body.bottom {
    margin-top: auto;
  }

  .hp-tabs {
    display: flex;
    gap: var(--hp-tabs-gap);
    margin-bottom: var(--hp-tabs-below);
    color: var(--fg3);
    font-size: var(--hp-f-text);
    font-weight: 500;
    line-height: var(--hp-head-h);
  }

  .hp-tabs .on {
    color: var(--fg);
  }

  .hp-head {
    margin: 0 0 var(--hp-head-below);
    font-size: var(--hp-f-text);
    font-weight: 600;
    line-height: var(--hp-head-h);
  }

  .hp-rail {
    display: flex;
    gap: var(--hp-rail-gap);
    margin-bottom: var(--hp-rail-below);
  }

  .hp-card {
    flex: none;
    width: var(--hp-card-w);
    display: flex;
    flex-direction: column;
    gap: var(--hp-card-gap);
  }

  .hp-still {
    display: block;
    height: var(--hp-pic-h);
    overflow: hidden;
    border-radius: var(--hp-pic-r);
  }

  /* A sample's picture: a sky, a sun and a hill, a palette per film (no gradient on ::before or
     ::after in the engine, KNOWN-ISSUES 55: real boxes). */
  .hp-sample {
    position: relative;
    display: block;
    overflow: hidden;
    height: var(--hp-pic-h);
    border-radius: var(--hp-pic-r);
    background: linear-gradient(180deg, var(--sky1), var(--sky2));
  }

  .hp-sun {
    position: absolute;
    left: 62%;
    top: 22%;
    width: 18%;
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--sun);
  }

  .hp-hill {
    position: absolute;
    left: -20%;
    right: -20%;
    top: 58%;
    height: 90%;
    border-radius: 50%;
    background: linear-gradient(180deg, var(--hill1), var(--hill2));
  }

  .hp-seen {
    position: absolute;
    left: 0;
    bottom: 0;
    height: var(--hp-seen);
    background: var(--accent-bar);
  }

  .hp-cardname,
  .hp-rowname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--hp-f-small);
    line-height: var(--hp-name-h);
  }

  /* The torrents as the home has them: cards two to a row, a 16:9 picture at the card's height. */
  .hp-tgrid {
    display: flex;
    flex-wrap: wrap;
    gap: var(--hp-tor-gap);
  }

  .hp-tor {
    position: relative;
    display: flex;
    align-items: center;
    width: var(--hp-tor-w);
    height: var(--hp-tor-h);
    overflow: hidden;
    border-radius: var(--hp-tor-r);
    background: var(--card);
  }

  .hp-tpic {
    flex: none;
    width: var(--hp-tor-pic);
    height: 100%;
    border-radius: 0;
  }

  .hp-tpic:not(.hp-sample) {
    background: var(--card-hi);
  }

  .hp-tor .hp-rowname {
    min-width: 0;
    padding: 0 var(--hp-tor-x);
  }

  .hp-tbar {
    position: absolute;
    left: var(--hp-tor-pic);
    bottom: 0;
    height: var(--hp-tor-bar);
    background: var(--accent-bar);
  }
</style>
