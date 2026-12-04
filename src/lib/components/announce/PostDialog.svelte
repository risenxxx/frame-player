<script lang="ts">
  /// An announcement's post: media on top, then the title with its tag, the
  /// text and the list, and at most two actions under a rule. Opened from any
  /// of the three surfaces, or by itself when an entry's `show.auto` says
  /// `post` — then it closes after `autoClose` seconds unless the pointer or
  /// the focus is on it, and a video started stops the count for good.
  ///
  /// Its own sheet rather than `Dialog`'s: the post has no head row, its
  /// close button sits over the picture. The backdrop keeps Dialog's two rules
  /// all the same — a press in the title strip moves the window, and only a
  /// click pressed *and* released on the backdrop closes.
  import { onMount } from 'svelte';
  import { closePost, runAction, type Shown } from '$lib/announce.svelte';
  import { localise } from '$lib/announce/feed';
  import { dragFromTitleStrip } from '$lib/chrome.svelte';
  import { blockContextMenu } from '$lib/dom';
  import { locale, t } from '$lib/i18n.svelte';
  import { playback, togglePause } from '$lib/playback.svelte';
  import { player } from '$lib/player.svelte';
  import Md from './Md.svelte';
  import PostVideo from './PostVideo.svelte';
  import Thumb from './Thumb.svelte';

  interface Props {
    shown: Shown;
  }
  let { shown }: Props = $props();

  const lang = $derived(locale());
  const entry = $derived(shown.entry);
  const title = $derived(localise(entry.post.title, lang));
  const tag = $derived(entry.tag ? localise(entry.tag, lang) : null);
  /// Media on top: the first picture or video leads, the rest follow in order.
  const lead = $derived(entry.post.blocks.findIndex((b) => b.type === 'image' || b.type === 'video'));
  const rest = $derived(entry.post.blocks.filter((_, i) => i !== lead));
  let counting = $state(true);

  let sheet = $state<HTMLElement | null>(null);
  let pressedOnBackdrop = false;
  let pressMovedWindow = false;

  onMount(() => {
    // The keyboard lands in the post, so Tab walks its buttons first.
    sheet?.focus();
  });

  function started() {
    counting = false;
    if (player.hasFile && !playback.paused) togglePause();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    // Before the player's own Escape (which would leave fullscreen or close
    // something under the post).
    e.preventDefault();
    e.stopImmediatePropagation();
    closePost();
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="post-backdrop"
  role="presentation"
  onmousedown={(e) => {
    pressedOnBackdrop = e.target === e.currentTarget;
    pressMovedWindow = dragFromTitleStrip(e);
  }}
  onclick={(e) => {
    const close = pressedOnBackdrop && !pressMovedWindow && e.target === e.currentTarget;
    pressedOnBackdrop = false;
    pressMovedWindow = false;
    if (close) closePost();
  }}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
>
  <div class="sheet" role="dialog" aria-modal="true" aria-label={title} tabindex="-1" bind:this={sheet} onclick={(e) => e.stopPropagation()}>
    <div class="sc scrollable">
      {#if lead >= 0}
        {@const b = entry.post.blocks[lead]}
        {#if b.type === 'image'}
          <div class="med">
            <Thumb src={b.src} sha256={b.sha256} alt={localise(b.alt, lang)} class="med-fill" />
          </div>
        {:else if b.type === 'video'}
          <PostVideo block={b} {lang} {title} onstart={started} />
        {/if}
      {/if}
      <div class="tx">
        <h2>{title}{#if tag}<span class="tag">{tag}</span>{/if}</h2>
        {#each rest as b, i (i)}
          {#if b.type === 'text'}
            <Md src={localise(b.md, lang)} />
          {:else if b.type === 'list'}
            <ul>
              {#each localise(b.items, lang) as item, j (j)}<li>{item}</li>{/each}
            </ul>
          {:else if b.type === 'image'}
            <div class="med inline">
              <Thumb src={b.src} sha256={b.sha256} alt={localise(b.alt, lang)} class="med-fill" />
            </div>
          {:else if b.type === 'video'}
            <div class="inline-video">
              <PostVideo block={b} {lang} {title} onstart={started} />
            </div>
          {/if}
        {/each}
      </div>
    </div>
    {#if entry.post.actions.length}
      <div class="ft">
        {#each entry.post.actions as action, i (i)}
          <button class:amb={i === 0 && action.kind === 'open'} class:ghost={i > 0 || action.kind === 'dismiss'} onclick={() => runAction(entry, action)}>
            {action.label ? localise(action.label, lang) : t('ann.not_now')}
          </button>
        {/each}
      </div>
    {:else}
      <div class="ft-space"></div>
    {/if}
    <button class="x" aria-label={t('ann.close')} data-tip={t('ann.close')} onclick={closePost}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10" /></svg>
    </button>
    {#if shown.autoClose > 0 && counting}
      {#key shown.seq}
        <div class="cd" style:animation-duration="{shown.autoClose}s" onanimationend={closePost}></div>
      {/key}
    {/if}
  </div>
</div>

<style>
  .post-backdrop {
    position: fixed;
    inset: 0;
    z-index: 72;
    display: grid;
    place-items: center;
    /* The same inset as the settings sheet: clears the 48px title bar. */
    padding: 56px 24px;
    background: rgba(0, 0, 0, 0.5);
  }

  .sheet {
    position: relative;
    width: min(600px, 100%);
    max-height: 100%;
    display: flex;
    flex-direction: column;
    border-radius: 14px;
    border: 1px solid rgba(255, 255, 255, 0.09);
    background: #101016;
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
    overflow: hidden;
    outline: none;
    text-align: left;
    animation: post-in 0.2s ease;
  }

  @keyframes post-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  .sc {
    overflow-y: auto;
    min-height: 0;
  }

  .med {
    position: relative;
    aspect-ratio: 16 / 9;
    max-height: 300px;
    width: 100%;
    background: #000;
    overflow: hidden;
  }

  .med.inline {
    border-radius: 10px;
    margin: 4px 0 12px;
  }

  .inline-video {
    margin: 4px 0 12px;
    border-radius: 10px;
    overflow: hidden;
  }

  .med :global(.med-fill) {
    position: absolute;
    inset: 0;
  }

  .tx {
    padding: 18px 24px 6px;
  }

  h2 {
    font-size: 21px;
    font-weight: 600;
    line-height: 1.2;
    margin: 0 0 8px;
    letter-spacing: -0.005em;
    color: #e8e8ec;
  }

  .tag {
    display: inline-block;
    vertical-align: 3px;
    margin-left: 8px;
    background: linear-gradient(100deg, #f5a24b, #dd5426);
    color: #241003;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 500;
    padding: 2px 9px;
    line-height: 16px;
    letter-spacing: 0;
  }

  ul {
    color: #c3c3cd;
    font-size: 14px;
    line-height: 1.45;
    margin: 0 0 10px;
    padding-left: 18px;
  }

  li {
    margin-bottom: 4px;
  }

  li::marker {
    color: #f59a3e;
  }

  .ft {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    padding: 14px 24px 18px;
    flex: none;
  }

  .ft-space {
    height: 14px;
  }

  .ft button {
    border: 0;
    border-radius: 7px;
    font-size: 14px;
    padding: 9px 18px;
    cursor: pointer;
  }

  .amb {
    background: linear-gradient(100deg, #f5a24b, #dd5426);
    color: #241003;
    font-weight: 500;
  }

  .amb:hover {
    filter: brightness(1.1);
  }

  .ghost {
    background: none;
    color: #b9b9c3;
  }

  .ghost:hover {
    color: #fff;
    background: rgba(255, 255, 255, 0.08);
  }

  .x {
    position: absolute;
    z-index: 3;
    right: 12px;
    top: 12px;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: 0;
    background: rgba(0, 0, 0, 0.6);
    color: #fff;
    display: grid;
    place-items: center;
    padding: 0;
    cursor: pointer;
  }

  .x:hover {
    background: rgba(40, 40, 52, 0.9);
  }

  .x svg {
    width: 10px;
    height: 10px;
  }

  .cd {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 2px;
    background: #f59a3e;
    transform-origin: left;
    animation: post-cd linear forwards;
  }

  .sheet:hover .cd,
  .sheet:focus-within .cd {
    animation-play-state: paused;
  }

  @keyframes post-cd {
    to {
      transform: scaleX(0);
    }
  }
</style>
