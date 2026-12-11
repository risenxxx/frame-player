<script lang="ts">
  /// An announcement's post: media on top, then the text and the list, and at most two actions in the
  /// footer. Opened from any surface, or by itself when an entry's `show.auto` says `post` — then it
  /// closes after `autoClose` seconds unless the pointer or the focus is on it.
  ///
  /// The player's own dialog shell (`Dialog`), so it is the same sheet as every other one in version
  /// 2. A video cannot play in the page (Skathi has no `<video>` and no frames of other pages): its
  /// poster carries a play mark, and pressing it plays the file in the player or opens YouTube in the
  /// browser (`playVideo`).
  import { closePost, playVideo, runAction, type Shown } from '$lib/announce.svelte';
  import { localise, type Block } from '$lib/announce/feed';
  import Dialog from '$lib/components/Dialog.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { loadFiles } from '$lib/player.svelte';
  import Md from './Md.svelte';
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
  const ordered = $derived(lead < 0 ? entry.post.blocks : [entry.post.blocks[lead], ...entry.post.blocks.filter((_, i) => i !== lead)]);
  /// The pointer or the focus is on the post: the countdown waits.
  let held = $state(false);
  let left = $state(0);

  $effect(() => {
    void shown.seq;
    left = shown.autoClose;
    if (left <= 0) return;
    const timer = setInterval(() => {
      if (held) return;
      left -= 1;
      if (left <= 0) closePost();
    }, 1000);
    return () => clearInterval(timer);
  });

  function play(block: Extract<Block, { type: 'video' }>) {
    playVideo(block, (url, subtitle) => void loadFiles(subtitle ? [url, subtitle] : [url]));
  }
</script>

<Dialog {title} variant="diag" scrollable onclose={closePost}>
  <div
    class="post"
    role="presentation"
    onmouseenter={() => (held = true)}
    onmouseleave={() => (held = false)}
    onfocusin={() => (held = true)}
    onfocusout={() => (held = false)}
  >
    {#if tag}<span class="post-tag">{tag}</span>{/if}
    {#each ordered as b, i (i)}
      {#if b.type === 'text'}
        <Md src={localise(b.md, lang)} />
      {:else if b.type === 'list'}
        <ul class="post-list">
          {#each localise(b.items, lang) as item, j (j)}
            <li><span class="post-dot" aria-hidden="true"></span>{item}</li>
          {/each}
        </ul>
      {:else if b.type === 'image'}
        <Thumb src={b.src} sha256={b.sha256} alt={localise(b.alt, lang)} class="post-media" />
      {:else if b.type === 'video'}
        <button class="post-video" aria-label={t('ann.play')} data-tip={t('ann.play')} onclick={() => play(b)}>
          <Thumb src={b.poster} sha256={b.posterSha256} alt="" class="post-media" />
          <span class="post-play" aria-hidden="true">
            <svg viewBox="0 0 12 14"><path fill="currentColor" d="M0 0l12 7-12 7z" /></svg>
          </span>
        </button>
      {/if}
    {/each}
  </div>
  {#snippet footer()}
    {#each entry.post.actions as action, i (i)}
      <button
        class={i === 0 && action.kind === 'open' ? 'btn-fill' : 'btn-quiet'}
        onclick={() => runAction(entry, action)}
      >
        {action.label ? localise(action.label, lang) : t('ann.not_now')}
      </button>
    {/each}
    {#if !entry.post.actions.length}
      <button class="btn-quiet" onclick={closePost}>{t('ann.close')}</button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .post {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-bottom: 4px;
  }

  .post-tag {
    align-self: flex-start;
    padding: 1px 10px;
    border-radius: 999px;
    background: rgba(var(--accent-hi-rgb), 0.2);
    color: var(--accent-text);
    font-size: 12px;
    line-height: 20px;
    font-weight: 500;
  }

  .post :global(.post-media) {
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: 10px;
  }

  .post-video {
    position: relative;
    display: block;
    width: 100%;
    padding: 0;
    border: none;
    border-radius: 10px;
    background: none;
    cursor: pointer;
  }

  .post-play {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 48px;
    height: 48px;
    margin: -24px 0 0 -24px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.62);
    color: #fff;
  }

  .post-video:hover .post-play {
    background: var(--accent);
    color: var(--on-accent);
  }

  .post-play svg {
    width: 15px;
    height: 17px;
    margin-left: 3px;
  }

  /* Skathi draws no list markers: each line has a dot of its own, on the first line of the text. */
  .post-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
    color: var(--fg2);
    font-size: 13px;
    line-height: 1.4;
  }

  .post-list li {
    display: flex;
    gap: 10px;
  }

  .post-dot {
    flex: none;
    width: 5px;
    height: 5px;
    margin-top: 7px;
    border-radius: 50%;
    background: var(--fg3);
  }
</style>
