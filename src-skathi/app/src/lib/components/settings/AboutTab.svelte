<script lang="ts">
  /// Settings → About: which player this is and where it lives, what it is made
  /// of, and reporting a problem, beside the version it is about.
  import AppMark from '../AppMark.svelte';
  import { openUrl } from '$host/app';
  import { APP_NAME, isBeta } from '$lib/app-name';
  import { REPO_URL, SITE_URL, supportUrl } from '$lib/links';
  import { locale, t } from '$lib/i18n.svelte';
  import { debugLog, setDebugLog } from '$lib/report.svelte';
  import { checkNow, installUpdate, offered, setAutoDownload, updater } from '$lib/updater.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';

  interface Props {
    /// Raises the third-party notices, which are a layer above this sheet. A
    /// callback rather than reaching for `overlays`: no component in this
    /// project opens a dialog by itself — the page owns the surface stack.
    onLicenses: () => void;
    /// Raises the issue report, a layer above this sheet like the notices.
    onReport: () => void;
    /// Read by the dialog when it opens, so About is complete whichever tab
    /// the sheet was opened on.
    appVersion: string | null;
    /// The Skathi that draws this sheet. The name is version 1's.
    webviewVersion: string | null;
  }

  let { onLicenses, onReport, appVersion, webviewVersion }: Props = $props();

  /// The About links are links — they go somewhere — but a click on an anchor
  /// inside the web view would navigate the web view itself, so it is handed to
  /// the system browser instead. The href stays for what it says on hover.
  function openLink(e: MouseEvent, url: string) {
    e.preventDefault();
    void openUrl(url).catch(() => {});
  }

  /// What the update row says under its name: the check under way, its answer, or the release found
  /// (by it, by the check at launch or by the title bar's).
  const updateLine = $derived.by(() => {
    if (updater.checking) return t('set.update_checking');
    // A failed check is said even while a release found earlier keeps its button.
    if (updater.checked === 'failed') return t('set.update_check_failed');
    if (updater.available) return t('set.update_found', { version: updater.available.version });
    if (updater.checked === 'latest') return t('set.update_latest');
    return undefined;
  });
</script>

<!-- The website and the repository are here because nothing else in the player
     named them — a viewer who wanted the project page had to find it through a
     search. The licenses open in a layer above this sheet rather than revealing
     a file: a .md has no reliable handler on Windows. Revealing the file is
     still offered, inside that dialog. -->
