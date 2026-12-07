<script lang="ts">
  /// The issue report, shown before anything can be done with it.
  ///
  /// The text in the box is the text the buttons act on — the same
  /// string, already redacted — so what the viewer reads is exactly what is
  /// copied, saved or attached. The issue button sends none of it: it opens a
  /// new issue with the version and the OS and asks for the report.
  /// Saving is offered only where the host can write the file.
  ///
  /// The verbose switch serves a sequence: turn it on, close this, reproduce
  /// the problem, open this again. "Open folder" shows the log files
  /// themselves (the host's and mpv's), for the rare report that needs more
  /// than their tails; it is a row of its own, since a fourth button does not
  /// fit the bottom row.
  /// Opening the dialog *is* collecting, so the second visit has the detail.
  import { openUrl, revealItemInDir } from '$host/app';
  import { save } from '$host/dialogs';
  import { canSaveReport, diagSave } from '$host/diagnostics';

  import Dialog from '$lib/components/Dialog.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import {
    buildReport,
    debugLog,
    issueUrl,
    reportFileName,
    setDebugLog,
    type Report,
  } from '$lib/report.svelte';

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  let report = $state<Report | null>(null);
  let busy = $state(false);
  /// Why is the console's business: the viewer is told that it did not work.
  let failed = $state(false);
  /// Set once a file has been written, so the issue button can say which one
  /// to attach.
  let savedAs = $state<string | null>(null);

  $effect(() => {
    void collect();
  });

  async function collect() {
    busy = true;
    failed = false;
    try {
      report = await buildReport();
    } catch (e) {
      console.error('report:', e);
      failed = true;
    } finally {
      busy = false;
    }
  }

  async function toggleVerbose() {
    await setDebugLog(!debugLog.on);
    // The report says whether the verbose log is on, so it is collected again
    // rather than left contradicting the switch above it.
    await collect();
  }

  async function copy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.text);
      showOsd(t('report.copied'));
    } catch (e) {
      console.warn('clipboard write failed:', e);
      showOsd(t('report.copy_failed'));
    }
  }

  async function saveFile() {
    if (!report) return;
    const path = await save({
      defaultPath: reportFileName(),
      filters: [{ name: t('report.file_kind'), extensions: ['txt'] }],
    }).catch(() => null);
    if (!path) return;
    try {
      await diagSave({ path, text: report.text });
      savedAs = path.split(/[\\/]/).pop() ?? path;
      showOsd(t('report.saved'), { sub: savedAs });
    } catch (e) {
      console.warn('report save failed:', e);
      showOsd(t('report.save_failed'), { sub: String(e) });
    }
  }

  function openIssue() {
    if (!report) return;
    void openUrl(issueUrl(report)).catch((e) => console.warn('open issue failed:', e));
  }

  function openLogs() {
    if (!report?.logFile) return;
    void revealItemInDir(report.logFile).catch((e) => console.warn('open log folder failed:', e));
  }

  const sinceLabel = $derived(
    debugLog.since
      ? new Date(debugLog.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '',
  );
</script>

<Dialog title={t('report.title')} scrollable {onclose}>
  <p class="report-intro">{t('report.intro')}</p>

  {#if report}
    {#if !report.logs}
      <div class="note wait report-part"><Glyph name="info" />{t('report.partial')}</div>
    {/if}
    <pre class="report-text" data-selectable class:stale={busy}>{report.text}</pre>
  {:else if failed}
    <div class="note bad report-part" role="alert"><Glyph name="warn" />{t('report.failed')}</div>
  {:else}
    <p class="report-intro" role="status">{t('report.collecting')}</p>
  {/if}

  <p class="report-note">{t('report.privacy')}</p>

  <div class="row-toggle report-verbose">
    <div class="row-text">
      <div class="setting-label">{t('report.verbose')}</div>
      <div class="setting-hint">
        {#if debugLog.on}
          {t(debugLog.fromEnv ? 'report.verbose_on_env' : 'report.verbose_on', { time: sinceLabel })}
        {:else}
          {t('report.verbose_hint')}
        {/if}
      </div>
    </div>
    <button
      class="switch"
      class:on={debugLog.on}
      role="switch"
      aria-checked={debugLog.on}
      aria-label={t('report.verbose')}
      disabled={busy}
      onclick={() => void toggleVerbose()}
    >
      <span class="switch-knob"></span>
    </button>
  </div>
  {#if report?.logFile}
    <div class="row-toggle report-logs">
      <div class="row-text">
        <div class="setting-label">{t('report.logs')}</div>
        <div class="setting-hint">{t('report.logs_hint')}</div>
      </div>
      <button class="btn-outline btn-sm" onclick={openLogs}>{t('report.open_logs')}</button>
    </div>
  {/if}
  {#if savedAs}
    <p class="report-note">{t('report.attach', { file: savedAs })}</p>
  {/if}

  {#snippet footer()}
    <button
      class="iconbtn"
      data-tip={t('report.refresh')}
      aria-label={t('report.refresh')}
      disabled={busy}
      onclick={() => void collect()}
    >
      <Glyph name="refresh" size={17} />
    </button>
    <span class="dlg-space"></span>
    <button class="btn-outline" disabled={!report || busy} onclick={() => void copy()}>
      {t('report.copy')}
    </button>
    {#if canSaveReport}
      <button class="btn-outline" disabled={!report || busy} onclick={() => void saveFile()}>
        {t('report.save')}
      </button>
    {/if}
    <button class="primary" disabled={!report || busy} onclick={openIssue}>
      {t('report.issue')}
    </button>
  {/snippet}
</Dialog>

<style>
  .report-intro {
    margin: 0 0 12px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--fg2);
  }

  .report-part {
    margin-bottom: 10px;
  }

  /* The licenses' text box, for the same reasons: selectable (the page turns
     selection off), wrapped anywhere (a URL or a JSON line has no spaces to
     break at), and a height of its own under several megabytes of log. */
  .report-text {
    margin: 0;
    padding: 12px;
    max-height: clamp(120px, calc(var(--win-h) - 430px), calc(var(--win-h) * 0.42));
    overflow: auto;
    border-radius: var(--r2);
    background: rgba(0, 0, 0, 0.3);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--fg2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }

  .report-text.stale {
    opacity: 0.5;
  }

  .report-note {
    margin: 10px 0 0;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--fg3);
  }

  .report-verbose,
  .report-logs {
    margin-top: 14px;
  }
</style>
