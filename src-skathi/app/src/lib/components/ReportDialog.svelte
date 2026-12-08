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
  import { reportDraft } from '$lib/report-draft.svelte';
  import { textBlocks, type FeedbackKind } from '$lib/report-text';
  import { WheelLatch } from '$lib/wheel';

  interface Props {
    onclose: () => void;
  }

  let { onclose }: Props = $props();

  let report = $state<Report | null>(null);
  let busy = $state(false);
  /// Why is the console's business: the viewer is told that it did not work.
  let failed = $state(false);

  /// The kind, the words, the email, the receipt, a failure and the saved file's name: outside this
  /// instance (`report-draft.svelte.ts`), so a move of the settings between their window and the
  /// sheet, which makes a new dialog, keeps them. Cleared when the report is closed.
  const draft = reportDraft;
  const sending = $derived(outbox.sending);

  const problem = $derived(draft.kind === 'problem');
  /// A problem is sent with its report, and may be the report alone; an idea is its words and
  /// needs no report.
  const canSend = $derived(
    !sending && draft.sentId === null && (problem ? !!report && !busy : draft.message.trim() !== ''),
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
      const round = draft.round;
      await diagSave({ path, text: report.text });
      const name = path.split(/[\\/]/).pop() ?? path;
      if (round === draft.round) draft.savedAs = name;
      showOsd(t('report.saved'), { sub: name });
    } catch (e) {
      console.warn('report save failed:', e);
      showOsd(t('report.save_failed'), { sub: String(e) });
    }
  }

  async function send() {
    if (!canSend) return;
    outbox.sending = true;
    draft.sendError = null;
    // A report closed before the answer came is cleared, and the answer is not the next one's.
    const round = draft.round;
    try {
      // The fields are locked while this runs, so the answer is about what is on screen.
      const id = await sendFeedback({ kind: draft.kind, message: draft.message, email: draft.email, report: problem ? report : null });
      const sent = id ? readableId(id) : '';
      if (round === draft.round) draft.sentId = sent;
      showOsd(sent ? t('report.sent', { id: sent }) : t('report.sent_plain'));
    } catch (e) {
      // `sendFeedback` has logged it.
      const error = String(e);
      if (round === draft.round) draft.sendError = error;
      // Said out loud too, for a dialog closed before the answer came.
      showOsd(t(unconfirmed(error) ? 'report.send_unconfirmed' : 'report.send_failed_short'));
    } finally {
      outbox.sending = false;
    }
  }

  /// The host's word for a send that may have arrived: its request timed out after the body went
  /// out, or it did not answer at all in the page's own time (`no_answer`, `host/catalog.ts`).
  function unconfirmed(word: string): boolean {
    return word === 'unconfirmed' || word === 'no_answer';
  }

  /// The log box scrolls inside the dialog's body, and a gesture keeps the box it started over, as in
  /// a browser: Skathi gives each wheel event to the innermost box under the pointer, so the body
  /// scrolled under a still pointer handed the rest of the swipe to the log as it arrived there
  /// (beta.85). `WheelLatch` says whose gesture it is; an event that lands on the other box is
  /// cancelled and its delta paid to the owner a frame later — Skathi puts the boxes under the
  /// pointer back after a cancelled wheel, so a write during the event would be undone (KNOWN-ISSUES
  /// 69, the rail's wheel). A gesture that starts over the log is the log's, to its end.
  let logBox = $state<HTMLElement | null>(null);
  $effect(() => {
    const body = logBox?.closest<HTMLElement>('.settings-body');
    const log = logBox;
    if (!body || !log) return;
    const latch = new WheelLatch<HTMLElement>();
    const owed = new Map<HTMLElement, number>();
    let paying = 0;
    /// This gesture began over the log already at its end: it scrolls the body.
    let chained = false;
    const pay = () => {
      paying = 0;
      for (const [box, dy] of owed) box.scrollTop += dy;
      owed.clear();
    };
    const onwheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const over = log.contains(e.target as Node) ? log : body;
      let owner = latch.route(over, performance.now());
      if (owner === log) {
        // The log at its end in the swipe's direction: the engine would hand the rest to the body
        // (it chains at a boundary), which a browser does only for a gesture that began there.
        const atEnd = e.deltaY > 0 ? log.scrollTop + log.clientHeight >= log.scrollHeight - 1 : log.scrollTop <= 0;
        if (latch.started) chained = atEnd;
        if (chained) owner = body;
        else if (atEnd) return e.preventDefault();
      }
      if (owner === over) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? owner.clientHeight : 1;
      owed.set(owner, (owed.get(owner) ?? 0) + e.deltaY * k);
      if (!paying) paying = requestAnimationFrame(pay);
    };
    body.addEventListener('wheel', onwheel, { passive: false });
    return () => {
      body.removeEventListener('wheel', onwheel);
      if (paying) cancelAnimationFrame(paying);
    };
  });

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
    draft.kind = next;
    draft.sentId = null;
    draft.sendError = null;
  }

  function openIssue() {
    if (!report) return;
    void openUrl(issueUrl(report)).catch((e) => console.warn('open issue failed:', e));
  }

  function openLogs() {
    if (!report?.logFile) return;
    void revealItemInDir(report.logFile).catch((e) => console.warn('open log folder failed:', e));
  }

  const blocks = $derived(report ? textBlocks(report.text) : []);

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
        class:sel={draft.kind === value}
        role="radio"
        aria-checked={draft.kind === value}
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
    bind:value={draft.message}
    disabled={sending}
    oninput={() => (draft.sentId = null)}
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
    bind:value={draft.email}
    disabled={sending}
    oninput={() => (draft.sentId = null)}
    onkeydown={fieldKeys}
  />

  {#if draft.sentId !== null}
    <div class="note ok report-part" role="status">
      <Glyph name="check" />{#if draft.sentId}{t('report.sent', { id: draft.sentId })} {t('report.sent_hint')}{:else}{t('report.sent_plain')}{/if}
    </div>
  {:else if draft.sendError}
    <div class="note bad report-part" role="alert">
      <Glyph name="warn" />{t(
        draft.sendError === 'too_many'
          ? 'report.send_too_many'
          : unconfirmed(draft.sendError)
            ? 'report.send_unconfirmed'
            : problem
            ? 'report.send_failed'
            : 'report.send_failed_request',
      )}
    </div>
  {/if}

  <p class="report-note report-send-note">{t('report.send_note')}</p>

  <!-- The switches and the buttons first, the long text last (the owner, beta.85): what a viewer acts
       on stays near the top of the sheet rather than under several screens of log. -->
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
  {#if draft.savedAs}
    <p class="report-note">{t('report.attach', { file: draft.savedAs })}</p>
  {/if}

  {#if problem}
  <p class="report-intro report-text-intro">{t('report.intro')}</p>

  {#if report}
    {#if !report.logs}
      <div class="note wait report-part"><Glyph name="info" />{t('report.partial')}</div>
    {/if}
    <!-- In blocks of lines (`textBlocks`): one run of the whole text was drawn on every frame of a
         scroll. The blocks joined are `report.text`, what every button acts on. -->
    <div class="report-text" data-selectable class:stale={busy} bind:this={logBox}>{#each blocks as block, i (i)}<div class="report-lines">{block}</div>{/each}</div>
  {:else if failed}
    <div class="note bad report-part" role="alert"><Glyph name="warn" />{t('report.failed')}</div>
  {:else}
    <p class="report-intro" role="status">{t('report.collecting')}</p>
  {/if}

  <p class="report-note">{t('report.privacy')}</p>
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
      {t(sending ? 'report.sending' : draft.sendError && draft.sendError !== 'too_many' ? 'report.send_again' : 'report.send')}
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
     break at), and a height of its own under several megabytes of log. Its
     text is in blocks (`.report-lines`). */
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

  /* Said on the block too, not only inherited: each is a run of its own. */
  .report-lines {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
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

  .report-send-note {
    margin-top: 0;
  }

  .report-text-intro {
    margin-top: 18px;
  }
</style>
