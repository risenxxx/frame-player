<script lang="ts">
  /// The automatic announcement as a notification: bottom-right over the start
  /// screen, on the window's 20px edge. It closes itself after `autoClose`
  /// seconds (the bar under it), and the countdown stops while the pointer or
  /// the focus is on it. "Not now" and × close it for good — the badge goes
  /// with it, the title-bar button stays.
  import { closeToast, dismiss, openPost, type Shown } from '$lib/announce.svelte';
  import { localise, thumbnail } from '$lib/announce/feed';
  import { locale, t } from '$lib/i18n.svelte';
  import Thumb from './Thumb.svelte';

  interface Props {
    shown: Shown;
  }
  let { shown }: Props = $props();

  const lang = $derived(locale());
  const entry = $derived(shown.entry);
  const thumb = $derived(thumbnail(entry));
  const video = $derived(entry.post.blocks.some((b) => b.type === 'video'));
</script>

<section class="toast afloat" aria-label={t('ann.region')} aria-live="polite">
  <div class="bd" class:no-thumb={!thumb}>
    {#if thumb}
      <div class="im">
        <Thumb src={thumb.src} sha256={thumb.sha256} alt="" class="im-fill" />
        {#if video}
          <span class="pl" aria-hidden="true"><svg viewBox="0 0 12 14"><path fill="currentColor" d="M0 0l12 7-12 7z" /></svg></span>
        {/if}
      </div>
    {/if}
    <div class="body">
      <b>{localise(entry.post.title, lang)}</b>
      <small>{localise(entry.short, lang)}</small>
      <div class="row">
        <button class="amb" onclick={() => openPost(entry)}>{t('ann.more')}</button>
        <button class="ghost" onclick={() => dismiss(entry)}>{t('ann.not_now')}</button>
      </div>
    </div>
  </div>
  <button class="x" aria-label={t('ann.close')} data-tip={t('ann.close')} onclick={() => dismiss(entry)}>
    <svg viewBox="0 0 10 10" aria-hidden="true"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10" /></svg>
  </button>
  {#if shown.autoClose > 0}
    {#key shown.seq}
      <div class="cd" style:animation-duration="{shown.autoClose}s" onanimationend={closeToast}></div>
    {/key}
  {/if}
</section>

<style>
  .toast {
    position: absolute;
    right: 20px;
    bottom: 20px;
    z-index: 60;
    width: 372px;
    max-width: calc(100% - 40px);
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 12px;
    overflow: hidden;
    background: rgba(22, 22, 30, 0.98);
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
    text-align: left;
    animation: toast-in 0.25s ease;
  }

  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  .bd {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    gap: 13px;
    padding: 13px 38px 14px 13px;
  }

  .bd.no-thumb {
    grid-template-columns: minmax(0, 1fr);
    padding-left: 16px;
  }

  .im {
    position: relative;
    min-height: 78px;
    border-radius: 7px;
    overflow: hidden;
  }

  .im :global(.im-fill) {
    position: absolute;
    inset: 0;
  }

  .pl {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 30px;
    height: 30px;
    transform: translate(-50%, -50%);
    border-radius: 50%;
    background: rgba(12, 10, 12, 0.74);
    color: #fff;
    display: grid;
    place-items: center;
  }

  .pl svg {
    width: 11px;
    height: 11px;
    margin-left: 2px;
  }

  b {
    display: block;
    font-weight: 500;
    font-size: 14.5px;
    line-height: 1.3;
    color: #e8e8ec;
  }

  small {
    display: block;
    font-size: 12.5px;
    color: #9a9aa5;
    margin-top: 3px;
    line-height: 1.4;
  }

  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
  }

  .row button {
    border: 0;
    border-radius: 7px;
    font-size: 13px;
    padding: 7px 14px;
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
    padding-inline: 8px;
  }

  .ghost:hover {
    color: #fff;
    background: rgba(255, 255, 255, 0.08);
  }

  .x {
    position: absolute;
    right: 10px;
    top: 10px;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 0;
    background: none;
    color: #9a9aa5;
    display: grid;
    place-items: center;
    padding: 0;
    cursor: pointer;
  }

  .x:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
  }

  .x svg {
    width: 9px;
    height: 9px;
  }

  .cd {
    height: 2px;
    background: #f59a3e;
    transform-origin: left;
    animation: toast-cd linear forwards;
  }

  .toast:hover .cd,
  .toast:focus-within .cd {
    animation-play-state: paused;
  }

  @keyframes toast-cd {
    to {
      transform: scaleX(0);
    }
  }
</style>
