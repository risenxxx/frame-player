<script lang="ts">
  /// What the open file actually is: container, codecs, color, decoder — plus
  /// the swarm, when the bytes are arriving over BitTorrent.
  ///
  /// A live readout rather than a snapshot, which is why the refresh timer is
  /// owned here and not by whoever opens the panel: `video-bitrate` is a rolling
  /// average of recent packets, so it is simply absent for the first seconds of
  /// a file and drifts afterwards. Mounting *is* opening — the caller renders
  /// this component only while the panel is up, so the effect's lifetime is the
  /// panel's and nothing has to be torn down by hand.
  import Dialog from '$lib/components/Dialog.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import {
    colorLine,
    isHdr,
    loadMediaInfo,
    overallBitrate,
    type MediaInfo,
  } from '$lib/mediainfo';
  import { showOsd } from '$lib/osd.svelte';
  import { plainLine } from '$lib/parts';
  import { player } from '$lib/player.svelte';
  import { stalls } from '$lib/stall.svelte';
  import { torrent } from '$lib/torrent.svelte';
  import { fmtFps, fmtRate, fmtSize, fmtSpeed } from '$lib/units';

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  let mediaInfo = $state<MediaInfo | null>(null);

  /// The largest desync seen since this file opened. A stall of the picture is
  /// a step in `avsync` that mpv then works off over the next few seconds, so
  /// the current value is almost always back to nothing by the time it is read.
  /// Only ever as good as the panel's own uptime, unlike the drop counters —
  /// which is exactly why those live in `player` and this does not: a peak is
  /// worth having when you are watching for one, an event has to be caught
  /// whether anybody was watching or not.
  let worstSync = $state(0);
  /// Refreshed with the readings, so "47 s ago" ticks with the panel rather
  /// than needing a clock of its own.
  let now = $state(Date.now());

  $effect(() => {
    void refreshInfo();
    const timer = setInterval(() => void refreshInfo(), 1000);
    return () => clearInterval(timer);
  });

  // The peak belongs to one file. Nothing else here is remembered across a file
  // change, so this must not be either.
  $effect(() => {
    void player.filePath;
    worstSync = 0;
  });

  async function refreshInfo() {
    if (!player.hasFile) {
      mediaInfo = null;
      return;
    }
    const info = await loadMediaInfo().catch(() => null);
    mediaInfo = info;
    now = Date.now();

    const avsync = info?.playback.avsync;
    if (avsync !== null && avsync !== undefined) worstSync = Math.max(worstSync, Math.abs(avsync));
  }

  /// The last time this process was stopped, and the worst it has been.
  ///
  /// "Nothing" is a real answer here rather than a missing value, and is said
  /// out loud: a quiet watchdog beside a drop counter that moved is what points
  /// at mpv rather than at the machine.
  function stallLine(): Value {
    if (!stalls.last) return t('info.stall_none');
    const secs = Math.max(0, Math.round((now - stalls.last.at) / 1000));
    return [t('info.stall_last', { ms: stalls.last.ms, secs }), t('info.max_ms', { max: stalls.worst })];
  }

  /// A drop counter and, when something has actually been lost, how long ago.
  function counter(drops: { count: number; last: { delta: number; at: number } | null }): Value {
    if (!drops.last) return String(drops.count);
    const secs = Math.max(0, Math.round((now - drops.last.at) / 1000));
    return [String(drops.count), t('info.moved', { delta: drops.last.delta, secs })];
  }
  /// A value is one string, or the parts of a line (`Parts`; joined as text for the clipboard).
  type Value = string | string[];
  interface Section {
    title: string;
    rows: [label: string, value: Value][];
  }

  /// A row with nothing in it is worse than a missing row: half of these
  /// properties are simply absent depending on the container, the codec and
  /// how long the file has been playing. A section without rows goes with them.
  function section(title: string, rows: [string, Value | null | undefined][]): Section {
    return { title, rows: rows.filter((r): r is [string, Value] => !!r[1] && r[1].length > 0) };
  }

  const sections = $derived.by((): Section[] => {
    const info = mediaInfo;
    if (!info) return [];
    const overall = overallBitrate(info);
    const ts = torrent.status && torrent.status.state !== 'gone' ? torrent.status : null;
    return [
      section(t('info.file'), [
        [t('info.name'), player.filename],
        [t('info.container'), info.container?.toUpperCase()],
        [t('info.size'), info.size ? fmtSize(info.size) : null],
        [t('info.duration'), info.duration ? formatTime(info.duration) : null],
        [t('info.overall'), overall ? fmtRate(overall) : null],
      ]),
      section(t('info.video'), [
        [t('info.codec'), info.video.codec],
        [t('info.resolution'), info.video.width && info.video.height ? `${info.video.width} × ${info.video.height}` : null],
        [t('info.fps_label'), info.video.fps ? fmtFps(info.video.fps) : null],
        [t('info.bitrate'), info.video.bitrate ? fmtRate(info.video.bitrate) : null],
        [t('info.pixfmt'), info.video.pixelFormat],
        [isHdr(info.video) ? t('info.hdr') : t('info.color'), colorLine(info.video)],
        [t('info.peak'), info.video.maxLuma ? t('info.nits', { value: Math.round(info.video.maxLuma) }) : null],
        [
          t('info.decoding'),
          info.video.hwdec === 'no'
            ? t('info.decode_sw')
            : info.video.hwdec
              ? t('info.decode_hw', { name: info.video.hwdec })
              : null,
        ],
      ]),
      section(t('info.audio'), [
        [t('info.codec'), info.audio.codec],
        [t('info.lang'), info.audio.lang],
        [t('info.channels'), info.audio.channels],
        [t('info.samplerate'), info.audio.sampleRate ? t('info.khz', { value: info.audio.sampleRate / 1000 }) : null],
        [t('info.bitrate'), info.audio.bitrate ? fmtRate(info.audio.bitrate) : null],
      ]),
      // How it is going, as opposed to what it is. Deliberately below the two
      // track sections: this is a diagnosis and not part of identifying a
      // file, and the rows only mean anything while something is playing.
      section(t('info.playback'), [
        [
          t('info.avsync'),
          info.playback.avsync === null
            ? null
            : [
                t('info.seconds', { value: info.playback.avsync.toFixed(3) }),
                t('info.max_s', { max: worstSync.toFixed(3) }),
              ],
        ],
        [t('info.fps_actual'), info.playback.fpsActual ? fmtFps(info.playback.fpsActual) : null],
        [t('info.drop_decoder'), counter(player.dropDecoder)],
        [t('info.drop_vo'), counter(player.dropVo)],
        // Read together with the two rows above, never on its own: which of
        // them moved at the same moment is the whole diagnosis.
        [t('info.stalls'), stallLine()],
        [
          t('info.cache_ahead'),
          info.playback.cacheAhead === null ? null : t('info.seconds', { value: Math.round(info.playback.cacheAhead) }),
        ],
      ]),
      // Torrent state lives here rather than in chrome of its own: this panel
      // already answers "what is this and how is it being played", and where
      // the bytes are coming from is the same question.
      section(t('torrent.info'), [
        [t('torrent.info_peers'), ts && String(ts.peers)],
        [t('torrent.info_speed'), ts && fmtSpeed(ts.down_bps)],
        [t('torrent.info_downloaded'), ts?.file_size ? `${fmtSize(ts.file_done)} / ${fmtSize(ts.file_size)}` : null],
      ]),
    ].filter((s) => s.rows.length);
  });

  /// The panel as plain text, for pasting into a forum post or an issue: the
  /// rows the viewer is looking at, in their language.
  async function copyInfo() {
    const text = sections
      .map((s) => [s.title, ...s.rows.map(([label, value]) => `${label}: ${typeof value === 'string' ? value : plainLine(value)}`)].join('\n'))
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      showOsd(t('info.copied'));
    } catch (e) {
      console.warn('clipboard write failed:', e);
      showOsd(t('info.copy_failed'));
    }
  }
