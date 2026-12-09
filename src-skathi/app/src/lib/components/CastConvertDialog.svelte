<script lang="ts">
  /// "Convert for the TV?" — offered when the television cannot decode the picture (the Cast
  /// ladder refused it for its video codec, or a DLNA renderer took the file and could not open
  /// it). It leads with why, then says what is converted and what it costs: a burst of full load
  /// while the whole film is encoded, a temporary copy the size of the film, and the computer
  /// serving the television for as long as it plays. The player stays as it was until the answer;
  /// Escape is "no".
  ///
  /// **Neither answer is the default button**: converting loads the machine and fills its disk,
  /// and a keystroke meant for something else must not start it.
  ///
  /// "Convert without asking" is a segmented choice of how far the yes reaches on this television —
  /// no further than this file (the default each time the dialog opens, as the VPN question's
  /// "remember" is off), files like this one, or every file — named values, so pills and not a list.
  /// A season cast to one television is asked about at its first episode only when the viewer says
  /// so, never silently; the line under the pills says what the pick covers, with the codec and size
  /// of the file open now. It is about the yes alone — a cancel is not remembered, so nothing ever
  /// stops a cast without a word.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import type { ConvertScope } from '$lib/cast.svelte';
  import type { Track } from '$lib/player.svelte';

  interface Props {
    /// The television's name, as its row says it.
    device: string;
    /// Why it cannot play the file as it is.
    reason: string;
    /// A subtitle is on in the player, and a converted picture carries none.
    subtitles: boolean;
    /// The film's own sound tracks, offered while the selected one is a dub from a separate file —
    /// which a conversion cannot carry, and which the dialog would otherwise leave no way to change,
    /// since it holds the player's own track menu out of reach. Empty when no choice is needed.
    ownAudio: readonly Track[];
    onPickAudio: (track: Track) => void;
    onAnswer: (convert: boolean, remember: ConvertScope | null) => void;
    /// This file's kind as a remembered yes would hold it ("MPEG-4 up to 720p"), or `null` when mpv
    /// gave no picture size, which such a yes is bounded by (`convert-memory.ts`) — then "files like
    /// this" is not offered rather than offered and ignored; "all files" needs no size.
    kind: string | null;
  }

  let { device, reason, subtitles, ownAudio, onPickAudio, onAnswer, kind }: Props = $props();

  let remember = $state<ConvertScope | null>(null);
  const scopes = $derived<[ConvertScope | null, string][]>([
    [null, t('cast.convert_scope_ask')],
    ...(kind === null ? [] : [['kind', t('cast.convert_scope_kind')] as [ConvertScope, string]]),
    ['device', t('cast.convert_scope_device')],
  ]);
</script>

<Dialog title={t('cast.convert_title')} variant="link" onclose={() => onAnswer(false, null)}>
  <div class="convert-device">{device}</div>
  <div class="convert-reason">{reason}</div>
  <div class="convert-body">{t('cast.convert_what')}</div>
  {#if subtitles}<div class="convert-body">{t('cast.convert_no_subs')}</div>{/if}
  {#if ownAudio.length}
    <div class="convert-body">{t('cast.convert_external_audio')}. {t('cast.convert_pick_audio')}</div>
    <div class="convert-audio">
      {#each ownAudio as track (track.id)}
        <button class="btn-outline btn-sm" onclick={() => onPickAudio(track)}><Parts line={track.parts ?? [track.label]} /></button>
      {/each}
    </div>
  {/if}
  <div class="note wait"><Glyph name="warn" />{t('cast.convert_cost')}</div>
  <div class="convert-remember">
    <div class="convert-remember-label" id="convert-remember-label">{t('cast.convert_remember')}</div>
    <div class="segmented" role="radiogroup" aria-labelledby="convert-remember-label">
      {#each scopes as [value, label] (value ?? 'ask')}
        <button
          class="segopt"
          class:sel={remember === value}
          role="radio"
          aria-checked={remember === value}
          onclick={() => (remember = value)}
        >{label}</button>
      {/each}
    </div>
    {#if remember === 'kind' && kind !== null}
      <div class="convert-remember-hint">{t('cast.convert_scope_kind_hint', { kind })}</div>
    {:else if remember === 'device'}
      <div class="convert-remember-hint">{t('cast.convert_scope_device_hint')}</div>
    {/if}
  </div>
  {#snippet footer()}
    <button class="btn-outline" onclick={() => onAnswer(false, null)}>{t('cast.convert_cancel')}</button>
    <span class="dlg-space"></span>
    <button class="btn-fill" onclick={() => onAnswer(true, remember === 'kind' && kind === null ? null : remember)}>{t('cast.convert_accept')}</button>
  {/snippet}
</Dialog>

<style>
  .convert-device {
    margin-bottom: 6px;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .convert-reason {
    margin-bottom: 10px;
    color: var(--fg);
    font-size: 13.5px;
    line-height: 1.45;
  }

  .convert-audio {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 12px;
  }

  .convert-remember {
    margin-top: 14px;
  }

  .convert-remember-label {
    margin-bottom: 8px;
    color: var(--fg);
    font-size: 13.5px;
  }

  .convert-remember-hint {
    margin-top: 8px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 1.45;
  }

  .convert-body {
    margin-bottom: 12px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
  }
</style>
