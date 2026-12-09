<script lang="ts">
  /// The "open a link" box: a URL, a magnet, a .torrent or a torrent RSS feed —
  /// plus the way in for
  /// a .torrent *file*, which is the one thing a box that takes text cannot
  /// accept and the reason torrent support used to be invisible here.
  import { managesYtdlp } from '$host/system';
  import Dialog from '$lib/components/Dialog.svelte';
  import ErrorLine from '$lib/components/ErrorLine.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import { isFeedLink } from '$lib/feed';
  import { displayName, readableLink } from '$lib/format';
  import { spin } from '$lib/loop';
  import { linkHost } from '$lib/recents';
  import { t } from '$lib/i18n.svelte';
  import { torrent } from '$lib/torrent.svelte';
  import { ytdlp } from '$lib/player.svelte';

  interface Props {
    /// The box's own state, owned by the page: it survives the dialog closing
    /// (a failed link reopens it with the same text and an explanation).
    link: {
      value: string;
      failed: boolean;
      torrentError: string | null;
      recent: string[];
      titles: Record<string, string>;
      inputEl: HTMLInputElement | undefined;
    };
    /// The yt-dlp install/update button's progress, which is the page's: the
    /// download outlives this dialog being closed and reopened.
    ytdlpBusy: boolean;
    ytdlpPct: number | null;
    /// A feed is being read or one of its torrents fetched.
    feedBusy: boolean;
    onclose: () => void;
    onSubmit: (url?: string) => void;
    onForget: (url: string) => void;
    onPickTorrentFile: () => void;
    onFixYtdlp: () => void;
  }

  let { link, ytdlpBusy, ytdlpPct, feedBusy, onclose, onSubmit, onForget, onPickTorrentFile, onFixYtdlp }: Props = $props();

  const isMagnet = (url: string) => /^magnet:/i.test(url);
</script>

