<script lang="ts">
  /// Settings → History: what is remembered of what was watched, erasing it,
  /// and the server a room of "watching together" goes through.
  import { t } from '$lib/i18n.svelte';
  import {
    addExcludedFolder,
    clearHistory,
    clearRecent,
    history,
    linkPostersOn,
    removeExcludedFolder,
    SEEN_LIMITS,
    seenLimit,
    setSeenLimit,
    toggleHistory,
    toggleLinkPosters,
  } from '$lib/history.svelte';
  import { DEFAULT_RELAY, relayUrl, setRelayUrl } from '$lib/sync/wire.svelte';
  import SetField from '$lib/components/settings/SetField.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';

  // ---- Watching together ----
  // Written when the field is left rather than on every keystroke: a half-typed host is a
  // host, and storing it means the room dialog would try to open it if the
  // viewer left the sheet without blurring the field.
  let relayVal = $state(relayUrl());

  function saveRelay(next: string) {
    setRelayUrl(next);
    // Read back rather than kept: `setRelayUrl` trims and drops a trailing
    // slash, and an empty entry falls back to the default — so the field has to
    // show what will actually be used, not what was typed.
    relayVal = relayUrl();
  }
</script>

<div class="set-group">{t('sec.history')}</div>
<div class="set-panel">
  <SwitchRow
    id="set.history"
    hint={t('set.history_hint')}
    on={history.prefs.enabled}
    onclick={toggleHistory}
  />

  <!-- Dimmed together with disabled history: when nothing is written,
       the exclusions affect nothing, and that should be visible. -->
  <SettingRow id="set.excluded" hint={t('set.excluded_hint')} muted={!history.prefs.enabled}>
    {#snippet below()}
      <div class="folders">
        {#each history.prefs.excluded as dir (dir)}
          <div class="folder-row">
            <svg class="folder-ico" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M1.75 3.5h3.9l1.2 1.6h7.4v7.4H1.75z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linejoin="round"
              />
            </svg>
            <!-- bdi isolates the text direction: the container is rtl (so
                 the ellipsis lands on the left, since the meaningful part
                 of a path is its tail), and without isolation the slashes,
                 being neutral characters, move about and "/Users/…" is
                 drawn as "Users/…/". -->
            <span class="folder-path" title={dir}><bdi>{dir}</bdi></span>
            <button
              class="folder-remove"
              data-tip={t('set.excluded_remove')}
              aria-label={t('set.excluded_remove')}
              disabled={!history.prefs.enabled}
              onclick={() => removeExcludedFolder(dir)}
            >
              <!-- Same coordinates as the card's cross: round-capped ends
                   must stay inside the viewBox, or they get clipped at
                   the edge. -->
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6" />
              </svg>
            </button>
          </div>
        {:else}
          <div class="folders-empty">{t('set.excluded_empty')}</div>
        {/each}
        <button class="folder-add" disabled={!history.prefs.enabled} onclick={addExcludedFolder}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 3.5v9M3.5 8h9" />
          </svg>
          {t('set.excluded_add')}
        </button>
      </div>
    {/snippet}
  </SettingRow>

  <!-- Muted with the history, like the exclusions above: with nothing
       written there is no card to put a frame on. -->
  <SwitchRow
    id="set.link_posters"
    hint={t('set.link_posters_hint')}
    on={linkPostersOn()}
    muted={!history.prefs.enabled}
    disabled={!history.prefs.enabled}
    onclick={() => void toggleLinkPosters()}
  />

  <SettingRow id="set.seen_limit" hint={t('set.seen_limit_hint')} muted={!history.prefs.enabled}>
    <div class="segmented">
      {#each SEEN_LIMITS as n (n)}
        <button class="segopt" class:sel={seenLimit() === n} disabled={!history.prefs.enabled} onclick={() => setSeenLimit(n)}>{n}</button>
      {/each}
    </div>
  </SettingRow>
</div>

<div class="set-group">{t('sec.clear')}</div>
<div class="set-panel">
  <SettingRow id="set.clear_recent" hint={t('set.clear_recent_hint')}>
    <button class="btn-outline btn-sm" onclick={clearRecent}>{t('set.clear_recent_btn')}</button>
  </SettingRow>
  <SettingRow id="set.clear" hint={t('set.clear_hint')}>
    <button class="btn-danger" onclick={() => void clearHistory()}>{t('set.clear_btn')}</button>
  </SettingRow>
</div>

<div class="set-group">{t('sec.together')}</div>
<div class="set-panel">
  <!-- Watching together needs a server both ends agree on, and this is where
       it lives rather than in the room dialog: practically nobody runs their
       own, so a field on the way into every room was asking a question with
       one answer. The room dialog points here when the address turns out to
       be wrong, which is the only moment it matters.

       After the history and not inside it, even though "which server learns
       what I watch" is a fair privacy question: history, excluded folders and
       clearing them are one story read top to bottom, and a text field in the
       middle of it breaks the run.

       Empty means the default — `setRelayUrl` removes the key rather than
       storing a blank — so the placeholder is the address itself and
       clearing the field restores it instead of turning the feature off. -->
  <SettingRow id="sync.relay_label" hint={t('sync.relay_hint')}>
    <SetField
      value={relayVal}
      placeholder={DEFAULT_RELAY}
      label={t('sync.relay_label')}
      onsave={saveRelay}
    />
  </SettingRow>
</div>

<style>
  /* ---- Excluded folder list ---- */
  .folders {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .folder-row {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 8px 7px 10px;
    border-radius: var(--r1);
    background: var(--card);
  }

  .folder-ico {
    flex: none;
    width: 15px;
    height: 15px;
    color: var(--fg3);
  }

  .folder-path {
    flex: 1;
    min-width: 0;
    /* Truncate the start, not the tail: for paths the meaningful part is the
       last components. The text direction is isolated by <bdi> in the markup. */
    direction: rtl;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-size: 13px;
  }

  .folder-remove {
    flex: none;
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg3);
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease;
  }

  .folder-remove svg {
    width: 9px;
    height: 9px;
    fill: none;
    display: block;
  }

  .folder-row:hover .folder-remove {
    color: var(--fg);
  }

  .folder-remove:hover {
    background: var(--hover);
    color: var(--fg);
  }


  .folder-add {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 8px 10px;
    border: 1px dashed var(--line-hi);
    border-radius: var(--r1);
    background: transparent;
    color: var(--fg2);
    font-size: 13px;
    cursor: pointer;
    transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
  }

  .folder-add svg {
    width: 14px;
    height: 14px;
    fill: none;
  }

  .folder-add:hover:not(:disabled) {
    border-color: var(--accent-hi);
    background: rgba(var(--accent-hi-rgb), 0.08);
    color: var(--fg);
  }

  .folder-add:disabled,
  .folder-remove:disabled {
    cursor: default;
  }

  .folder-remove:disabled:hover {
    background: transparent;
    color: var(--fg3);
  }
</style>
