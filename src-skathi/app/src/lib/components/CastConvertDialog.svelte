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
  /// "Don't ask again for this TV and this kind of file" is a switch, off each time the dialog
  /// opens, as the VPN question's "remember" is: a season cast to one television is asked about at
  /// its first episode only when the viewer says so, never silently. It is about the yes alone — a
  /// cancel is not remembered, so nothing ever stops a cast without a word.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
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
    onAnswer: (convert: boolean, remember: boolean) => void;
    /// The answer can be remembered: false when mpv gave no picture size, which a remembered yes is
    /// bounded by (`convert-memory.ts`) — the switch is not shown rather than shown and ignored.
    rememberable: boolean;
  }

  let { device, reason, subtitles, ownAudio, onPickAudio, onAnswer, rememberable }: Props = $props();

  let remember = $state(false);
</script>

<Dialog title={t('cast.convert_title')} variant="link" onclose={() => onAnswer(false, false)}>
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
  {#if rememberable}
    <div class="convert-remember">
      <button
        class="switch"
        class:on={remember}
        role="switch"
        aria-checked={remember}
        aria-label={t('cast.convert_remember')}
        onclick={() => (remember = !remember)}
      ><span class="switch-knob"></span></button>
      <span>{t('cast.convert_remember')}</span>
    </div>
  {/if}
  {#snippet footer()}
    <button class="btn-outline" onclick={() => onAnswer(false, false)}>{t('cast.convert_cancel')}</button>
    <span class="dlg-space"></span>
    <button class="btn-fill" onclick={() => onAnswer(true, rememberable && remember)}>{t('cast.convert_accept')}</button>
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
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    color: var(--fg);
    font-size: 13.5px;
  }

  .convert-body {
    margin-bottom: 12px;
    color: var(--fg2);
    font-size: 13.5px;
    line-height: 1.45;
  }
</style>
