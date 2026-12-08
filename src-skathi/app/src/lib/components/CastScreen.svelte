<script lang="ts">
  /// While the TV plays, this window is a remote — the picture is over there,
  /// so the video area becomes a status card.
  ///
  /// Opaque: mpv sits paused behind on the frame the cast started from, which
  /// the television has long moved past, so no part of it shows — not through
  /// the card, and not while the card is away for a fullscreen change (its
  /// ground is drawn once more under the whole interface, `sk-cast-ground` in
  /// shell/Root.svelte). It carries its own click handler because otherwise the
  /// gesture the player is built around — click to pause — simply stops
  /// existing the moment a cast starts.
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { cast, disconnectCast, castStateLabel } from '$lib/cast.svelte';
  import CastIcon from './CastIcon.svelte';
  import Parts from './Parts.svelte';

  interface Props {
    /// What is playing, by the same name the title bar shows.
    title: string;
    onclick: (e: MouseEvent) => void;
  }

  /// A double click is the picture's (`onVideoDblClick` on the page's root, where it bubbles): fullscreen,
  /// with the single click's pause still waiting cancelled before it reaches the television. The card had
  /// a handler of its own as well, and the two asked for fullscreen twice: in and straight back out.
  let { title, onclick }: Props = $props();
  const stateLine = $derived([
    cast.duration > 0 ? t('cast.position', { time: formatTime(cast.time), total: formatTime(cast.duration) }) : null,
    castStateLabel(),
  ]);
</script>

<!-- The status card covers the video area, so without a handler of its own
     the gesture the player is built around — click to pause — simply stops
     existing the moment a cast starts. It routes to the same deferred path
     as the video underneath. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- It stands for the picture in the drag too (`data-drag-surface`, read by
     `onVideoPointerDown`): a press on the card's ground or its words moves the
     window as a press on the picture does, the button keeps its own press.
     The words take no pointer (below), so a press on them is the box's. -->
<div
  class="overlay castscreen"
  data-drag-surface
  onclick={(e) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).closest('.castscreen-box'))
      return;
    onclick(e);
  }}
>
  <div class="castscreen-box" data-drag-surface>
    <span class="castscreen-on">
      <CastIcon kind={cast.kind ?? 'tv'} size={20} />
      <span class="castscreen-name">{cast.deviceName ?? ''}</span>
    </span>
    <span class="castscreen-title">{title}</span>
    <span class="castscreen-state"><Parts line={stateLine} wrap center /></span>
    <button
      class="btn-fill castscreen-off"
      onclick={(e) => {
        e.stopPropagation();
        void disconnectCast();
      }}
      ondblclick={(e) => e.stopPropagation()}
    >
      {t('cast.disconnect')}
    </button>
    {#if cast.volumeFixed}<span class="castscreen-note">{t('cast.volume_fixed')}</span>{/if}
    {#if cast.notice}<span class="castscreen-note">{cast.notice}</span>{/if}
  </div>
</div>

<style>
  /* Opaque, and the same colour as the ground under the interface
     (`sk-cast-ground`, shell/Root.svelte), which is what stays while the card
     is away for a fullscreen change. Until beta.86 it was 84 % with a blur,
     letting the paused frame ghost through as "what is on the TV"; it read as
     a stale picture, the more so in the transition, where it showed whole. */
  .overlay.castscreen {
    background: #08080c;
  }

  /* Between the two bars. */
  .castscreen-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    padding: var(--top-reach, 48px) 24px var(--bar-reach, 98px);
    color: var(--fg);
    text-align: center;
  }

  /* The words are the card's ground for a press: a drag started on the title
     moves the window, and a click on it is the box's click. */
  .castscreen-on,
  .castscreen-title,
  .castscreen-state,
  .castscreen-note {
    pointer-events: none;
  }

  .castscreen-on {
    display: flex;
    align-items: center;
    gap: 9px;
    color: var(--fg2);
    font-size: 14px;
  }

  .castscreen-title {
    max-width: min(720px, calc(var(--win-w) - 48px));
    font-size: 30px;
    line-height: 1.15;
    font-weight: 600;
    letter-spacing: var(--tight2);
    overflow-wrap: anywhere;
  }

  .castscreen-state {
    color: var(--fg2);
    font-size: 14px;
  }

  button.castscreen-off {
    margin-top: 8px;
  }

  .castscreen-note {
    max-width: min(440px, calc(var(--win-w) * 0.8));
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
  }

  @media (max-height: 420px) {
    .castscreen-box {
      gap: 4px;
    }

    .castscreen-title {
      font-size: 20px;
    }

    button.castscreen-off {
      margin-top: 2px;
      min-height: 30px;
      padding: 4px 12px;
      font-size: 13px;
    }
  }
</style>
