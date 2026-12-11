<script lang="ts">
  /// The catalog: a grid of titles, and one title's releases.
  ///
  /// Two views in one sheet rather than two dialogs, because they are one
  /// errand — you are choosing a film and then choosing which copy of it — and
  /// a second backdrop over the first would make going back look like leaving.
  ///
  /// Everything that *acts* lives in `catalog.svelte.ts`; this file draws.
  import { tick, untrack } from 'svelte';

  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import {
    catalog,
    chooseSeason,
    closeTitle,
    notePosterFailed,
    notePosterOk,
    pickTitle,
    posterUrl,
    playRelease,
    releaseKey,
    releaseTags,
    reloadReleases,
    runSearch,
    setHideDead,
    setQualityFloor,
    setReleaseSort,
    toggleReleaseTracks,
    type Release,
  } from '$lib/catalog.svelte';
  import { joinList, t } from '$lib/i18n.svelte';
  import { fadeTo, spin } from '$lib/loop';
  import { parts } from '$lib/parts';
  import { fmtSize } from '$lib/units';
  import { pictureParts, trackParts, type ProbedTrack } from '$lib/torrent.svelte';

  interface Props {
    onclose: () => void;
    /// Sends the viewer to the release server's address. The page's to do, as
    /// every surface change is.
    onSettings: () => void;
  }

  /** The skeletons' pulse: to 0.45 and back, 1.3 s each way. */
  const skelPulse = fadeTo(0.45, 1300);

  let { onclose, onSettings }: Props = $props();

  /// Back from the settings with an address in the field: ask for the page
  /// that was waiting on it. `idle` with a title open happens only when there
  /// was nowhere to ask (`loadReleases`).
  $effect(() => {
    if (catalog.hasIndexer && catalog.picked && catalog.releasePhase === 'idle') {
      void untrack(() => reloadReleases());
    }
  });

  let inputEl = $state<HTMLInputElement | undefined>();

  /// Typing is not a search. A query fires while the fingers are still moving,
  /// and every one of them is a request to somebody else's server — so the
  /// keystrokes are collected first. 350ms is the usual pause-between-words
  /// figure; Enter skips it for somebody who has finished typing and knows it.
  const TYPE_SETTLE_MS = 350;
  let typeTimer: ReturnType<typeof setTimeout> | undefined;

  function onType(value: string) {
    catalog.query = value;
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => void runSearch(), TYPE_SETTLE_MS);
  }

  function onSubmit() {
    clearTimeout(typeTimer);
    void runSearch();
  }

  /// Focused on the way in: the panel exists to be typed into, and a field that
  /// has to be clicked first puts a step in front of its only purpose.
  $effect(() => {
    void tick().then(() => inputEl?.focus());
  });

  /// The head of a title's page reads "2024 · Фантастика, боевик · 2 ч 09 мин",
  /// with whatever is missing simply absent — a row of separators around empty
  /// strings is worse than a shorter line. `Parts` leaves out what is missing.
  const pickedMeta = $derived.by((): string[] => {
    const p = catalog.picked;
    if (!p) return [];
    return parts(
      p.year || null,
      p.genres.length ? joinList(p.genres.slice(0, 3)) : null,
      p.runtime ? t('catalog.runtime', { minutes: p.runtime }) : null,
    );
  });

  /// A release's dub list, capped. A rip carrying twelve voice-overs would
  /// otherwise be the only row anybody can read on the screen.
  /// The "Tracks" button's tooltip, which says what a click would do now.
  function trackTip(tr: { phase: string } | undefined): string {
    if (tr?.phase === 'loading') return t('catalog.tracks_loading');
    return tr?.phase === 'ready' ? t('catalog.tracks_hide') : t('catalog.tracks_tip');
  }

  /// What a stream is besides its facts, as words of the row: forced, for the hard of hearing,
  /// a commentary.
  function marks(tr: ProbedTrack): string[] {
    return [
      tr.forced ? t('catalog.tracks_forced') : '',
      tr.sdh ? t('catalog.tracks_sdh') : '',
      tr.commentary ? t('catalog.tracks_commentary') : '',
    ].filter(Boolean);
  }

  function voicesOf(r: Release): string {
    if (!r.voices.length) return '';
    return r.voices.length > 3
      ? `${joinList(r.voices.slice(0, 3))} +${r.voices.length - 3}`
      : joinList(r.voices);
  }
