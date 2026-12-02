<script lang="ts">
  /// The home screen of one layout, small: drawn by the page at 1280x800 and scaled down, with the
  /// viewer's own recent videos and torrents where there are some, and sample films where there are
  /// none (the owner's choice: an empty home's grey places said nothing about the layout). The
  /// samples are invented titles over drawn landscapes, never real films. It takes no pointer and no key.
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
          <Still {item} />
          <span class="hp-cardname">{item.title ?? item.name}</span>
        {:else}
          <span class="hp-sample" style={palette(i)}>
            <span class="hp-sun"></span>
            <span class="hp-hill"></span>
            <span class="hp-seen" style="width: {SEEN[i] * 100}%"></span>
          </span>
          <span class="hp-cardname">{t(FILMS[i])}</span>
        {/if}
      </div>
    {/each}
  </div>
{/snippet}

{#snippet list()}
  <div class="hp-head"><span>{t('start.torrents')}</span></div>
  {#each torrents as row, i (i)}
    <div class="hp-row">
      <span class="hp-rowname">{row?.name ?? t(TORRENTS[i])}</span>
    </div>
  {/each}
{/snippet}

<div class="hp" style="width: {width}px; height: {Math.round(H * k)}px" aria-hidden="true">
  <div class="hp-home {layout}" style="width: {W}px; height: {H}px; transform: scale({k})">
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
    left: 0;
    top: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 120px 80px 60px;
    transform-origin: 0 0;
    color: var(--fg);
  }

  .hp-home.columns {
    flex-direction: row;
    align-items: stretch;
    padding: 60px 0 0;
  }

  .hp-side {
    flex: none;
    width: 460px;
    padding: 80px 48px 0;
    border-right: 1px solid var(--line);
  }

  .hp-main {
    flex: 1;
    min-width: 0;
    padding: 40px 48px 0;
  }

  .hp-name {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
  }

  .hp-name.left {
    align-items: flex-start;
  }

  .hp-title {
    font-size: 52px;
    font-weight: 700;
    line-height: 64px;
  }

  /* The name on one line in the column, as the home has it. */
  .hp-name.left .hp-title {
    font-size: 44px;
    white-space: nowrap;
  }

  .hp-hint {
    color: var(--fg2);
    font-size: 18px;
  }

  .hp-ways {
    display: flex;
    gap: 12px;
    margin-top: 10px;
  }

  .hp-name.left .hp-ways {
    flex-direction: column;
    align-self: stretch;
  }

  .hp-way {
    padding: 12px 26px;
    border: 1px solid var(--line-hi);
    border-radius: 10px;
    font-size: 18px;
    font-weight: 500;
    text-align: center;
  }

  .hp-way.first {
    border-color: transparent;
    background: var(--accent-rest);
    color: var(--on-accent);
  }

  .hp-body {
    align-self: stretch;
    margin-top: 70px;
  }

  .hp-body.bottom {
    margin-top: auto;
  }

  .hp-tabs {
    display: flex;
    gap: 22px;
    margin-bottom: 16px;
    color: var(--fg3);
    font-size: 18px;
    font-weight: 500;
  }

  .hp-tabs .on {
    color: var(--fg);
  }

  .hp-head {
    margin: 0 0 14px;
    font-size: 18px;
    font-weight: 600;
  }

  .hp-rail {
    display: flex;
    gap: 16px;
    margin-bottom: 30px;
  }

  .hp-card {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* A sample's picture: a sky, a sun and a hill, a palette per film (no gradient on ::before or
     ::after in the engine, KNOWN-ISSUES 55: real boxes). */
  .hp-sample {
    position: relative;
    display: block;
    overflow: hidden;
    aspect-ratio: 16 / 9;
    border-radius: 9px;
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
    height: 5px;
    background: var(--accent-bar);
  }


  .hp-cardname,
  .hp-rowname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 16px;
  }

  .hp-row {
    display: flex;
    align-items: center;
    height: 64px;
    margin-bottom: 10px;
    padding: 0 20px;
    border-radius: 12px;
    background: var(--card);
  }
</style>
