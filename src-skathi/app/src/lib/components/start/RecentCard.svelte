<script lang="ts">
  /// One card of "continue watching": the frame, the name, what is left, and the "…" of what can be
  /// done with it, which a right click opens too.
  import { t } from '$lib/i18n.svelte';
  import { groupTitle, marked, type RecentGroup } from '$lib/recents';
  import { plainLine } from '$lib/parts';
  import Parts from '../Parts.svelte';
  import Glyph from './Glyph.svelte';
  import Still from './Still.svelte';
  import { cardTip, leftLine } from './lines';

  interface Props {
    group: RecentGroup;
    width: number;
    /// What was searched for, to be marked in the name.
    query?: string;
    /// Its menu is open.
    open: boolean;
    onOpen: (group: RecentGroup) => void;
    onLocate: (group: RecentGroup) => void;
    onMenu: (group: RecentGroup, at: { anchor: HTMLElement } | { x: number; y: number }, keyboard: boolean) => void;
  }

  let { group, width, query = '', open, onOpen, onLocate, onMenu }: Props = $props();

  const name = $derived(groupTitle(group));
  const line = $derived(leftLine(group));
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="rcard"
  class:gone={group.missing}
  role="listitem"
  data-card
  style="--w: {width}px; width: {width}px"
  oncontextmenu={(e) => {
    e.preventDefault();
    e.stopPropagation();
    onMenu(group, { x: e.clientX, y: e.clientY }, false);
  }}
>
  <button
    class="rcard-open card-open"
    aria-label={group.missing ? t('start.locate_label', { name }) : `${name}, ${plainLine(line)}`}
    onclick={() => (group.missing ? onLocate(group) : onOpen(group))}
  >
    <Still item={group.head} />
    <!-- The tip is on the caption: it answers "which one is this", asked by
         reading a name that was cut. -->
    <span class="rcard-text" data-tip={cardTip(group.head)} data-tip-below>
      <span class="rcard-name">
        {#if group.pinned}<span class="rcard-pin"><Glyph name="pin" size={12} /></span>{/if}
        <!-- A marked name is a row of its pieces: to Skathi an inline box among text breaks the line,
             whatever `white-space` says, so it is cut without dots. -->
        {#if query}
          <span class="rcard-title pieces"
            >{#each marked(name, query) as part, i (i)}{#if part.hit}<mark>{part.text}</mark>{:else}<span>{part.text}</span>{/if}{/each}</span
          >
        {:else}
          <span class="rcard-title">{name}</span>
        {/if}
      </span>
      {#if group.missing}
        <span class="rcard-left"
          ><span class="rcard-warn">{t('start.gone')}</span><span class="rcard-locate">{t('start.locate')}</span></span
        >
      {:else}
        <span class="rcard-left"><Parts {line} /></span>
      {/if}
    </span>
  </button>
  <button
    class="card-more rcard-more"
    class:open
    aria-label={t('start.card_more', { name })}
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={(e) => onMenu(group, { anchor: e.currentTarget }, e.detail === 0)}
  >
    <Glyph name="dots" />
  </button>
</div>

<style>
  .rcard {
    position: relative;
    flex: none;
    min-width: 0;
  }

  .rcard-open {
    display: block;
    width: 100%;
    border-radius: var(--r1);
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .rcard-open:hover :global(.still) {
    box-shadow: 0 0 0 2px var(--line-hi);
  }

  /* The card says its width to every box of the caption (`--w`): left to themselves they keep the
     one they had when the card gets another (KNOWN-ISSUES 60). */
  .rcard-text,
  .rcard-name,
  .rcard-left {
    box-sizing: border-box;
    width: var(--w);
  }

  .rcard-text {
    display: block;
    margin-top: 6px;
  }

  /* The "…" stands at the end of this line. */
  .rcard-name {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding-right: 28px;
  }

  .rcard-pin {
    flex: none;
    color: var(--fg2);
  }

  .rcard-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13.5px;
    line-height: 20px;
    font-weight: 500;
  }

  .rcard-title.pieces {
    display: flex;
  }

  .rcard-title.pieces > * {
    flex: none;
    white-space: pre;
  }

  .rcard-title mark {
    border-radius: 3px;
    background: rgba(var(--accent-hi-rgb), 0.34);
    color: inherit;
  }

  .rcard.gone .rcard-title {
    color: var(--fg2);
  }

  .rcard-left {
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg3);
    font-size: 13px;
    line-height: 17px;
  }

  .rcard-warn {
    color: var(--warn);
  }

  .rcard-locate {
    margin-left: 8px;
    color: var(--accent-text);
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .rcard-more {
    position: absolute;
    right: -4px;
    bottom: 17px;
  }
</style>
