<script lang="ts">
  /// The settings dialog: everything the player lets you change, plus the
  /// hotkey editor.
  ///
  /// This file is the shell — the menu of sections on the left, the search over
  /// every row of every section, the page's head, and what has to live as long
  /// as the sheet does; each section is its own component under `settings/`,
  /// mounted only while it is showing. What the sections and their rows are is
  /// `$lib/settings/sections.ts`. All of the state lives in the dialog — the
  /// mirrored mpv.conf values (`MpvSettings`, one per opening), the HDR readout,
  /// the audio device list, the language picker and the key recorder — because
  /// none of it means anything while the dialog is shut. Mounting is opening:
  /// the caller renders this only while the sheet is up, so reading the current
  /// values, polling the display and tearing the key recorder down are all just
  /// this component's lifecycle.
  ///
  /// One deliberate behavior change came with that. The display's HDR state
  /// used to be polled every three seconds for the whole life of the app; it is
  /// only ever shown here, so the timer now runs only while the dialog is open.
  import { tick, untrack } from 'svelte';
  import { webviewVersion as webviewVersionHost } from '$host/app';
  import { userMpvConf } from '$host/mpv';
  import { getVersion } from '$host/app';
  import { getProperty } from '$host/mpv';

  import Dialog from '$lib/components/Dialog.svelte';
  import GeneralTab from '$lib/components/settings/GeneralTab.svelte';
  import LookTab from '$lib/components/settings/LookTab.svelte';
  import VideoTab from '$lib/components/settings/VideoTab.svelte';
  import PlaybackTab from '$lib/components/settings/PlaybackTab.svelte';
  import AudioTab from '$lib/components/settings/AudioTab.svelte';
  import SubsTab from '$lib/components/settings/SubsTab.svelte';
  import TorrentsTab from '$lib/components/settings/TorrentsTab.svelte';
  import TvTab from '$lib/components/settings/TvTab.svelte';
  import KeysTab from '$lib/components/settings/KeysTab.svelte';
  import HistoryTab from '$lib/components/settings/HistoryTab.svelte';
  import AboutTab from '$lib/components/settings/AboutTab.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import { GEAR } from '$lib/components/start/Glyph.svelte';
  import ConfFoot from '$lib/components/settings/ConfFoot.svelte';
  import { MpvSettings } from '$lib/settings/mpv-settings.svelte';
  import { mark, markRow } from '$lib/settings/mark.svelte';
  import {
    ROWS,
    SECTIONS,
    SECTION_GROUPS,
    SECTION_LABEL,
    rowTexts,
    searchRows,
    type Need,
    type SectionId,
  } from '$lib/settings/sections';
  import { t } from '$lib/i18n.svelte';
  import { ACTIONS, actionLabel, actionMatches, chordLabel, chordsOf, type ActionId } from '$lib/keys.svelte';
  import { appearance } from '$lib/appearance.svelte';
  import { catalog } from '$lib/catalog.svelte';
  import { onboardingOffered } from '$lib/onboarding.svelte';
  import { IS_MAC } from '$lib/platform';
  import { portable } from '$lib/portable.svelte';
  import { windowTransition } from '$lib/window-transition';
  import { player } from '$lib/player.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { SHEET_INSET } from '$lib/settings-place';
  import { settingsAt, takeCarried } from '$lib/settings-place.svelte';
  import { torrentPrefs, type Encryption, type Route } from '$lib/torrent.svelte';
  import { showOsd } from '$lib/osd.svelte';

  interface Props {
    onclose: () => void;
    /// Page-owned because they act on the player and the torrent session, not
    /// on a setting: one stops the session and rebuilds it, the other deletes
    /// data off the disk.
    onToggleSeeding: () => void;
    onTogglePortForward: () => void;
    onSetProxy: (url: string) => void;
    onSetEncryption: (mode: Encryption) => void;
    onSetRoute: (route: Route) => void;
    onClearTorrentCache: () => void;
    /// Raises the third-party notices, which are a layer above this sheet. A
    /// callback rather than reaching for `overlays`: no component in this
    /// project opens a dialog by itself — the page owns the surface stack.
    onLicenses: () => void;
    /// Raises the issue report, a layer above this sheet like the notices.
    onReport: () => void;
    /// Starts onboarding again: the page closes this sheet and what is playing.
    /// The setup over the player; with `import`, its import step alone.
    onOnboarding: (only?: 'import') => void;
    /// The section to open on, when the viewer was sent here for one setting.
    initialTab?: string | null;
  }

  let {
    onclose,
    onToggleSeeding,
    onTogglePortForward,
    onSetProxy,
    onSetEncryption,
    onSetRoute,
    onClearTorrentCache,
    onLicenses,
    onReport,
    onOnboarding,
    initialTab = null,
  }: Props =
    $props();

  /// The mpv-backed settings of this opening — see the module for why it is
  /// one per dialog rather than a store.
  const mpv = new MpvSettings();

  /// The decoder mpv actually picked (`hwdec-current`), shown in the settings:
  /// exact-seek speed depends on it — on 4K60 the difference between hardware
  /// and software decoding is plainly visible, and a silent fallback to
  /// software was previously impossible to notice.
  let hwdecCurrent = $state<string | null>(null);
  /// The Skathi that draws this sheet (the host's `runtime.version`). The name
  /// is version 1's, whose sheet is drawn by WebView2 or WebKit.
  let webviewVersion = $state<string | null>(null);
  let appVersion = $state<string | null>(null);

  /// Which section is showing. Topical rather than split by who owns the
  /// value — the ownership boundary is still real (only some of these end up in
  /// mpv.conf) but it is a poor map for someone looking for "subtitle size".
  /// What the boundary still owns is the footer, which names mpv's settings.
  // Read once, on the way in: the section is the viewer's from then on.
  let section = $state<SectionId>(SECTIONS.find((id) => id === initialTab) ?? 'general');

  $effect(() => {
    settingsAt.section = section;
  });

  // See `settingsOnKeys`: Escape on the shortcuts page is the recorder's.
  $effect(() => {
    overlays.settingsOnKeys = section === 'keys' && !query.trim();
    return () => {
      overlays.settingsOnKeys = false;
    };
  });

  /// A request to open made while the settings are open (`openSettings` counts
  /// it) leads to the section it names.
  let answered = settingsAt.asked;
  $effect(() => {
    if (settingsAt.asked === answered) return;
    answered = settingsAt.asked;
    const id = SECTIONS.find((s) => s === overlays.settingsTab);
    if (id) untrack(() => open(id));
  });

  let pageEl = $state<HTMLDivElement | undefined>();
  let navEl = $state<HTMLDivElement | undefined>();
  let searchEl = $state<HTMLInputElement | undefined>();

  /// Arriving at a section is arriving at its top, and at a page rather than
  /// at what was being searched for.
  function open(id: SectionId) {
    section = id;
    query = '';
    pageEl?.scrollTo({ top: 0 });
  }

  // ---- The search ----
  /// What the settings showed in their window, when they have just left it for the sheet (a new
  /// dialog: `SettingsHost`): the search and the page's scroll come with the section.
  const carried = takeCarried('query', 'scroll');
  let query = $state(carried?.query ?? '');
  let scrollBack = carried?.scroll ?? 0;
  // This opening's own position: the mirror outlives a dialog, and one closed while scrolled would
  // otherwise hand its place to the next one's move into the sheet.
  settingsAt.shows.scroll = scrollBack;

  $effect(() => {
    settingsAt.shows.query = query;
  });

  $effect(() => {
    const page = pageEl;
    if (!page) return;
    if (scrollBack) {
      // After the first layout, when the page has its height.
      const at = scrollBack;
      scrollBack = 0;
      requestAnimationFrame(() => (page.scrollTop = at));
    }
    const onscroll = () => (settingsAt.shows.scroll = page.scrollTop);
    page.addEventListener('scroll', onscroll, { passive: true });
    return () => page.removeEventListener('scroll', onscroll);
  });

  function has(need: Need): boolean {
    switch (need) {
      case 'mac':
        return IS_MAC;
      case 'win':
        return !IS_MAC;
      case 'space':
        return !!windowTransition.fsSpace;
      case 'panel':
        return appearance.caps.panel;
      case 'onboarding':
        return onboardingOffered();
      case 'catalog':
        return catalog.enabled;
      case 'handler':
        return portable.active;
    }
  }

  const index = $derived(rowTexts(ROWS, (key) => t(key), has));
  const hits = $derived(searchRows(index, query));
  const keyHits = $derived(query.trim() ? ACTIONS.filter((a) => actionMatches(a.id, query)) : []);

  /// Leads to a row: opens its page, brings the row to the middle of what is
  /// in view and marks it.
  async function goTo(id: SectionId, row: string) {
    open(id);
    await tick();
    const page = pageEl;
    const el = page?.querySelector<HTMLElement>(`[data-set="${row}"]`);
    if (!page || !el) return;
    const box = page.getBoundingClientRect();
    const at = el.getBoundingClientRect();
    page.scrollTo({ top: page.scrollTop + at.top - box.top - Math.max(0, (box.height - at.height) / 2) });
    markRow(row);
    // The keyboard goes where the eye went: to the row, so that Tab reaches its
    // control next. Not to the control itself: the Enter that led here may
    // repeat, and the row may be the one that erases the history.
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  }

  $effect(() => () => {
    mark.id = null;
  });

  /// Enter opens the best answer, an arrow goes down into the list, Escape
  /// clears the field before it closes the sheet.
  function onSearchKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (hits[0]) void goTo(hits[0].def.section, hits[0].def.id);
      else if (keyHits[0]) void goTo('keys', `key:${keyHits[0].id}`);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      pageEl?.querySelector<HTMLElement>('.hit')?.focus();
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      query = '';
    }
  }

  /// Up and down through a list of buttons, with the way back to the field.
  function walk(e: KeyboardEvent, box: HTMLElement | undefined, selector: string): HTMLElement | null {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step || !box) return null;
    const list = [...box.querySelectorAll<HTMLElement>(selector)];
    const at = list.findIndex((el) => el === document.activeElement);
    if (at < 0) return null;
    e.preventDefault();
    e.stopPropagation();
    const next = list[at + step] ?? null;
    next?.focus();
    return next;
  }

  function onHitKey(e: KeyboardEvent) {
    const first = pageEl?.querySelector('.hit') === document.activeElement;
    if (!walk(e, pageEl, '.hit') && e.key === 'ArrowUp' && first) searchEl?.focus();
  }

  // ---- The frame ----
  /// Under this width of the window the menu is icons alone and the search
  /// field moves into the page's head.
  const NARROW = 780;
  let windowW = $state(window.innerWidth);
  /// The settings are in a window of their own (`settings-place.ts`): the
  /// width that decides the layout is that window's, the control bar is not
  /// under them, and the film is beside them and not behind.
  const apart = $derived(overlays.settingsApart);
  /// `NARROW` is a width of the player's window, whose sheet is that less the
  /// backdrop's two margins; a window of the settings' own is all sheet.
  const frameW = $derived(apart && settingsAt.width ? settingsAt.width + 2 * SHEET_INSET.side : windowW);
  const narrow = $derived(frameW < NARROW);

  /// The sheet takes the window down to the backdrop's own margin, and the
  /// control bar is away while it is up (`chrome.oscAway`): the backdrop
  /// covers the bar anyway, so a sheet stood over it only lost height to a
  /// strip of bar nobody could press. The sheet's box is the same whether the
  /// bar was shown or hidden when it opened, and a setting that changes the
  /// bar's layout (a face, a theme, a bar style) neither moves the sheet nor
  /// brings the bar up behind it. Not in a window of their own: the player's
  /// bar is the player's there.
  $effect(() => {
    chrome.oscAway = !apart;
    return () => {
      chrome.oscAway = false;
    };
  });

  /// The picture slider being dragged, which turns the sheet see-through (see
  /// `peek` on Dialog). The control bar is kept away from the first touch until
  /// the sheet closes, as in the context menu.
  ///
  /// Not in a window of their own: the film is beside the settings there, and
  /// a sheet that cleared would show their window's plate and nothing else.
  /// The tabs' own half of it (a card that keeps one row) is not started
  /// either: `peekFor` hands them a value that never says "dragging".
  let peeking = $state<string | null>(null);
  const peekFor = {
    get: () => (apart ? null : peeking),
    set: (key: string | null) => {
      if (!apart) peeking = key;
    },
  };

  $effect(() => () => {
    chrome.tuning = false;
  });
  // ---- Held for the tabs ----
  // A tab is unmounted when another one is shown, and these were the dialog's
  // own state before the tabs were split out — so they stay the dialog's, and
  // a visit to another tab and back finds them as it left them. What each one
  // is, is written on the tab's prop.
  let proxyVal = $state(torrentPrefs.proxy);
  let torrentDir = $state<string | null>(null);
  let torrentDirDefault = $state(true);
  let castCacheBytes = $state<number | null>(null);
  let keyNote = $state<{ id: ActionId; text: string } | null>(null);

  // Popup elements: measured after render (before paint) to clamp to the window

  async function loadSettings() {
    void mpv.loadAudioDevices();
    try {
      const conf = await userMpvConf();
      player.mpvConfPath = conf.path;
      const map: Record<string, string | null> = {};
      for (const s of mpv.SETTINGS) map[s.key] = null;
      for (const [k, v] of conf.options) if (k in map) map[k] = v;
      mpv.settingsValues = map;
      void mpv.refreshHdrStatus();
      void webviewVersionHost()
        .then((v) => (webviewVersion = v))
        .catch(() => {});
      void getVersion()
        .then((v) => (appVersion = v))
        .catch(() => {});
      hwdecCurrent = player.hasFile
        ? ((await getProperty('hwdec-current', 'string').catch(() => null)) ?? null)
        : null;
    } catch (e) {
      // The sheet is already on screen — mounting is what opened it — so a
      // failure here has to take it away again. Before the split this simply
      // declined to set `settingsOpen`, which had the same effect.
      showOsd(t('osd.settings_failed'));
      console.warn('reading the settings failed:', e);
      onclose();
    }
  }

  /// Read the current values once, and keep the display's HDR state fresh while
  /// the sheet is up: it reacts to the Windows HDR toggle and to the window
  /// moving to another monitor, and on macOS the EDR headroom genuinely
  /// fluctuates. The call is microseconds.
  $effect(() => {
    void loadSettings();
    const timer = setInterval(() => void mpv.refreshHdrStatus(), 3000);
    return () => clearInterval(timer);
  });

  /// The key recorder's rule (see KeysTab) for the language search, and for the
  /// same reason: a panel left open belongs to the tab that opened it. Reopening the dialog onto a
  /// half-typed query would also be a state nobody asked for.
  $effect(() => {
    void section;
    return () => {
      mpv.langPickerFor = null;
      mpv.langQuery = '';
    };
  });
