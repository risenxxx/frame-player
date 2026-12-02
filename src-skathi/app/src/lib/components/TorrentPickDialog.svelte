<script lang="ts">
  /// Which file of a multi-video torrent to play.
  ///
  /// The rest still become queue entries, which is free: nothing is downloaded
  /// until mpv reads one (see torrent/mod.rs).
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { displayName, formatTime } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import { torrentVideos, type TorrentFile, type TorrentInfo } from '$lib/torrent.svelte';
  import { baseName } from '$lib/format';
  import { fmtSize } from '$lib/units';

  interface Props {
    info: TorrentInfo;
    /// Positions per file, read once when the panel opens rather than per row:
    /// a season is nine names that differ by two characters, and "which one was
    /// I on" is the actual question being asked of this list.
    positions: Record<number, { pos: number; dur: number }>;
    /// Episodes watched to the end, by file name.
    ///
    /// **Not derivable from `positions`**: a finished video has its position
    /// *deleted*, which is what takes it out of "continue watching" and is
    /// exactly why the torrent store keeps this list. Without it the two states
    /// a viewer needs to tell apart — seen, and never opened — look identical.
    finished: Set<string>;
    onclose: () => void;
    onPick: (info: TorrentInfo, file: TorrentFile) => void;
  }

  let { info, positions, finished, onclose, onPick }: Props = $props();

  const videos = $derived(torrentVideos(info));
  const watched = $derived(videos.filter((f) => finished.has(baseName(f.path))).length);
  /// The one that was left unfinished, the last of them if there are several.
  const started = $derived(videos.filter((f) => positions[f.index] && !finished.has(baseName(f.path))).at(-1));
</script>

<Dialog
  title={info.name ?? t('torrent.pick_title')}
  label={t('torrent.pick_title')}
  variant="link"
  sub={t('torrent.pick_hint')}
  {onclose}
>
  <div class="torrent-files">
    {#each videos as file (file.index)}
      {@const seen = positions[file.index]}
      {@const done = finished.has(baseName(file.path))}
      <button
        class="torrent-file"
        class:started={!!seen}
        class:done
        data-tip={file.path}
        onclick={() => onPick(info, file)}
      >
        <!-- A mark rather than a word: the row is already three columns of
             text, and the one thing it has to answer at a glance is which of
             nine near-identical names has been seen. -->
        <span class="torrent-file-mark" class:on={!!seen}>
          <Glyph name={done ? 'check' : 'play'} size={15} />
        </span>
        <span class="torrent-file-name">{displayName(file.path)}</span>
        {#if seen && seen.dur > 0}
          <span class="torrent-file-bar"><span style="width: {Math.min(100, (seen.pos / seen.dur) * 100)}%"></span></span>
          <span class="torrent-file-left">
            {t('start.remaining', { time: formatTime(Math.max(0, seen.dur - seen.pos)) })}
          </span>
        {/if}
        <span class="torrent-file-size">{fmtSize(file.size)}</span>
      </button>
    {/each}
  </div>
  {#snippet footer()}
    <span class="dlg-note">{t('torrent.pick_seen', { seen: watched, total: videos.length })}</span>
    {#if started}
      {@const file = started}
      <button class="primary torrent-go" onclick={() => onPick(info, file)}>
        <Glyph name="play" /><span class="torrent-go-name">{t('torrent.pick_continue', { name: displayName(file.path) })}</span>
      </button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .torrent-files {
    display: flex;
    flex-direction: column;
    margin: 0 -8px;
  }

  .torrent-file {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 36px;
    padding: 6px 10px;
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .torrent-file:hover {
    background: var(--hover);
  }

  .torrent-file.started {
    background: rgba(var(--accent-rgb), 0.13);
  }

  .torrent-file-name {
    /* Both halves are needed: a flex item defaults to `min-width: auto` and so
       never shrinks below its content, and the ellipsis then never fires. */
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* A finished one reads quieter: the list has three states and the eye should
     be able to sort them without reading a word. */
  .torrent-file.done .torrent-file-name {
    color: var(--fg3);
  }

  .torrent-file-mark {
    flex: none;
    color: var(--fg3);
  }

  .torrent-file.done .torrent-file-mark {
    color: var(--ok);
  }

  .torrent-file-mark.on {
    color: var(--accent-hi);
  }

  .torrent-file-bar {
    flex: none;
    width: 64px;
    height: 3px;
    border-radius: 2px;
    overflow: hidden;
    background: var(--fill);
  }

  .torrent-file-bar > span {
    display: block;
    height: 100%;
    background: var(--accent-hi);
  }

  .torrent-file-left,
  .torrent-file-size {
    flex: none;
    color: var(--fg3);
    font-size: 12.5px;
  }

  .torrent-file-left {
    color: var(--accent-text);
  }

  button.torrent-go {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
  }

  .torrent-go-name {
    min-width: 0;
    max-width: 300px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
