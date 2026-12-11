<script lang="ts">
  /// The automatic announcement as a notification: bottom-right over the start screen. It closes
  /// itself after `autoClose` seconds, and the countdown waits while the pointer or the focus is on
  /// it. "Not now" and × close it for good — the badge goes with it, the title-bar button stays.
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
  let held = $state(false);

  $effect(() => {
    void shown.seq;
    let left = shown.autoClose;
    if (left <= 0) return;
    const timer = setInterval(() => {
      if (held) return;
      left -= 1;
      if (left <= 0) closeToast();
    }, 1000);
    return () => clearInterval(timer);
  });
</script>

<section
  class="ann-toast"
  aria-label={t('ann.region')}
  aria-live="polite"
  onmouseenter={() => (held = true)}
  onmouseleave={() => (held = false)}
  onfocusin={() => (held = true)}
  onfocusout={() => (held = false)}
>
  {#if thumb}
    <div class="ann-toast-im">
      <Thumb src={thumb.src} sha256={thumb.sha256} alt="" class="ann-toast-fill" />
      {#if video}
        <span class="ann-toast-pl" aria-hidden="true"><svg viewBox="0 0 12 14"><path fill="currentColor" d="M0 0l12 7-12 7z" /></svg></span>
      {/if}
    </div>
  {/if}
  <div class="ann-toast-body">
    <b>{localise(entry.post.title, lang)}</b>
    <small>{localise(entry.short, lang)}</small>
    <div class="ann-toast-row">
      <button class="btn-fill" onclick={() => openPost(entry)}>{t('ann.more')}</button>
      <button class="btn-quiet" onclick={() => dismiss(entry)}>{t('ann.not_now')}</button>
    </div>
  </div>
  <button class="ann-toast-x" aria-label={t('ann.close')} data-tip={t('ann.close')} onclick={() => dismiss(entry)}>
    <svg viewBox="0 0 10 10" aria-hidden="true"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10" /></svg>
  </button>
</section>

<style>
  .ann-toast {
    position: absolute;
    right: 20px;
    bottom: 20px;
    z-index: 60;
    display: flex;
    gap: 13px;
    width: 380px;
    max-width: calc(100% - 40px);
    padding: 13px 38px 14px 13px;
    border: 1px solid var(--line-hi);
    border-radius: 12px;
    background: var(--sheet);
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
    text-align: left;
  }

  .ann-toast-im {
    position: relative;
    flex: none;
    width: 104px;
    height: 78px;
    border-radius: 7px;
    overflow: hidden;
  }

  .ann-toast-im :global(.ann-toast-fill) {
    width: 100%;
    height: 100%;
  }

  .ann-toast-pl {
    position: absolute;
    left: 37px;
    top: 24px;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.62);
    color: #fff;
  }

  .ann-toast-pl svg {
    width: 11px;
    height: 11px;
    margin-left: 2px;
  }

  .ann-toast-body {
    min-width: 0;
    flex: 1;
  }

  b {
    display: block;
    font-weight: 500;
    font-size: 14px;
    line-height: 1.3;
    color: var(--fg);
  }

  small {
    display: block;
    margin-top: 3px;
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--fg2);
  }

  .ann-toast-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }

  .ann-toast-x {
    position: absolute;
    right: 10px;
    top: 10px;
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: none;
    color: var(--fg3);
    cursor: pointer;
  }

  .ann-toast-x:hover {
    background: var(--card-hover);
    color: var(--fg);
  }

  .ann-toast-x svg {
    width: 9px;
    height: 9px;
  }
</style>