<div class="set-group">{t('sec.about')}</div>
<div class="set-panel about">
  <div class="about-top">
    <div class="about-head">
      <AppMark class="about-logo" />
      <div>
        <div class="about-name">{APP_NAME}{#if appVersion && isBeta(appVersion)}<span class="about-tag">{t('set.about_beta')}</span>{/if}</div>
        {#if appVersion}
          <div class="about-version">{t('set.about_version', { version: appVersion })}</div>
        {/if}
        {#if webviewVersion}
          <div class="about-version">{t('set.engine_foot', { version: webviewVersion })}</div>
        {/if}
      </div>
    </div>
    <div class="about-links">
      <a
        class="about-link"
        href={SITE_URL}
        data-tip={t('set.about_site_tip')}
        aria-label={t('set.about_site_tip')}
        onclick={(e) => openLink(e, SITE_URL)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></svg>
        frameplayer.app
      </a>
      <a
        class="about-link"
        href={REPO_URL}
        data-tip={t('set.about_github_tip')}
        aria-label={t('set.about_github_tip')}
        onclick={(e) => openLink(e, REPO_URL)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.9 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.2 4.9 18.2 5.2 18.2 5.2c.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3z" /></svg>
        GitHub
      </a>
      <a
        class="about-link"
        href={supportUrl(locale())}
        data-tip={t('set.about_support_tip')}
        aria-label={t('set.about_support_tip')}
        onclick={(e) => openLink(e, supportUrl(locale()))}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="heart" d="M12 20.7s-7.6-4.6-9.4-9.5C1.4 7.9 3.6 4.4 7.1 4.4c2 0 3.6 1.1 4.9 2.9 1.3-1.8 2.9-2.9 4.9-2.9 3.5 0 5.7 3.5 4.5 6.8-1.8 4.9-9.4 9.5-9.4 9.5z" /></svg>
        {t('set.about_support')}
      </a>
    </div>
  </div>
  <!-- The same steps as the title bar's button once a release is found: download, then restart. -->
  <SettingRow id="set.update_check" hint={updateLine}>
    {#if updater.ready}
      <button class="btn-outline btn-sm" onclick={() => void installUpdate()}>{t('bar.update_restart')}</button>
    {:else if updater.percent !== null}
      <button class="btn-outline btn-sm" disabled>
        {updater.preparing ? t('bar.update_preparing') : t('bar.downloading', { percent: updater.percent })}
      </button>
    {:else if offered()}
      <button class="btn-outline btn-sm" onclick={() => void installUpdate()}>{t('set.update_get')}</button>
    {:else}
      <button class="btn-outline btn-sm" disabled={updater.checking} onclick={() => void checkNow()}>{t('set.update_check_btn')}</button>
    {/if}
  </SettingRow>
  <SwitchRow
    id="set.update_auto"
    hint={t('set.update_auto_hint')}
    on={updater.auto}
    onclick={() => setAutoDownload(!updater.auto)}
  />
  <SettingRow id="lic.title" hint={t('set.licenses_foot')}>
    <button class="btn-outline btn-sm" onclick={onLicenses}>{t('set.licenses_open')}</button>
  </SettingRow>
</div>

<!-- The switch is here as well as in the report itself because the order of use
     is "turn it on, reproduce, collect": somebody following that from an
     issue's instructions meets it here first. -->
<div class="set-group">{t('sec.report')}</div>
<div class="set-panel">
  <SwitchRow
    id="report.verbose"
    hint={t('report.verbose_hint')}
    on={debugLog.on}
    onclick={() => void setDebugLog(!debugLog.on)}
  />
  <SettingRow id="report.row" hint={t('report.foot')}>
    <button class="btn-outline btn-sm" onclick={onReport}>{t('report.open')}</button>
  </SettingRow>
</div>

<style>
  .about-top {
    padding: 14px 10px 4px;
  }

  .about-head {
    display: flex;
    align-items: center;
    gap: 16px;
  }

  .about-head :global(.about-logo) {
    width: 46px;
    height: 46px;
    flex: none;
  }

  /* The tag stands on the middle of the name's line (beta.67: inline, it sat on the baseline with its
     box hanging under it). */
  .about-name {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--fg);
    font-size: 20px;
    font-weight: 600;
    line-height: 26px;
  }

  .about-tag {
    flex: none;
    height: 20px;
    padding: 0 7px;
    line-height: 20px;
    border-radius: 6px;
    background: rgba(var(--accent-rgb), 0.18);
    color: var(--accent-text);
    font-size: 12px;
    font-weight: 500;
  }

  .about-version {
    margin-top: 2px;
    color: var(--fg3);
    font-size: 13px;
  }

  .about-links {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 14px 0;
  }

  .about-link {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 30px;
    padding: 4px 12px;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    text-decoration: none;
    transition:
      background 0.15s ease,
      border-color 0.15s ease,
      color 0.15s ease;
  }

  .about-link:hover {
    border-color: rgba(255, 255, 255, 0.3);
    background: var(--hover);
  }

  .about-link svg {
    width: 15px;
    height: 15px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
  }

  .about-link svg .fill {
    fill: currentColor;
    stroke: none;
  }

  /* The heart keeps its red whatever the link's own colour does on hover. */
  .about-link svg .heart {
    fill: #f43f5e;
    stroke: none;
  }
</style>
