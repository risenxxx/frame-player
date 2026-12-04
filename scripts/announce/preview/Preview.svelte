<script lang="ts">
  /// One announcement surface of version 1, drawn by the player's own
  /// components over a stand-in of its window — for the chat, before anything
  /// is signed. The window around them (title bar, start panel, a frame) is
  /// drawn here from TopBar's and OpenPanel's measurements; the announcement
  /// parts are the real ones.
  ///
  /// Query: `surface` = titlebar | titlebar-folded | start | toast | post,
  /// `lang` = en | ru | zh, `os` = mac | win, `id` = an entry (else the first
  /// that has the surface), `feed` = the feed's address.
  import { onMount } from 'svelte';
  import { announce, openPost } from '$lib/announce.svelte';
  import { readEntries, type Entry } from '$lib/announce/feed';
  import { foldAnnouncement } from '$lib/announce/fit';
  import { setLocale, t, type Locale } from '$lib/i18n.svelte';
  import PostDialog from '$lib/components/announce/PostDialog.svelte';
  import StartBadge from '$lib/components/announce/StartBadge.svelte';
  import TitlebarButton from '$lib/components/announce/TitlebarButton.svelte';
  import Toast from '$lib/components/announce/Toast.svelte';

  const q = new URLSearchParams(location.search);
  const surface = q.get('surface') ?? 'titlebar';
  const os = q.get('os') === 'win' ? 'win' : 'mac';
  const lang = (['en', 'ru', 'zh'].includes(q.get('lang') ?? '') ? q.get('lang') : 'en') as Locale;
  const feedUrl = new URL(q.get('feed') ?? './feed.json', location.href).href;
  const FILM_TITLES: Record<string, string> = {
    titlebar: 'Night Shift S01E04',
    'titlebar-folded': 'The Long Crossing: Director’s Cut, Restored Edition (2021) 2160p',
  };
  const film = FILM_TITLES[surface] ?? '';

  let entry = $state<Entry | null>(null);
  let problem = $state('');
  let ready = $state(false);

  // Title-bar arithmetic, as TopBar does it.
  let full = $state(0);
  let drawn = $state(0);
  let titleEl = $state<HTMLElement | null>(null);
  let chromeEl = $state<HTMLElement | null>(null);
  let brandEl = $state<HTMLElement | null>(null);
  let widths = $state({ window: 0, brand: 0, chrome: 0, title: 0 });

  onMount(async () => {
    setLocale(lang);
    try {
      const raw = await (await fetch(feedUrl)).json();
      const entries = readEntries(raw.entries ?? [], { base: feedUrl, devOrigin: location.origin }).sort((a, b) => b.priority - a.priority);
      announce.devOrigin = location.origin;
      const want = q.get('id');
      const has = (e: Entry) =>
        surface.startsWith('titlebar') ? !!e.show.titlebar : surface === 'start' ? !!e.show.start : surface === 'toast' ? true : true;
      entry = entries.find((e) => (want ? e.id === want : has(e))) ?? null;
      if (!entry) problem = `no entry for "${surface}"`;
      else if (surface === 'post') openPost(entry);
      else if (surface === 'toast') announce.toast = { entry, autoClose: entry.show.auto?.autoClose ?? 15, seq: 1 };
    } catch (e) {
      problem = String(e);
    }
    // Pictures come through the mocked host; give them a moment, then say so.
    setTimeout(() => {
      ready = true;
      document.body.dataset.ready = '1';
    }, 1200);
  });

  $effect(() => {
    const measure = () =>
      (widths = {
        window: innerWidth,
        brand: brandEl?.getBoundingClientRect().width ?? 0,
        chrome: chromeEl?.getBoundingClientRect().width ?? 0,
        title: titleEl?.scrollWidth ?? 0,
      });
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of [titleEl, chromeEl, brandEl]) if (el) ro.observe(el);
    return () => ro.disconnect();
  });

  const folded = $derived(foldAnnouncement({ ...widths, drawn, full, gap: 16 }));
  const side = $derived(Math.max(widths.brand, widths.chrome) + 16);
  const showFilm = $derived(surface.startsWith('titlebar') || surface === 'post');
</script>

