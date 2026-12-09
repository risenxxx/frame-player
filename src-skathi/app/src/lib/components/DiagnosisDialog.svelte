<script lang="ts">
  /// What a given television answers to the questions a cast already asks and
  /// throws away: our address on its subnet, the Chromecast port and handshake,
  /// the renderer's description and accepted formats, whether it offers Seek.
  ///
  /// A sheet rather than a panel inside the picker: the picker is 280px wide and
  /// scrolls, and eight lines of prose in there is a column of two-word
  /// fragments. It deliberately stops short of LAUNCH — answering a diagnostic
  /// question by starting an app on somebody's TV is a surprise.
  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import { spin } from '$lib/loop';
  import { checkLabel, checkNote, type CheckLine, type TvDevice } from '$lib/cast.svelte';


  interface Props {
    device: TvDevice | null;
    lines: CheckLine[];
    busy: string | null;
    onclose: () => void;
    onCopy: (device: TvDevice) => void;
  }

  let { device, lines, busy, onclose, onCopy }: Props = $props();

  /// A glyph of its own for each answer, so the state is not the colour's alone.
  const MARK = { ok: 'check', warn: 'warn', fail: 'cross', timeout: 'clock', info: 'info' } as const;
</script>

<Dialog
  title={device?.name ?? t('cast.diagnose_title')}
  label={t('cast.diagnose_title')}
  sub={[device?.ip, device && device.model !== device.name ? device.model : null]}
  variant="diag"
  {onclose}
>
  {#if busy}
    <div class="diag-waiting" role="status"><span class="loading-spin" {@attach spin}></span>{t('cast.diagnosing')}</div>
  {:else}
    <ul class="diag-list">
      {#each lines as check (check.id)}
        <li class="diag-line {check.state}">
          <Glyph name={MARK[check.state]} size={17} />
          <span class="diag-text">
            <span class="diag-name">{checkLabel(check)}</span>
            {#if checkNote(check)}
              <span class="diag-note-line">{checkNote(check)}</span>
            {/if}
            {#if check.detail}
              <span class="diag-detail">{check.detail}</span>
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  {/if}
  {#snippet footer()}
    <span class="dlg-note">{t('cast.diagnose_hint')}</span>
    <button
      class="btn-fill diag-copy"
      disabled={busy !== null || !lines.length}
      onclick={() => device && onCopy(device)}
    >
      <Glyph name="copy" />{t('cast.diagnose_copy')}
    </button>
  {/snippet}
</Dialog>

<style>
  .diag-waiting {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 0 12px;
    color: var(--fg2);
    font-size: 13px;
  }

  button.diag-copy {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .diag-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .diag-line {
    display: flex;
    gap: 12px;
    padding: 6px 2px;
    color: var(--fg3);
  }

  .diag-line > :global(.glyph) {
    margin-top: 1px;
  }

  .diag-line.ok > :global(.glyph) {
    color: var(--ok);
  }

  .diag-line.warn > :global(.glyph) {
    color: var(--warn);
  }

  .diag-line.fail > :global(.glyph),
  .diag-line.timeout > :global(.glyph) {
    color: var(--error);
  }

  .diag-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    font-size: 12.5px;
    line-height: 17px;
  }

  .diag-name {
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
  }

  /* Three strengths: the label, the sentence that explains it, and the raw
     answer from the device — which is data and reads as data. */
  .diag-note-line {
    color: var(--fg2);
  }

  .diag-detail {
    color: var(--fg3);
    font-size: 11.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    overflow-wrap: anywhere;
  }
</style>