</script>

<svelte:window bind:innerWidth={windowW} />

{#snippet icon(id: SectionId)}
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if id === 'general'}
      <path d={GEAR} />
    {:else if id === 'look'}
      <path d="M3.5 5h17v14h-17zM6.5 15.5h11" /><circle cx="8.5" cy="10" r="1.6" />
    {:else if id === 'playback'}
      <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />
    {:else if id === 'video'}
      <path d="M3.5 4.5h17v15h-17zM8 4.5v15M16 4.5v15M3.5 9.5H8M3.5 14.5H8M16 9.5h4.5M16 14.5h4.5" />
    {:else if id === 'audio'}
      <path d="M4 9.5v5h3.5l5 4.5V5l-5 4.5zM16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />
    {:else if id === 'subs'}
      <path d="M3 5h18v14H3zM6.5 14.5h6M15 14.5h2.5M6.5 11h2.5M11.5 11h6" />
    {:else if id === 'torrents'}
      <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />
    {:else if id === 'tv'}
      <path d="M3 5h18v12H3zM8 20.5h8" />
    {:else if id === 'keys'}
      <path d="M3 6.5h18v11H3zM6.5 10h.1M10 10h.1M13.5 10h.1M17 10h.1M8 14h8" />
    {:else if id === 'history'}
      <path d="M4 4l16 16M9.5 5.8c.8-.2 1.6-.3 2.5-.3 6 0 9.5 6.5 9.5 6.5s-1.2 2.2-3.3 4M6.3 7.7C3.8 9.4 2.5 12 2.5 12S6 18.5 12 18.5c1.3 0 2.5-.3 3.6-.8" />
    {:else}
      <circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.2" />
    {/if}
  </svg>
{/snippet}

