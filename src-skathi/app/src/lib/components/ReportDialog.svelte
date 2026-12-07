<script lang="ts">
  /// The issue report, shown before anything can be done with it, and a
  /// problem or an idea sent from here (ROADMAP-v2 V2-26).
  ///
  /// The text in the box is the text the buttons act on — the same
  /// string, already redacted — so what the viewer reads is exactly what is
  /// sent, copied, saved or attached. Send posts it, with the viewer's words
  /// and an optional email, to the player's own intake and shows the id that
  /// comes back; an idea carries no report. The GitHub row sends none of it:
  /// it opens a new issue with the version and the OS and asks for the report.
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
    outbox,
    readableId,
    reportFileName,
    sendFeedback,
    setDebugLog,
    type Report,
  } from '$lib/report.svelte';
  import type { FeedbackKind } from '$lib/report-text';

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

  let kind = $state<FeedbackKind>('problem');
  let message = $state('');
  let email = $state('');
  const sending = $derived(outbox.sending);
  /// The intake's id once it answered; a second Send is not offered for the same words.
  let sentId = $state<string | null>(null);
  /// The host's word for a failure, kept until the next try.
  let sendError = $state<string | null>(null);

  const problem = $derived(kind === 'problem');
  /// A problem is sent with its report, and may be the report alone; an idea is its words and
  /// needs no report.
  const canSend = $derived(
    !sending && sentId === null && (problem ? !!report && !busy : message.trim() !== ''),
  );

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
    // Busy from the press, not from the collection after it, so Send cannot start in between.
    busy = true;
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

  async function send() {
    if (!canSend) return;
    outbox.sending = true;
    sendError = null;
    try {
      // The fields are locked while this runs, so the answer is about what is on screen.
      const id = await sendFeedback({ kind, message, email, report: problem ? report : null });
      sentId = id ? readableId(id) : '';
      showOsd(sentId ? t('report.sent', { id: sentId }) : t('report.sent_plain'));
    } catch (e) {
      console.warn('report send failed:', e);
      sendError = String(e);
      // Said out loud too, for a dialog closed before the answer came.
      showOsd(t(sendError === 'unconfirmed' ? 'report.send_unconfirmed' : 'report.send_failed_short'));
    } finally {
      outbox.sending = false;
    }
  }

  /// Typing goes to the field, not to the player's hotkeys; Escape still closes, and Tab reaches
  /// the dialog, which keeps focus inside it.
  function fieldKeys(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
    if (e.key !== 'Tab') e.stopPropagation();
  }

  function setKind(next: FeedbackKind) {
    kind = next;
    sentId = null;
    sendError = null;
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

<Dialog title={t(problem ? 'report.title' : 'report.title_request')} scrollable {onclose}>
  <div class="segmented report-kind" role="radiogroup">
    {#each [['problem', t('report.kind_problem')], ['request', t('report.kind_request')]] as [value, label] (value)}
      <button
        class="segopt"
        class:sel={kind === value}
        role="radio"
        aria-checked={kind === value}
        disabled={sending}
        onclick={() => setKind(value as FeedbackKind)}
      >
        {label}
      </button>
    {/each}
  </div>

  <textarea
    class="link-input report-message"
    spellcheck="true"
    maxlength="10000"
    placeholder={t(problem ? 'report.message_problem' : 'report.message_request')}
    bind:value={message}
    disabled={sending}
    oninput={() => (sentId = null)}
    onkeydown={fieldKeys}
  ></textarea>
  <input
    class="link-input report-email"
    type="text"
    spellcheck="false"
    autocapitalize="off"
    autocorrect="off"
    maxlength="254"
    placeholder={t('report.email')}
    bind:value={email}
    disabled={sending}
    oninput={() => (sentId = null)}
    onkeydown={fieldKeys}
  />

  {#if sentId !== null}
    <div class="note ok report-part" role="status">
      <Glyph name="check" />{#if sentId}{t('report.sent', { id: sentId })} {t('report.sent_hint')}{:else}{t('report.sent_plain')}{/if}
    </div>
  {:else if sendError}
    <div class="note bad report-part" role="alert">
      <Glyph name="warn" />{t(
        sendError === 'too_many'
          ? 'report.send_too_many'
          : sendError === 'unconfirmed'
            ? 'report.send_unconfirmed'
            : problem
            ? 'report.send_failed'
            : 'report.send_failed_request',
      )}
    </div>
  {/if}

  {#if problem}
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
  {/if}
  <p class="report-note">{t('report.send_note')}</p>

  {#if problem}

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
      disabled={busy || sending}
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
  {/if}
  <div class="row-toggle report-logs">
    <div class="row-text">
      <div class="setting-label">{t('report.github')}</div>
      <div class="setting-hint">{t('report.github_hint')}</div>
    </div>
    <button class="btn-outline btn-sm" disabled={!report || busy} onclick={openIssue}>{t('report.issue')}</button>
  </div>
  {#if savedAs}
    <p class="report-note">{t('report.attach', { file: savedAs })}</p>
  {/if}

  {#snippet footer()}
    {#if problem}
    <button
      class="iconbtn"
      data-tip={t('report.refresh')}
      aria-label={t('report.refresh')}
      disabled={busy || sending}
      onclick={() => void collect()}
    >
      <Glyph name="refresh" size={17} />
    </button>
    {/if}
    <span class="dlg-space"></span>
    {#if problem}
      <button class="btn-outline" disabled={!report || busy} onclick={() => void copy()}>
        {t('report.copy')}
      </button>
      {#if canSaveReport}
        <button class="btn-outline" disabled={!report || busy} onclick={() => void saveFile()}>
          {t('report.save')}
        </button>
      {/if}
    {/if}
    <button class="primary" disabled={!canSend} onclick={() => void send()}>
      {t(sending ? 'report.sending' : 'report.send')}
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

  .report-kind {
    margin-bottom: 12px;
  }

  .report-message {
    display: block;
    height: 96px;
    margin-top: 0;
    resize: none;
    line-height: 1.45;
  }

  .report-email {
    display: block;
    margin-top: 0;
    margin-bottom: 12px;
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