{#snippet brand()}
  <span class="brand" bind:this={brandEl}>
    <svg viewBox="0 0 24 24"><path fill="none" stroke="#818cf8" stroke-width="2.4" stroke-linecap="round" d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7" /><path fill="#e8e8ec" stroke="#e8e8ec" stroke-width="1.6" stroke-linejoin="round" d="M10 9v6l5.4-3z" /></svg>
    <span>Frame Player</span>
  </span>
{/snippet}

<div class="win" class:film={showFilm} class:mac={os === 'mac'} data-surface={surface}>
  <div class="top">
    {#if os === 'mac'}
      <div class="lights"><i></i><i></i><i></i></div>
    {:else}
      <div class="left">{@render brand()}</div>
    {/if}
    {#if film}
      <div class="ttl"><span bind:this={titleEl} style="max-width: min(46vw, calc(100vw - {2 * side}px))">{film}</span></div>
    {/if}
    <div class="chrome" bind:this={chromeEl}>
      {#if entry && surface.startsWith('titlebar')}
        <TitlebarButton {entry} {folded} bind:fullWidth={full} bind:drawnWidth={drawn} onopen={() => {}} />
      {/if}
      <span class="upd">{t('bar.update', { version: '1.53.0' })}</span>
      {#if os === 'mac'}
        <span class="right">{@render brand()}</span>
      {:else}
        <span class="wb">—</span><span class="wb">▢</span><span class="wb">✕</span>
      {/if}
    </div>
  </div>

  {#if !showFilm}
    <div class="start">
      <div class="panel">
        {#if entry && surface === 'start'}
          <StartBadge {entry} onopen={() => {}} />
        {/if}
        <h1>Frame Player</h1>
        <p>{t('start.hint')}</p>
        <div class="acts"><span class="pri">{t('start.open')}</span><span class="out">{t('start.link')}</span></div>
      </div>
    </div>
  {/if}

  {#if announce.toast}
    <Toast shown={announce.toast} />
  {/if}
  {#if announce.post}
    <PostDialog shown={announce.post} />
  {/if}
  {#if problem}<p class="problem">{problem}</p>{/if}
  {#if ready}<i class="ready"></i>{/if}
</div>

<style>
  :global(html, body) {
    margin: 0;
    height: 100%;
    background: #101016;
    color: #e8e8ec;
    font-family: 'Rubik', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif;
  }

  .win {
    position: relative;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #101016;
  }

  .win.film {
    background: linear-gradient(160deg, #2c3a4a, #0e1418 55%, #3a2a22);
  }

  .top {
    position: absolute;
    inset: 0 0 auto;
    height: 48px;
    z-index: 5;
  }

  .film .top::before {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 76px;
    background: linear-gradient(rgba(0, 0, 0, 0.6), transparent);
  }

  .lights {
    position: absolute;
    left: 20px;
    top: 18px;
    display: flex;
    gap: 8px;
  }

  .lights i {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #ff5f57;
  }

  .lights i:nth-child(2) {
    background: #febc2e;
  }

  .lights i:nth-child(3) {
    background: #28c840;
  }

  .left {
    position: absolute;
    left: 18px;
    top: 0;
    height: 48px;
    display: flex;
    align-items: center;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }

  .right .brand {
    flex-direction: row-reverse;
    padding-right: 18px;
  }

  .brand svg {
    width: 18px;
    height: 18px;
  }

  .ttl {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 13px;
  }

  .ttl span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 8px 0;
  }

  .chrome {
    position: absolute;
    right: 0;
    top: 0;
    height: 48px;
    display: flex;
    align-items: center;
  }

  .upd {
    margin-right: 8px;
    background: #6366f1;
    color: #fff;
    border-radius: 999px;
    padding: 4px 12px;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }

  .wb {
    width: 48px;
    text-align: center;
    color: #d6d6de;
    font-size: 11px;
  }

  .start {
    position: absolute;
    inset: 48px 0 0;
    display: grid;
    place-items: center;
  }

  .panel {
    text-align: center;
    max-width: 520px;
    padding: 18px 0;
  }

  h1 {
    font-size: 42px;
    font-weight: 600;
    letter-spacing: 0.06em;
    margin: 0 0 8px;
  }

  .panel p {
    color: #9a9aa5;
    margin: 8px auto 20px;
    font-size: 15px;
  }

  .acts {
    display: flex;
    justify-content: center;
    gap: 16px;
  }

  .pri {
    background: #6366f1;
    border-radius: 8px;
    padding: 10px 22px;
    font-size: 15px;
  }

  .out {
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 8px;
    padding: 9px 20px;
    color: #d6d6de;
    font-size: 15px;
  }

  .problem {
    position: absolute;
    left: 20px;
    bottom: 20px;
    color: #f08a8a;
  }
</style>