{#snippet search()}
  <div class="set-search">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" />
    </svg>
    <input
      type="text"
      spellcheck="false"
      autocapitalize="off"
      autocorrect="off"
      placeholder={t('set.search')}
      aria-label={t('set.search_label')}
      bind:this={searchEl}
      bind:value={query}
      onkeydown={onSearchKey}
    />
    {#if query}
      <button class="set-search-x" aria-label={t('set.search_clear')} onclick={() => { query = ''; searchEl?.focus(); }}>
        <svg viewBox="0 0 10 10" aria-hidden="true"><path stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6" /></svg>
      </button>
    {/if}
  </div>
{/snippet}

<Dialog title={t('set.title')} variant="split" peek={!!peeking} {onclose}>
  <div class="set-nav" class:icons={narrow}>
    {#if !narrow}{@render search()}{/if}
    <!-- The menu's keys are the arrows, and an arrow opens the section it lands
         on: the page beside it is the answer to "what is in there". -->
    <div
      class="set-menu"
      role="tablist"
      tabindex="-1"
      aria-orientation="vertical"
      bind:this={navEl}
      onkeydown={(e) => walk(e, navEl, '.set-tab')?.click()}
    >
      {#each SECTION_GROUPS as group (group.label)}
        <div class="set-menu-title">{t(group.label)}</div>
        {#each group.sections as id (id)}
          {@const on = section === id && !query.trim()}
          <button
            class="set-tab"
            class:on
            role="tab"
            aria-selected={on}
            aria-label={t(SECTION_LABEL[id])}
            data-tip={narrow ? t(SECTION_LABEL[id]) : undefined}
            tabindex={section === id ? 0 : -1}
            onclick={() => open(id)}
          >
            {@render icon(id)}
            <span class="set-tab-name">{t(SECTION_LABEL[id])}</span>
          </button>
        {/each}
      {/each}
    </div>
  </div>

  <div class="set-page peek-keep" class:peeking={!!peeking}>
    <div class="set-head">
      <h2 class="set-title">{t(query.trim() ? 'set.search_title' : SECTION_LABEL[section])}</h2>
      {#if narrow}{@render search()}{/if}
      <button class="set-close" data-tip={t('set.close')} aria-label={t('bar.close')} onclick={onclose}>
        <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </div>
    <div class="set-body scrollable" role="tabpanel" tabindex="-1" bind:this={pageEl} onkeydown={onHitKey}>
      {#if query.trim()}
        {#if !hits.length && !keyHits.length}
          <div class="settings-foot">{t('set.search_none', { query: query.trim() })}</div>
        {:else}
          <div class="settings-foot hits-count" aria-live="polite">
            {t('set.search_found', { n: hits.length + keyHits.length })}
          </div>
        {/if}
        {#if hits.length}
          <div class="set-panel">
            {#each hits as hit (hit.def.id)}
              <button class="hit" onclick={() => void goTo(hit.def.section, hit.def.id)}>
                <span class="hit-icon">{@render icon(hit.def.section)}</span>
                <span class="hit-text">
                  <span class="hit-name">{hit.label}</span>
                  <span class="hit-where">{t('set.search_crumb', { tab: hit.section, group: hit.group })}</span>
                </span>
              </button>
            {/each}
          </div>
        {/if}
        {#if keyHits.length}
          <div class="set-group">{t('set.search_in_keys')}</div>
          <div class="set-panel">
            {#each keyHits as action (action.id)}
              <button class="hit" onclick={() => void goTo('keys', `key:${action.id}`)}>
                <span class="hit-icon">{@render icon('keys')}</span>
                <span class="hit-text">
                  <span class="hit-name">{actionLabel(action.id)}</span>
                  <span class="hit-where">{t('set.search_crumb', { tab: t('set.tab_keys'), group: t(`kgroup.${action.group}`) })}</span>
                </span>
                {#each chordsOf(action.id) as chord (chord)}
                  <span class="hit-key">{chordLabel(chord)}</span>
                {/each}
              </button>
            {/each}
          </div>
        {/if}
      {:else if section === 'general'}
        <GeneralTab onImport={() => onOnboarding('import')} />
      {:else if section === 'look'}
        <LookTab onOnboarding={() => onOnboarding()} />
      {:else if section === 'torrents'}
        <TorrentsTab
          {onToggleSeeding}
          {onTogglePortForward}
          {onSetProxy}
          {onSetEncryption}
          {onSetRoute}
          {onClearTorrentCache}
          bind:proxyVal={proxyVal}
          bind:torrentDir={torrentDir}
          bind:torrentDirDefault={torrentDirDefault}
        />
      {:else if section === 'tv'}
        <TvTab bind:castCacheBytes={castCacheBytes} />
      {:else if section === 'playback'}
        <PlaybackTab />
      {:else if section === 'keys'}
        <KeysTab bind:keyNote={keyNote} />
      {:else if section === 'history'}
        <HistoryTab />
      {:else if section === 'about'}
        <AboutTab {onLicenses} {onReport} {appVersion} {webviewVersion} />
      {:else}
        {#if section === 'video'}
          <VideoTab {mpv} {hwdecCurrent} bind:peeking={peekFor.get, peekFor.set} />
        {:else if section === 'audio'}
          <AudioTab {mpv} />
        {:else}
          <SubsTab {mpv} bind:peeking={peekFor.get, peekFor.set} />
        {/if}
        <ConfFoot />
      {/if}
      <ScrollFade />
    </div>
  </div>
</Dialog>

<style>
  .set-nav {
    flex: none;
    width: 216px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 14px 10px 0;
    border-right: 1px solid var(--line);
    background: rgba(255, 255, 255, 0.025);
  }

  .set-search {
    flex: none;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 34px;
    padding: 0 4px 0 11px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    color: var(--fg3);
  }

  .set-search:focus-within {
    border-color: var(--accent-hi);
  }

  .set-search > svg {
    flex: none;
    width: 16px;
    height: 16px;
  }

  .set-search input {
    flex: 1;
    min-width: 0;
    height: 24px;
    color: var(--fg);
    font-size: 14px;
  }

  .set-search input:focus-visible {
    outline: none;
  }

  /* 4px from the field's inner edge above, below and at the right (32 inside the border, 24 high,
     the field's right padding 4), and its corner the field's less that inset and the border. */
  .set-search-x {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: calc(var(--r1) - 5px);
    color: var(--fg3);
    cursor: pointer;
  }

  .set-search-x:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .set-search-x svg {
    width: 9px;
    height: 9px;
  }

  .set-menu {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 2px 0 10px;
  }

  .set-menu-title {
    padding: 9px 11px 3px;
    color: var(--fg3);
    font-size: 12.5px;
    font-weight: 500;
    line-height: 16px;
  }

  /* 2px between two rows, so a row under the pointer stands apart from the chosen one beside it
     (beta.67: they touched); the pitch is the old 30px, so the menu is as tall as before. */
  .set-tab {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    height: 28px;
    padding: 0 11px;
    border-radius: calc(var(--r2) - 5px);
    color: var(--fg2);
    font-size: 13.5px;
    text-align: left;
    cursor: pointer;
  }

  .set-tab + .set-tab {
    margin-top: 2px;
  }

  .set-tab:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .set-tab.on {
    background: var(--fill);
    color: var(--fg);
    font-weight: 500;
  }

  .set-tab:focus-visible {
    outline-offset: -2px;
  }

  .set-tab svg {
    flex: none;
    width: 16px;
    height: 16px;
  }

  .set-tab-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* A low window: the groups are told apart by a line and the whole menu is
     still in view without scrolling. 640, the sheet down to the window's own
     margin (it was 690 while the sheet stood over the control bar, 110px
     less of it; `setwin:audit` measures it). */
  @media (max-height: 640px) {
    .set-menu-title {
      height: 1px;
      padding: 0;
      margin: 6px 11px;
      overflow: hidden;
      background: var(--line);
      color: transparent;
      font-size: 1px;
      line-height: 1px;
    }

    .set-menu-title:first-child {
      visibility: hidden;
      margin: 0 11px 4px;
    }

    .set-tab {
      height: 26px;
    }
  }

  /* Icons alone, with the names as tooltips. */
  .set-nav.icons {
    width: 52px;
    padding: 10px 8px 0;
  }

  .set-nav.icons .set-tab {
    justify-content: center;
    padding: 0;
  }

  .set-nav.icons .set-tab-name,
  .set-nav.icons .set-menu-title {
    display: none;
  }

  .set-page {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .set-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 14px 10px 22px;
  }

  .set-title {
    flex: 1 0 auto;
    max-width: 100%;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 20px;
    font-weight: 600;
    line-height: 26px;
  }

  .set-head .set-search {
    flex: 0 1 190px;
    min-width: 100px;
  }

  .set-close {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--r1);
    color: var(--fg2);
    cursor: pointer;
  }

  .set-close svg {
    width: 10px;
    height: 10px;
  }

  .set-close:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .set-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 22px 18px;
  }

  .hits-count {
    margin: 0 2px 8px;
  }

  .hit {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--r1);
    text-align: left;
    cursor: pointer;
  }

  .hit::before {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    top: 0;
    height: 1px;
    background: var(--line);
  }

  .hit:first-child::before {
    display: none;
  }

  .hit:hover {
    background: var(--hover);
  }

  .hit:focus-visible {
    outline-offset: -2px;
  }

  .hit-icon {
    flex: none;
    color: var(--fg3);
  }

  .hit-icon svg {
    display: block;
    width: 16px;
    height: 16px;
  }

  .hit-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .hit-name {
    color: var(--fg);
    font-size: 14px;
    line-height: 19px;
  }

  .hit-where {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  .hit-key {
    flex: none;
    padding: 0 7px;
    border: 1px solid var(--line-hi);
    border-radius: 6px;
    color: var(--fg2);
    font-size: 12.5px;
    line-height: 20px;
    white-space: nowrap;
  }

  /* See-through while a slider is dragged: the page stays (Dialog's `peek`) and
     keeps of itself only the card the slider is in. */
  .set-body > :global(*),
  .set-head {
    transition: opacity 0.15s ease;
  }

  .set-page.peeking .set-head,
  .set-page.peeking .set-body > :global(:not(.peek-keep)) {
    opacity: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .set-body > :global(*),
    .set-head {
      transition: none;
    }
  }
</style>