<Dialog title={t('link.title')} variant="link" {onclose}>
  <!-- The field's box is the row, and the input in it is bare and of a fixed height, as the settings'
       search is: an input of its own 44px (`min-height` and padding) was drawn by Skathi with its
       text and its caret's area up from the box's middle (beta.67). -->
  <div class="link-field">
    <Glyph name="link" size={17} />
  <input
    class="link-bare"
    type="text"
    spellcheck="false"
    autocapitalize="off"
    autocorrect="off"
    placeholder={t('link.placeholder')}
    bind:this={link.inputEl}
    bind:value={link.value}
    onkeydown={(e) => {
      // Enter submits and Escape closes from inside the field, where the
      // window-level handler never sees them.
      if (e.key === 'Enter') { e.preventDefault(); onSubmit(); }
      if (e.key === 'Escape') { e.preventDefault(); onclose(); }
      e.stopPropagation();
    }}
  />
  </div>
  <!-- Resolving a magnet is a DHT lookup, routinely ten seconds and
       occasionally a minute, so the dialog stays up and says what it is
       waiting for rather than closing on a black window. -->
  <!-- A feed read comes first because it comes first in time: the magnet
       resolve that may follow it has its own line below. -->
  {#if feedBusy}
    <div class="link-progress">
      <span class="loading-spin" {@attach spin}></span>
      <span>{t('feed.reading')}</span>
    </div>
  {:else if torrent.resolving}
    <div class="link-progress">
      <span class="loading-spin" {@attach spin}></span>
      <span>{t('torrent.resolving')}</span>
    </div>
    <div class="setting-hint">{t('torrent.resolving_hint')}</div>
  {:else if link.torrentError}
    <ErrorLine text={link.torrentError} />
  {:else if link.failed}
    <ErrorLine
      text={t(!managesYtdlp ? 'link.failed_here' : ytdlp.present ? 'link.failed_stale' : 'link.failed_missing')}
    />
  {:else if isFeedLink(link.value)}
    <!-- Said as soon as the link is recognised, so what pressing "Open" will do
         differently — remember the feed and watch it — is known before it is
         done rather than discovered in the torrent list a week later. -->
    <div class="setting-hint">{t('link.feed_tip')}</div>
  {:else}
    <div class="setting-hint">{t(ytdlp.present ? 'link.hint_ytdlp' : 'link.hint_plain')}</div>
  {/if}
  {#if link.recent.length && !link.value.trim()}
    <div class="menu-title link-recent-title">{t('link.recent')}</div>
    <div class="link-recent">
      {#each link.recent as url (url)}
        <!-- Two controls, so the row is a flex container: opening the
             link is the row, forgetting it is the cross. Every ancestor
             between the ellipsised name and the dialog's fixed width
             needs `min-width: 0`, or the row grows to the name instead. -->
        <div class="link-recent-row">
          <button
            class="link-recent-item"
            data-tip={readableLink(url)}
            onclick={() => onSubmit(url)}
          >
            <span class="link-tile"><Glyph name={isMagnet(url) ? 'magnet' : 'link'} size={17} /></span>
            <span class="link-recent-text">
              <span class="link-recent-name">{link.titles[url] ?? displayName(url)}</span>
              <span class="link-recent-host">{isMagnet(url) ? 'magnet' : linkHost(url)}</span>
            </span>
          </button>
          <button
            class="iconbtn sm link-recent-forget"
            data-tip={t('link.forget')}
            aria-label={t('link.forget')}
            onclick={() => onForget(url)}
          >
            <Glyph name="cross" size={14} />
          </button>
        </div>
      {/each}
      <ScrollFade />
    </div>
  {/if}
  {#snippet footer()}
    <!-- The one thing this dialog could not do, and the reason torrent
         support was invisible in it: a magnet is pasted, but a
         `.torrent` is a *file* — there is nothing to type, so a box that
         only takes text silently excluded half of how torrents arrive.
         Sits at the left, away from the primary action, because it is
         the other route rather than a variant of this one; the tooltip
         names dropping, which is the cheaper gesture of the two and
         which nothing on screen would otherwise reveal. -->
    <button
      class="btn-outline"
      data-tip={t('link.torrent_file_tip')}
      disabled={torrent.resolving || feedBusy}
      onclick={onPickTorrentFile}
    >
      <Glyph name="file" />{t('link.torrent_file')}
    </button>
    <span class="dlg-space"></span>
    <!-- Offered only for the copy we installed: someone else's yt-dlp is
         their package manager's to update, and pressing -U on it would
         either fail or start a fight. -->
    {#if managesYtdlp && (!ytdlp.present || (link.failed && ytdlp.managed))}
      <!-- The progress is the button's own fill rather than a separate
           bar: a 36 MB download over a slow link otherwise leaves a
           button saying "downloading…" for a minute, which is
           indistinguishable from one that has hung. -->
      <button
        class="btn-outline"
        class:progressing={ytdlpPct !== null}
        style="--pct: {ytdlpPct ?? 0}%"
        disabled={ytdlpBusy}
        onclick={onFixYtdlp}
      >
        {ytdlpBusy
          ? ytdlpPct !== null
            ? t('link.ytdlp_pct', { percent: ytdlpPct })
            : t('link.ytdlp_working')
          : t(ytdlp.present ? 'link.ytdlp_update' : 'link.ytdlp_install')}
      </button>
    {/if}
    <button
      class="primary"
      disabled={!link.value.trim() || torrent.resolving || feedBusy}
      onclick={() => onSubmit()}
    >{t('link.open')}</button>
  {/snippet}
</Dialog>

<style>
  .link-field {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    margin: 2px 0 8px;
    padding: 0 12px 0 13px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
  }

  .link-field:focus-within {
    border-color: var(--accent-hi);
  }

  .link-field > :global(.glyph) {
    flex: none;
    color: var(--fg3);
    pointer-events: none;
  }

  .link-bare {
    flex: 1;
    min-width: 0;
    height: 26px;
    color: var(--fg);
    font-size: 15px;
  }

  .link-bare:focus-visible {
    outline: none;
  }

  .link-recent-title {
    padding: 14px 0 4px;
  }

  /* Shown only while the field is empty: once something is typed the list is
     about the past and the field is about the present. */
  .link-recent {
    display: flex;
    flex-direction: column;
    margin: 0 -8px;
  }

  .link-recent-row {
    display: flex;
    align-items: center;
    /* The dialog is a fixed width and the name is arbitrary. Without this the
       row grows to the name instead of letting it ellipsise — `min-width: auto`
       is the default on a flex item, and it has to be cleared on every ancestor
       between the label and the fixed box, not only on the label. */
    min-width: 0;
    padding-right: 6px;
    border-radius: var(--r1);
  }

  .link-recent-row:hover {
    background: var(--hover);
  }

  .link-recent-item {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 8px;
    border-radius: var(--r1);
    text-align: left;
    cursor: pointer;
  }

  .link-tile {
    flex: none;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg2);
  }

  .link-recent-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .link-recent-name,
  .link-recent-host {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .link-recent-name {
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
  }

  .link-recent-host {
    color: var(--fg3);
    font-size: 12.5px;
  }

  /* Always on screen, never faded in: taking a 1.4px stroke off full opacity
     makes the engine re-rasterise it and the glyph visibly twitches in
     WKWebView. The strengths are color. */
  .link-recent-forget {
    color: var(--fg3);
  }

  .link-progress {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 2px;
    color: var(--fg);
    font-size: 13px;
  }

  /* The hint's own 5px glues it to the line above, which here is a live status
     rather than a label — the same problem the language pills had, and fixed the
     same way: a sibling rule, so it holds wherever the pair occurs. */
  .link-progress + .setting-hint {
    margin-top: 11px;
  }
</style>
