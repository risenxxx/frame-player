<script lang="ts">
  /// What a viewer is told when the film on their screen is not the room's.
  ///
  /// Two moments, one place. **Asking**: a film opened in a room is either "the
  /// room watches this now" or "let me check something", and only the viewer
  /// knows which (`sync.ask`). **Saying**: a viewer on a film of their own —
  /// chosen, or left on after "Just me" — sees what the room is watching and
  /// the way back to it, instead of a room panel that quietly describes a film
  /// they are not watching (`wire.elsewhere`).
  ///
  /// Top centre, under the bar: the corners belong to the OSD (left) and to the
  /// room and torrent chips (right). The question stays up through the idle
  /// fade — it is waiting for an answer — and the statement fades with the
  /// chrome, because it is true for as long as the viewer chooses it to be.
  import { faded } from '$lib/faded.svelte';
  import { joinList, t } from '$lib/i18n.svelte';
  import { backToRoom, keepToMyself, shareHere, sync } from '$lib/sync/apply.svelte';
  import { wire } from '$lib/sync/wire.svelte';

  interface Props {
    idle: boolean;
  }

  let { idle }: Props = $props();

  const asking = $derived(wire.on && sync.ask !== null);
  const elsewhere = $derived(wire.on && !asking && wire.elsewhere);
  const room = $derived(sync.roomTitle);
  /// Off the page once faded, not only transparent: an invisible button must
  /// not take a Tab and an Enter.
  const gone = faded(() => idle);
</script>

{#if asking && sync.ask}
  <div class="room-notice afloat" role="dialog" aria-label={t('sync.ask_title')}>
    <div class="room-notice-title">{t('sync.ask_title')}</div>
    {#if room}<div class="room-notice-sub">{t('sync.ask_room', { title: room })}</div>{/if}
    {#if sync.ask.cannot.length}
      <div class="room-notice-warn">{t('sync.cannot_open', { names: joinList(sync.ask.cannot) })}</div>
    {/if}
    <div class="room-notice-actions">
      <button class="primary" onclick={() => void shareHere()}>{t('sync.show_everyone')}</button>
      <button class="btn-outline" onclick={keepToMyself}>{t('sync.just_me')}</button>
    </div>
  </div>
{:else if elsewhere}
  <div class="room-notice afloat" class:hidden={idle} class:gone={gone.on}>
    <div class="room-notice-title">{t('sync.elsewhere')}</div>
    {#if room}<div class="room-notice-sub">{t('sync.elsewhere_room', { title: room })}</div>{/if}
    {#if sync.canGoBack || wire.mayDrive}
      <div class="room-notice-actions">
        {#if sync.canGoBack}
          <button class="btn-outline" onclick={backToRoom}>{t('sync.back_to_room')}</button>
        {/if}
        {#if wire.mayDrive}
          <button class="btn-outline" onclick={() => void shareHere()}>{t('sync.show_everyone')}</button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .room-notice {
    position: absolute;
    top: 58px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-width: min(440px, calc(100vw - 32px));
    padding: 10px 13px 11px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 10px;
    background: rgba(16, 16, 22, 0.9);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
    color: #e8e8ec;
    font-size: 13px;
    transition: opacity 0.25s ease;
  }

  /* Faded with the chrome, and out of the way of the pointer while it is. */
  .room-notice.hidden {
    opacity: 0;
    pointer-events: none;
  }

  .room-notice.gone {
    visibility: hidden;
  }

  .room-notice-title {
    line-height: 1.3;
  }

  .room-notice-sub,
  .room-notice-warn {
    font-size: 12px;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .room-notice-sub {
    color: #9a9aa6;
  }

  .room-notice-warn {
    color: #fbbf24;
  }

  .room-notice-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 7px;
  }

  /* Two classes against the shared button rules (0,1,1). */
  .room-notice-actions .primary,
  .room-notice-actions .btn-outline {
    height: 28px;
    padding: 0 12px;
    font-size: 12.5px;
  }
</style>
