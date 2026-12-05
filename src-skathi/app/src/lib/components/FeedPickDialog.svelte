<script lang="ts">
  /// Which release of an RSS feed to open.
  ///
  /// A per-release feed usually holds the same season in more than one encoding
  /// (AVC and HEVC side by side is the ordinary case), and only the viewer knows
  /// which one they want. What is chosen here is also what the player will watch
  /// the feed *for*: the next upload of this exact release, not of its neighbour.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import type { Feed, FeedItem } from '$lib/feed';
  import { locale, t } from '$lib/i18n.svelte';
  import { rememberedTorrent } from '$lib/torrent.svelte';
  import { fmtSize } from '$lib/units';

  interface Props {
    feed: Feed;
    items: FeedItem[];
    onclose: () => void;
    onPick: (item: FeedItem) => void;
  }

  let { feed, items, onclose, onPick }: Props = $props();

  /// A date and nothing finer: which of two uploads is newer is the question,
  /// and a feed's timestamps are the tracker's, not the viewer's clock.
  function day(published: number | null): string {
    if (!published) return '';
    return new Date(published * 1000).toLocaleDateString(locale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }
</script>

<Dialog
  title={feed.title ?? t('feed.pick_title')}
  label={t('feed.pick_title')}
  variant="link"
  sub={t('feed.pick_hint')}
  {onclose}
>
  <div class="feed-items">
    {#each items as item, i (i)}
      {@const known = item.info_hash ? rememberedTorrent(item.info_hash) : null}
      <button
        class="feed-item"
        class:known={!!known}
        data-tip={item.title}
        onclick={() => onPick(item)}
      >
        <span class="feed-item-text">
          <span class="feed-item-name">{item.title}</span>
          <span class="feed-item-meta">
            <Parts line={[day(item.published), item.size ? fmtSize(item.size) : null]} />
          </span>
        </span>
        {#if known}<span class="tag ok">{t('feed.pick_known')}</span>{/if}
      </button>
    {/each}
  </div>
</Dialog>

<style>
  .feed-items {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .feed-item {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    padding: 10px 12px;
    border-radius: var(--r2);
    background: var(--card);
    text-align: left;
    cursor: pointer;
  }

  :global(html[data-theme='minimal']) .feed-item {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--line);
  }

  .feed-item:hover {
    background: var(--card-hover);
  }

  .feed-item-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  /* Wraps: release names are long, and the one thing that tells two of them
     apart (AVC against HEVC, 1-11 against 1-12) is usually at the end. */
  .feed-item-name {
    color: var(--fg);
    font-size: 13px;
    line-height: 18px;
    overflow-wrap: anywhere;
  }

  .feed-item-meta {
    color: var(--fg3);
    font-size: 12.5px;
  }
</style>