</script>

<Dialog title={t('info.title')} scrollable {onclose}>
  <!-- Selectable, unlike the rest of the interface (app-wide user-select:
       none): codec names and file names are what people copy out of here. -->
  <div class="info-body" data-selectable>
    {#each sections as s (s.title)}
      <div class="info-section">{s.title}</div>
      <div class="card-list">
        {#each s.rows as [label, value] (label)}
          <div class="info-row">
            <span class="info-label">{label}</span>
            <span class="info-value">{#if typeof value === 'string'}{value}{:else}<Parts line={value} wrap />{/if}</span>
          </div>
        {/each}
      </div>
    {/each}
  </div>
  {#snippet footer()}
    <span class="dlg-space"></span>
    <button class="btn-fill info-copy" disabled={!sections.length} onclick={() => void copyInfo()}>
      <Glyph name="copy" />{t('info.copy')}
    </button>
  {/snippet}
</Dialog>

<style>
  .info-body {
    user-select: text;
    -webkit-user-select: text;
  }

  button.info-copy {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .info-section {
    margin: 14px 2px 5px;
    color: var(--fg3);
    font-size: 13px;
    font-weight: 500;
  }

  .info-section:first-child {
    margin-top: 0;
  }

  .info-row {
    display: flex;
    gap: 16px;
    padding: 6px 0;
    border-top: 1px solid var(--line);
    font-size: 13px;
    line-height: 18px;
  }

  .info-row:first-child {
    border-top: none;
  }

  .info-label {
    flex: 0 0 36%;
    min-width: 0;
    color: var(--fg3);
  }

  /* Codec names and file names are long and arbitrary; the dialog has a fixed
     width, so this is the column that has to give. */
  .info-value {
    flex: 1;
    min-width: 0;
    color: var(--fg);
    overflow-wrap: anywhere;
  }
</style>
