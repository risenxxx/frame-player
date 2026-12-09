<script lang="ts">
  /// Settings → Audio: mpv's output rows and the player's own leveling.
  import { onMount } from 'svelte';
  import { t } from '$lib/i18n.svelte';
  import { VOLUME_MAX, applyAmplify, applyNormalize, player } from '$lib/player.svelte';
  import type { MpvSettings } from '$lib/settings/mpv-settings.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import MpvRows from '$lib/components/settings/MpvRows.svelte';

  interface Props {
    mpv: MpvSettings;
  }

  let { mpv }: Props = $props();

  // The output devices are mpv's list, and mpv is created on the first open:
  // opened before anything was played, this tab creates it to have one. Read
  // on every opening of the tab, because mpv may have started while the sheet
  // was open on another tab, after the sheet's own read found no list.
  onMount(() => void mpv.loadAudioDevices(true));

  const bitstream = $derived(Boolean(mpv.settingsValues['audio-spdif']));
</script>

<div class="set-group">{t('sec.audio_out')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="output" />
</div>

<div class="set-group">{t('sec.audio_volume')}</div>
<div class="set-panel">
  <!-- Kept by the player rather than written to mpv.conf, like the leveling
       below: the switch decides the ceiling of the keys and the wheel, and
       `volume-max` follows it. -->
  <SwitchRow
    id="set.amplify"
    hint={t('set.amplify_hint', { max: VOLUME_MAX })}
    on={player.amplify}
    onclick={() => applyAmplify(!player.amplify)}
  />
  <!-- Bitstream passthrough hands the receiver an undecoded stream, and a
       filter has nothing to attach to — so the switch says why it is
       unavailable rather than silently doing nothing. -->
  <SwitchRow
    id="set.normalize"
    hint={t(bitstream ? 'set.normalize_spdif' : 'set.normalize_hint')}
    on={player.normalize && !bitstream}
    disabled={bitstream}
    muted={bitstream}
    onclick={() => applyNormalize(!player.normalize)}
  />
  <MpvRows {mpv} group="volume" />
</div>

<div class="set-group">{t('sec.audio_track')}</div>
<div class="set-panel">
  <MpvRows {mpv} group="track" />
</div>