</script>

<Dialog
  title={catalog.picked ? catalog.picked.title : t('catalog.title')}
  label={t('catalog.title')}
  variant="catalog"
  scrollable
  {onclose}
>
  {#if catalog.suppressed}
    <!-- The metadata service reports the catalog as unavailable. One level
         above the address, since an instance may need the panel to stop for
         reasons unrelated to which indexer it points at — and clearing the
         address alone would leave a panel that still looks like it should
         work. Its own sentence when one was supplied, a generic one
         otherwise. -->
    <div class="cat-empty">{catalog.suppressedNotice || t('catalog.unavailable')}</div>
  {:else if !catalog.picked}
    <!-- The grid. The field stays at the top of it rather than becoming a
         header of its own: a search box IS what this view is, and framing it
         separately would make the panel look like it has a toolbar. -->
    {#if catalog.hasMeta || catalog.hasIndexer}
    <input
      class="link-input"
      bind:this={inputEl}
      value={catalog.query}
      placeholder={catalog.hasMeta ? t('catalog.placeholder') : t('catalog.placeholder_raw')}
      spellcheck="false"
      autocapitalize="off"
      aria-label={t('catalog.title')}
      oninput={(e) => onType(e.currentTarget.value)}
      onkeydown={(e) => {
        if (e.key === 'Enter') onSubmit();
      }}
    />
    {/if}

    {#if catalog.hasMeta && !catalog.hasIndexer}
      <!-- Said before a title is picked, not only after: browsing a grid that
           can never lead to a release and finding out on the last step is the
           one order this must not happen in. -->
      <div class="cat-note">{t('catalog.no_source_note')}</div>
    {/if}

    {#if !catalog.hasMeta && !catalog.hasIndexer}
      <!-- Neither answers, and the one the viewer can do anything about is the address of a release
           server, which is not set: said as exactly that (beta.67 opened with "the service is
           unavailable" over it). -->
      {@render releaseList()}
    {:else if !catalog.hasMeta}
      <!-- No metadata service answering. Said once, at the top, rather than as
           an error over an empty grid: nothing is broken, the panel simply has
           no pictures and searches the indexer directly. -->
      <div class="cat-note">{t('catalog.no_key_hint')}</div>
      {@render releaseList()}
    {:else if catalog.phase === 'loading'}
      {@render gridHead()}
      {@render skeletonGrid()}
    {:else if catalog.phase === 'failed'}
      <div class="link-error">{catalog.error}</div>
    {:else if catalog.shown.length === 0}
      <div class="cat-empty">
        {catalog.query.trim() ? t('catalog.nothing') : t('catalog.type_something')}
      </div>
    {:else}
      {@render gridHead()}
      <div class="cat-grid">
        {#each catalog.shown as item (item.kind + item.id)}
          <button class="cat-card" onclick={() => void pickTitle(item)}>
            <span class="cat-poster" class:empty={!item.poster}>
              {#if item.poster}
                <!-- The failure handler is what decides where posters come
                     from: a blocked TMDB CDN looks exactly like an image that
                     will not load, and one such event flips every poster in the
                     panel to the proxy. -->
                <img
                  src={posterUrl(item.poster)}
                  alt=""
                  loading="lazy"
                  onload={notePosterOk}
                  onerror={notePosterFailed}
                />
              {/if}
              {#if item.kind === 'tv'}
                <!-- Series and films sit in one grid, and which is which
                     changes what the next screen offers (a season picker or
                     not). A badge says so before the click rather than after. -->
                <span class="cat-badge">{t('catalog.series')}</span>
              {/if}
            </span>
            <span class="card-name">{item.title}</span>
            <span class="card-left">{item.year ?? ''}</span>
          </button>
        {/each}
      </div>
    {/if}
  {:else}
    {@const p = catalog.picked}
    <button class="cat-back" onclick={closeTitle}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M10 3.5 6 8 10 12.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      {t('catalog.back')}
    </button>

    <div class="cat-head">
      <span class="cat-poster cat-poster-big" class:empty={!p.poster}>
        {#if p.poster}<img
            src={posterUrl(p.poster)}
            alt=""
            onload={notePosterOk}
            onerror={notePosterFailed}
          />{/if}
      </span>
      <div class="cat-headtext">
        {#if p.original_title && p.original_title !== p.title}
          <div class="cat-original">{p.original_title}</div>
        {/if}
        {#if pickedMeta.length}
          <div class="cat-meta"><Parts line={pickedMeta} wrap /></div>
        {/if}
        {#if p.overview}
          <p class="cat-overview">{p.overview}</p>
        {/if}
      </div>
    </div>

    {#if p.seasons.length > 1}
      <!-- Pills rather than a dropdown: this picks one of several named values,
           which is what `.segmented` is for everywhere else in the player. It
           scrolls sideways for a show with twenty seasons — the row is the one
           place a long series must not reshape the sheet. -->
      <div class="cat-seasons">
        <div class="segmented">
          {#each p.seasons as s (s)}
            <button
              class="segopt"
              class:sel={catalog.season === s}
              onclick={() => void chooseSeason(s)}
            >
              {t('catalog.season', { number: s })}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {@render releaseList()}
  {/if}

  <!-- **Required by the TMDB API terms (§3), not decoration.** The sentence is
       theirs and must be reproduced as written; it belongs in an About or
       Credits section, and the panel that draws their data is the one place a
       viewer will read it. Shown only when there is a key, because with none
       nothing here came from TMDB and claiming otherwise would be its own kind
       of wrong.

       §3 asks for the logo as well as the sentence, kept *less prominent than
       the marks that primarily describe or identify Your Application* — which
       the size does here, against a 42px product name on the start screen and
       the mark in the title bar.

       **Their file, referenced rather than inlined, and unaltered.** It is a
       trademark: it is served as-is from `static/tmdb.svg` instead of being
       pasted into this component, so nothing here can quietly change its
       colours, and its internal `linearGradient id` cannot collide with
       another SVG on the page. No opacity or filter is applied for the same
       reason — the size is what makes it subordinate, not a treatment of the
       mark. Only the height is set, so its own proportions decide the width. -->
  {#if catalog.hasMeta}
    <div class="cat-attr">
      <img class="cat-attr-logo" src="/tmdb.svg" alt="TMDB" />
      <span>{t('catalog.tmdb_notice')}</span>
    </div>
  {/if}
</Dialog>

{#snippet gridHead()}
  <!-- **Rendered by the loading branch as well as the loaded one, and that is
       the point of it being a snippet.** The heading is 35px of layout; drawing
       it only once the data arrives pushes the whole grid — and the
       attribution under it — down by that much at the moment everything else
       settles, which is the jump the skeletons exist to remove. Keeping the
       condition in one place is what stops the two branches drifting apart
       again: they were two copies, and the copy without the heading is exactly
       how this was missed the first time. -->
  {#if !catalog.query.trim()}
    <div class="cat-section">{t('catalog.trending')}</div>
  {/if}
{/snippet}

{#snippet sortRow(label: string)}
  <!-- The count and the order on one line: the order is a real choice here,
       because "the best copy" and "the copy that will actually download" are
       different questions and the list answers whichever is asked. Right of the
       label rather than above the list, so it reads as a property of the
       heading instead of as another section.

       Drawn while the releases are still loading too, with the pills live: they
       only set state, so choosing an order before the answer arrives works —
       and a control that appears with the data would move every row down by the
       difference between a plain line and a row of pills. -->
  <div class="cat-section cat-sortrow">
    <span>{label}</span>
    <div class="segmented cat-sort">
      {#each [['quality', t('catalog.sort_quality')], ['seeders', t('catalog.sort_seeders')], ['size', t('catalog.sort_size')]] as const as [id, text] (id)}
        <button class="segopt" class:sel={catalog.sort === id} onclick={() => setReleaseSort(id)}>
          {text}
        </button>
      {/each}
    </div>
  </div>

  <!-- The filters on their own row under the order, because they answer a
       different question: the order is "show me these differently", a filter is
       "show me fewer of these". Putting five controls on one line would also
       overflow the sheet at the Russian labels. -->
  <div class="cat-filters">
    <span class="cat-filter-label">{t('catalog.min_quality')}</span>
    <div class="segmented cat-floor">
      {#each [0, 720, 1080, 2160] as const as q (q)}
        <button
          class="segopt"
          class:sel={catalog.floor === q}
          onclick={() => setQualityFloor(q)}
        >
          {q === 0 ? t('catalog.floor_any') : q === 2160 ? '4K' : `${q}p`}
        </button>
      {/each}
    </div>
    <button
      class="cat-toggle"
      class:on={catalog.hideDead}
      aria-pressed={catalog.hideDead}
      onclick={() => setHideDead(!catalog.hideDead)}
    >
      {t('catalog.hide_dead')}
    </button>
  </div>
{/snippet}

{#snippet skeletonGrid()}
  <!-- **A placeholder that is the size of the answer, not a spinner.** The
       attribution sits below whatever this branch renders, so a one-line
       spinner puts the TMDB logo just under the search field and the arriving
       grid then shoves it four rows down — a bright mark jumping half the
       sheet. Occupying roughly the final height is the whole point; the
       animation is secondary.

       Twenty because that is what the service returns: TMDB pages both trending
       and search at twenty, so this is the real count rather than a guess, and
       the grid resolves to the same number of rows it will have. -->
  <div class="cat-grid" aria-busy="true" aria-label={t('catalog.searching')}>
    {#each { length: 20 }, i (i)}
      <div class="cat-card">
        <span class="cat-poster skel" {@attach skelPulse}></span>
        <!-- Two lines, the second shorter, because that is the shape of a title
             above a year. Uneven widths keep a block of twenty from reading as
             a table. -->
        <span class="skel skel-line" {@attach skelPulse} style="width: {70 + ((i * 37) % 26)}%"></span>
        <span class="skel skel-line short" {@attach skelPulse}></span>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet skeletonReleases()}
  <div class="cat-releases" aria-busy="true" aria-label={t('catalog.looking')}>
    {#each { length: 6 }, i (i)}
      <div class="skel skel-rel" {@attach skelPulse}></div>
    {/each}
  </div>
{/snippet}

{#snippet releaseList()}
  {#if !catalog.hasIndexer}
    <!-- Nowhere to look is not an error: nothing failed, there is one setting
         to fill in, and the button goes straight to it. -->
    <div class="cat-empty cat-nosource">
      <p>{t('catalog.no_source')}</p>
      <button class="btn-outline" onclick={onSettings}>{t('catalog.no_source_btn')}</button>
    </div>
  {:else if catalog.releasePhase === 'loading'}
    {@render sortRow(t('catalog.releases_loading'))}
    {@render skeletonReleases()}
  {:else if catalog.releasePhase === 'failed'}
    <div class="link-error">{catalog.releaseError}</div>
  {:else if catalog.releasePhase === 'ready' && catalog.releases.length === 0}
    <div class="cat-empty">{t('catalog.no_releases')}</div>
  {:else if catalog.releases.length}
    {@render sortRow(t('catalog.releases', { count: catalog.visibleReleases.length }))}
    {#if catalog.visibleReleases.length === 0}
      <!-- Everything was filtered out. Deliberately not the same sentence as
           "the indexer found nothing": one of these is the viewer's own doing
           and undoable, and saying so is the difference between a dead end and
           a control they can move back. -->
      <div class="cat-empty">{t('catalog.all_filtered', { count: catalog.filteredOut })}</div>
    {/if}
    <div class="cat-releases">
      {#each catalog.sortedReleases as r (releaseKey(r))}
        {@const tracks = catalog.tracks[releaseKey(r)]}
        <!-- One strip holding two controls, so the strip is a box rather than one button: the
             release itself, which plays it, and "Tracks" at its end, which only reads it. What
             was read opens under both, in the same card. -->
        <div class="rel-row" class:open={!!tracks && tracks.phase !== 'loading'}>
          <div class="rel-line">
            <button
              class="rel"
              disabled={catalog.starting !== null}
              onclick={() => void playRelease(r, onclose)}
            >
              <span class="rel-main">
                <span class="rel-title">{r.title}</span>
                <span class="rel-meta">
                  <!-- Seeders first and coloured, because on a torrent that is the
                       difference between watching now and waiting — every other
                       figure here is a property of the file, this one is a
                       property of whether it will arrive. -->
                  <span class="rel-seed" class:dead={r.seeders === 0}>
                    {t('catalog.seeders', { count: r.seeders })}
                  </span>
                  <span>{fmtSize(r.size)}</span>
                  <span class="rel-tracker">{r.tracker}</span>
                  {#if voicesOf(r)}<span class="rel-voices">{voicesOf(r)}</span>{/if}
                </span>
              </span>
            </button>
            <button
              class="rel-tracks"
              class:busy={tracks?.phase === 'loading'}
              disabled={catalog.starting !== null}
              aria-expanded={tracks?.phase === 'ready'}
              data-tip={trackTip(tracks)}
              aria-label={trackTip(tracks)}
              onclick={() => void toggleReleaseTracks(r)}
            >
              <!-- Reading is said by the button itself: the list opens once there is a list. -->
              {#if tracks?.phase === 'loading'}<span class="rel-spin" {@attach spin}></span>{/if}
              <span>{t('catalog.tracks')}</span>
            </button>
            <!-- The tags after "Tracks", and still the release: a click on them plays it, as the
                 rest of the strip does. Out of the tab order and hidden from assistive technology,
                 since the strip's first button already is that control. -->
            <button
              class="rel-tagbox"
              tabindex="-1"
              aria-hidden="true"
              disabled={catalog.starting !== null}
              onclick={() => void playRelease(r, onclose)}
            >
              <span class="rel-tags">
                {#each releaseTags(r) as tag (tag)}
                  <span class="rel-tag">{tag}</span>
                {/each}
              </span>
            </button>
          </div>
          {#if tracks && tracks.phase !== 'loading'}
            <div class="rel-streams" aria-live="polite">
              {#if tracks.phase === 'failed'}
                <div class="trk-note trk-error">{tracks.error}</div>
              {:else}
                {@const res = tracks.result}
                {#if res.video}
                  <div class="trk-group">
                    <span class="trk-head">{t('catalog.tracks_video')}</span>
                    <div class="trk-list"><div class="trk"><Parts line={pictureParts(res.video)} wrap /></div></div>
                  </div>
                {/if}
                <div class="trk-group">
                  <span class="trk-head">{t('catalog.tracks_audio')}</span>
                  <div class="trk-list">
                    {#each res.audio as a, i (i)}
                      <div class="trk"><Parts line={[...trackParts(a), ...marks(a)]} wrap /></div>
                    {:else}
                      <div class="trk trk-quiet">{t('catalog.tracks_no_audio')}</div>
                    {/each}
                  </div>
                </div>
                {#if res.subtitles.length || res.subtitleFiles}
                  <div class="trk-group">
                    <span class="trk-head">{t('catalog.tracks_subs')}</span>
                    <div class="trk-list">
                      {#each res.subtitles as sub, i (i)}
                        <div class="trk"><Parts line={[...trackParts(sub), ...marks(sub)]} wrap /></div>
                      {/each}
                      {#if res.subtitleFiles}
                        <div class="trk trk-quiet">{t('catalog.tracks_sub_files', { count: res.subtitleFiles })}</div>
                      {/if}
                    </div>
                  </div>
                {/if}
                <div class="trk-note">{t('catalog.tracks_file', { name: res.fileName })}</div>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

<style>
  /* The attribution required by the TMDB terms. Quiet and last, which is what
     "less prominent than the marks that identify Your Application" asks for,
     but never hidden behind a hover or a fold — it has to be readable wherever
     their data is shown. Separated by the same hairline the settings footer
     uses, so it reads as a footnote to the panel rather than as a row of it. */
  .cat-attr {
    margin-top: 16px;
    padding-top: 10px;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    color: #6f6f7a;
    font-size: 11px;
    line-height: 1.45;
  }

  /* Only the height is set: the mark is 489×35.4, so letting the width follow
     keeps its own proportions rather than imposing ours. 13px of height puts it
     at ~180px wide — legible, and an order of magnitude below the 42px product
     name on the start screen, which is what "less prominent" asks for.
     `display: block` so the sentence sits under it rather than beside it; a
     180px logo and two lines of text on one row would leave the text in a
     column too narrow to read. */
  .cat-attr-logo {
    display: block;
    height: 13px;
    /* **The ratio has to be stated, and `width: auto` alone is not enough.**
       The file carries a `viewBox` and no `width`/`height` attributes, so it has
       no intrinsic size for `auto` to resolve against — measured in a WKWebView
       harness, `height: 13px; width: auto` rendered a 13×13 square with nothing
       painted in it. The numbers are the viewBox's own, so the mark keeps its
       proportions rather than being given ours. */
    aspect-ratio: 489.04 / 35.4;
    width: auto;
    margin-bottom: 8px;
  }

  /* A note that is not an error: no key in this build, nothing to fix. */
  .cat-note,
  .cat-empty {
    color: #77777f;
    font-size: 12px;
    line-height: 1.45;
    padding: 6px 2px 10px;
  }

  .cat-empty {
    padding: 26px 2px;
    text-align: center;
  }

  .cat-nosource p {
    margin: 0 auto 14px;
    max-width: 420px;
  }

  .cat-section {
    color: #77777f;
    font-size: 11.5px;
    margin: 10px 2px 10px;
  }

  /* The heading and its order control on one line, the control pushed right.
     `baseline` rather than `center`, so the label sits on the same line as the
     pill text instead of being nudged by the pill's own padding. */
  .cat-sortrow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }

  /* `.segopt` is `flex: 1`, which here would stretch two pills across the whole
     sheet. Written to beat the base rule rather than left to source order —
     app.css and this file are separate stylesheets and the order between them
     is the bundler's, which is the fight this project has now lost twice. */
  .cat-sort {
    flex: none;
    padding: 2px;
  }

  .cat-sort .segopt {
    flex: 0 0 auto;
    padding: 4px 10px;
    font-size: 11.5px;
  }

  /* As many posters of 150px as the sheet holds, centred: never stretched, or a
     search that returns two titles draws each across half the sheet, and a
     poster that wide stops being a poster. Counted from the window's width (the
     sheet's is the window's less 48px, and 42px of it is padding) into `fr`
     tracks under a max-width, because a px track, which `auto-fill` would want,
     is divided by the display's scale (KNOWN-ISSUES 54). */
  .cat-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    max-width: 814px;
    margin: 0 auto;
    gap: 16px 16px;
  }

  @media (max-width: 903px) {
    .cat-grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      max-width: 648px;
    }
  }

  @media (max-width: 737px) {
    .cat-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      max-width: 482px;
    }
  }

  @media (max-width: 571px) {
    .cat-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      max-width: 316px;
    }
  }

  .cat-card {
    display: block;
    min-width: 0;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  /* A poster is 2:3, which is the one thing that must not be inherited from
     `.card-poster` — that is 16:9 because it frames a decoded video frame. */
  .cat-poster {
    position: relative;
    display: block;
    aspect-ratio: 2 / 3;
    border-radius: 8px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.35);
  }

  .cat-poster.empty {
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07);
  }

  .cat-poster img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .cat-card:hover .cat-poster {
    outline: 2px solid var(--accent-hi);
    outline-offset: 1px;
  }

  /* Over the poster's own corner, so it reads as a label on the picture rather
     than as a row of the caption below it. */
  .cat-badge {
    position: absolute;
    left: 6px;
    top: 6px;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(0, 0, 0, 0.72);
    color: #d6d6de;
    font-size: 10.5px;
  }

  /* The two card captions are `.card-name` and `.card-left` from app.css —
     shared with the recents rail, where they were declared. Only the truncation
     ancestors are ours, and both halves are needed or the ellipsis never
     fires. */
  .cat-card .card-name,
  .cat-card .card-left {
    min-width: 0;
    max-width: 100%;
  }

  .cat-back {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-bottom: 12px;
    padding: 5px 10px 5px 6px;
    border: none;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.06);
    color: #d6d6de;
    font-size: 12px;
    cursor: pointer;
  }

  .cat-back:hover {
    background: var(--card-hover);
    color: #e8e8ec;
  }

  .cat-back svg {
    width: 14px;
    height: 14px;
  }

  .cat-head {
    display: flex;
    align-items: flex-start;
    gap: 16px;
  }

  .cat-poster-big {
    flex: 0 0 116px;
  }

  .cat-headtext {
    /* Or the description refuses to wrap inside the flex row. */
    min-width: 0;
    flex: 1;
  }

  .cat-original {
    color: #b9b9c3;
    font-size: 13px;
  }

  .cat-meta {
    margin-top: 4px;
    color: #77777f;
    font-size: 11.5px;
  }

  .cat-overview {
    margin: 10px 0 0;
    color: #b9b9c3;
    font-size: 12.5px;
    line-height: 1.5;
  }

  /* The row scrolls rather than wrapping: a show with twenty seasons would
     otherwise make the picker three rows tall and push the releases — the thing
     the page is for — below the fold. */
  .cat-seasons {
    margin-top: 16px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .cat-seasons::-webkit-scrollbar {
    display: none;
  }

  /* `.segopt` is `flex: 1`, which divides the row between however many seasons
     there are — at twenty that is 25px a pill. Inside a scrolling row each one
     wants its own width instead. Written to beat the base rule rather than left
     to source order, since app.css and this file are separate stylesheets and
     the order between them is the bundler's. */
  .cat-seasons .segmented {
    width: max-content;
    min-width: 100%;
  }

  .cat-seasons .segopt {
    flex: 0 0 auto;
    padding-left: 12px;
    padding-right: 12px;
  }

  /* The filters, under the order rather than beside it: five controls on one
     line overflow the sheet at the Russian labels, and the two rows answer
     different questions anyway — "show these differently" against "show fewer
     of these". Wrapping rather than scrolling, because unlike the season picker
     this row has a fixed, small number of controls and a second line costs
     nothing. */
  .cat-filters {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 10px;
    margin: 0 2px 12px;
  }

  .cat-filter-label {
    color: #77777f;
    font-size: 11.5px;
  }

  /* Same override as `.cat-sort`: `.segopt` is `flex: 1`, which here would
     stretch four pills across the sheet. Written to beat the base rule rather
     than left to source order — app.css and this file are separate stylesheets
     and the order between them is the bundler's. */
  .cat-floor {
    flex: none;
    padding: 2px;
  }

  .cat-floor .segopt {
    flex: 0 0 auto;
    padding: 4px 10px;
    font-size: 11.5px;
  }

  /* A boolean, so neither a pill row nor a switch: those are "one of several
     named values" and "a setting that stands", and this is a filter you flip
     while reading a list. Deliberately not accent when on — accent means
     selected/primary, and a filter being active is a state of the list rather
     than a choice among alternatives. */
  .cat-toggle {
    padding: 5px 11px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 7px;
    background: transparent;
    color: #9a9aa6;
    font-size: 11.5px;
    cursor: pointer;
    transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
  }

  .cat-toggle:hover {
    background: var(--hover);
    color: #d6d6de;
  }

  .cat-toggle.on {
    background: rgba(255, 255, 255, 0.12);
    border-color: rgba(255, 255, 255, 0.28);
    color: #e8e8ec;
  }

  .cat-releases {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  /* A release with its "Tracks" at the end of the strip, and the streams under both once read:
     one card, which the strip lights as a whole. */
  .rel-row {
    display: flex;
    flex-direction: column;
    border-radius: 9px;
    background: rgba(255, 255, 255, 0.035);
  }

  .rel-line {
    display: flex;
    align-items: center;
    min-width: 0;
    border-radius: 9px;
    transition: background 120ms ease;
  }

  .rel-line:hover {
    background: var(--card-hover);
  }

  .rel {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 9px 11px;
    border: none;
    border-radius: 9px;
    background: none;
    color: #e8e8ec;
    text-align: left;
    cursor: pointer;
  }

  .rel:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* A pill at the end of the strip, beside the tags and quieter than the release it belongs to:
     reading a release is the second thing a row does, playing it the first. */
  .rel-tracks {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border: none;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.06);
    color: #a9a9b3;
    font-size: 11px;
    cursor: pointer;
    transition:
      background 120ms ease,
      color 120ms ease;
  }

  .rel-tracks:hover:not(:disabled),
  .rel-row.open .rel-tracks {
    background: rgba(255, 255, 255, 0.14);
    color: #f0f0f4;
  }

  .rel-tracks.busy {
    cursor: progress;
  }

  .rel-tracks:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .rel-tagbox {
    display: flex;
    flex: none;
    align-items: center;
    align-self: stretch;
    padding: 0 11px 0 5px;
    border: none;
    border-radius: 0 9px 9px 0;
    background: none;
    cursor: pointer;
  }

  .rel-tagbox:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* The ring the button turns while the release is read; `spin` turns it. */
  .rel-spin {
    width: 9px;
    height: 9px;
    border: 1.5px solid rgba(255, 255, 255, 0.25);
    border-top-color: #f0f0f4;
    border-radius: 50%;
  }

  .rel-streams {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 11px 10px;
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    color: #c9c9d1;
    font-size: 11.5px;
  }

  .trk-group {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }

  .trk-head {
    flex: none;
    width: 76px;
    color: #77777f;
  }

  .trk-list {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .trk {
    min-width: 0;
  }

  .trk-quiet,
  .trk-note {
    color: #77777f;
  }

  .trk-error {
    color: var(--error);
  }

  .rel-main {
    flex: 1;
    min-width: 0;
  }

  /* The tracker's own title, which is the only place the rip's provenance is
     written — truncated rather than wrapped, because two-line rows in a list of
     forty stop being scannable, and the full string is in the tooltip-free
     `title` of nothing: it is what the next screen (the torrent picker) shows
     in full anyway. */
  .rel-title {
    display: block;
    min-width: 0;
    font-size: 12.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rel-meta {
    display: flex;
    align-items: baseline;
    gap: 9px;
    min-width: 0;
    margin-top: 3px;
    color: #77777f;
    font-size: 11.5px;
    white-space: nowrap;
  }

  .rel-seed {
    color: #86b782;
  }

  /* Nobody is serving this. Dimmed rather than red: it is not an error, it is a
     release that will take a while or never start, and the viewer may still
     pick it deliberately. */
  .rel-seed.dead {
    color: #77777f;
  }

  .rel-voices {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .rel-tracker {
    color: #6f6f7a;
  }

  .rel-tags {
    display: flex;
    flex: none;
    gap: 5px;
  }

  .rel-tag {
    padding: 2px 7px;
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.08);
    color: #d6d6de;
    font-size: 10.5px;
  }

  /* The skeleton's own fill. Sitting on the sheet's `rgba(16,16,22,0.97)` it
     has to be a lightening rather than a darkening, like every other resting
     surface in the player. */
  .skel {
    background: rgba(255, 255, 255, 0.07);
    border-radius: 6px;
    /* Pulsing the *whole block* rather than a thin stroke: the note on the
       torrent list's delete cross is about a 1.4px glyph, where taking a layer
       off full opacity makes the engine re-rasterise and the mark visibly
       twitches. A 150px slab has no such edge to shimmer.

       Alternating rather than looping, so there is no jump back at the seam,
       and it stops the moment the data lands — the objection to the catalog
       button's gradient (permanent motion in the corner of the eye) does not
       apply to something that exists for half a second. The pulse itself is
       `skelPulse`, a Web Animation cancelled when the skeleton goes (see
       `$lib/loop`): a CSS one kept running on the removed blocks. */
  }

  /* `.cat-poster` already carries the 2:3 ratio and the radius, so a skeleton
     card is the real card's geometry with nothing in it — which is what makes
     the grid resolve to the height it will actually have. */
  .cat-card .cat-poster.skel {
    background: rgba(255, 255, 255, 0.07);
  }

  /* Matched to `.card-name`: 12.5px text on a 6px top margin gives ~18px of
     line box, so the bar plus its margin occupies the same room the title will. */
  .skel-line {
    display: block;
    height: 9px;
    margin-top: 9px;
    border-radius: 4px;
  }

  /* The year line under the title — `.card-left` is 11.5px and short.
     The 9px margin is not symmetry with the line above it, it is arithmetic:
     measured in a WKWebView harness against the built stylesheet, a 7px margin
     left each skeleton card 2px shorter than the real one, which across four
     rows put the attribution 8px out. At 9px the two grids measure the same. */
  .skel-line.short {
    width: 34%;
    height: 8px;
    margin-top: 9px;
  }

  /* One release row: 9px of padding top and bottom around a 12.5px title and an
     11.5px meta line, which is the 48px this stands in for. */
  .skel-rel {
    height: 48px;
    border-radius: 9px;
  }
</style>
