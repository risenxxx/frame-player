<script lang="ts">
  /// Settings → General: the language, the window, the controls and the
  /// pointer, the files the player opens (the default app, a portable copy's
  /// handler).
  import { portable, refreshHandler, setHandler } from '$lib/portable.svelte';
  import {
    canSetDefault,
    defaultApp,
    isDefault,
    makeDefault,
    openDefaultAppsSettings,
    refreshDefaultApp,
    restoreDefault,
    setDefaultAudio,
  } from '$lib/default-app.svelte';

  import { IS_MAC } from '$lib/platform';
  import { windowTransition } from '$lib/window-transition';
  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import {
    AUTO_HIDE_CHOICES,
    HIDE_DELAY_CHOICES,
    CURSOR_HIDE_CHOICES,
    PINCH_CHOICES,
    setAutoHide,
    setChromeFade,
    setCursorHide,
    setHideDelay,
    setPinch,
    toggleWindowPref,
    windowPrefs,
    windowFit,
    setWindowFit,
    WINDOW_FIT_CHOICES,
    type WindowSwitch,
  } from '$lib/window-prefs.svelte';
  import { CHROME_FADE_CHOICES } from '$lib/chrome-fade';
  import { LANGUAGES, chooseLocale } from '$lib/locale-choice';
  import ClickChoices from '$lib/components/ClickChoices.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
  import { announce, setNewsEnabled } from '$lib/announce.svelte';
  import { onMount } from 'svelte';
  import { onboardingOffered } from '$lib/onboarding.svelte';

  // Read whenever the page opens: another application, or the viewer in Finder, may have taken a
  // type since the last look.
  onMount(() => {
    void refreshDefaultApp();
    // A portable copy's switch shows what the registry says now: another copy
    // may have taken the file types while this one ran. Read again on opening
    // and whenever the window comes back to the front; read-only, unlike
    // `initPortable`, which also applies the saved preference.
    void refreshHandler();
    const onFocus = () => void refreshHandler();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  /// What the player opens now, in the row's hint (macOS).
  function defaultHint(): string {
    const s = defaultApp.state;
    if (!s) return '';
    if (!s.available) return t('set.default_app_unavailable');
    const n = { ours: s.video.ours, total: s.video.types, audio: s.audio.ours, audioTotal: s.audio.types };
    if (s.audio.ours > 0 || defaultApp.audio) return t(s.allVideo ? 'set.default_app_all_audio' : 'set.default_app_some_audio', n);
    return t(s.allVideo ? 'set.default_app_all' : 'set.default_app_some', n);
  }

  interface Props {
    /// Opens the import from version 1 over the player.
    onImport: () => void;
  }
  let { onImport }: Props = $props();
</script>

{#snippet windowSwitch(key: WindowSwitch, id: MessageKey, hint?: string)}
  <SwitchRow {id} {hint} on={windowPrefs[key]} onclick={() => toggleWindowPref(key)} />
{/snippet}

<div class="set-group">{t('sec.interface')}</div>
<div class="set-panel">
  <SettingRow id="set.language">
    <div class="segmented">
      {#each LANGUAGES as l (l.id)}
        <button class="segopt" class:sel={locale() === l.id} lang={l.lang} onclick={() => chooseLocale(l.id)}>
          {l.name}
        </button>
      {/each}
    </div>
  </SettingRow>
</div>

<!-- The window's own switches, which used to live only in the context menu and
     the macOS menu bar — somebody looking for "remember the window's position"
     looks here first. Same state as both menus, so nothing can disagree. -->
<div class="set-group">{t('sec.window')}</div>
<div class="set-panel">
  {@render windowSwitch('remember', 'ctx.win_remember')}
  <!-- What a new picture does to the window: three named outcomes, so a
       pill rather than the two switches it is stored as (`WindowFit`). -->
  <SettingRow id="ctx.win_fit" hint={t('set.win_fit_hint')}>
    <div class="segmented">
      {#each WINDOW_FIT_CHOICES as v (v)}
        <button class="segopt" class:sel={windowFit() === v} onclick={() => setWindowFit(v)}>
          {t(`ctx.win_fit_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
  {@render windowSwitch('alwaysOnTop', 'ctx.win_ontop')}
  {@render windowSwitch('snapMini', 'ctx.win_snap')}
  <!-- Windows only: on macOS the dark is AppKit's snapshot animation being
       masked, and without it the title bar shows twice mid-transition. -->
  {#if !IS_MAC}
    {@render windowSwitch('fsMask', 'set.fs_mask', t('set.fs_mask_hint'))}
  {/if}
  <!-- Only where the host has both kinds of fullscreen to offer. -->
  {#if windowTransition.fsSpace}
    {@render windowSwitch('fsSpace', 'set.fs_space', t('set.fs_space_hint'))}
  {/if}
</div>

<div class="set-group">{t('sec.chrome')}</div>
<div class="set-panel">
  <!-- A pill, not a switch: three named places the controls may fade in,
       and the middle one is the answer for anybody who comes from VLC or
       MPC. The cursor is the same question asked of the pointer, answered
       separately so the bar can stay while the pointer goes. -->
  <SettingRow id="set.autohide" hint={t('set.autohide_hint')}>
    <div class="segmented">
      {#each AUTO_HIDE_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.autoHide === v} onclick={() => setAutoHide(v)}>
          {t(`set.autohide_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- One delay for the bars and the cursor, because it is one timer: the
       pointer resting. Kept on screen under `never` rather than removed — the
       cursor still reads it there. -->
  <SettingRow id="set.hide_delay" hint={t('set.hide_delay_hint')}>
    <div class="segmented">
      {#each HIDE_DELAY_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.hideDelay === v} onclick={() => setHideDelay(v)}>
          {v === 0 ? t('set.hide_delay_now') : t('set.seek_sec', { s: (v / 1000).toLocaleString(locale()) })}
        </button>
      {/each}
    </div>
  </SettingRow>

  <!-- How long the going takes, beside when it starts: two rows, the window's and the mini
       player's, since the mini player's controls over a small picture want a quicker fade
       (`chrome-fade.ts`). -->
  {#snippet fadePills(which: 'fade' | 'miniFade')}
    <div class="segmented">
      {#each CHROME_FADE_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs[which] === v} onclick={() => setChromeFade(which, v)}>
          {t(`set.fade_${v}`)}
        </button>
      {/each}
    </div>
  {/snippet}
  <SettingRow id="set.fade" hint={t('set.fade_hint')}>{@render fadePills('fade')}</SettingRow>
  <SettingRow id="set.fade_mini" hint={t('set.fade_mini_hint')}>{@render fadePills('miniFade')}</SettingRow>

  <SettingRow id="set.cursor_hide" hint={t('set.cursor_hide_hint')}>
    <div class="segmented">
      {#each CURSOR_HIDE_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.cursorHide === v} onclick={() => setCursorHide(v)}>
          {t(`set.cursor_hide_${v}`)}
        </button>
      {/each}
    </div>
  </SettingRow>
  {@render windowSwitch('pauseShowsBar', 'set.pause_shows_bar', t('set.pause_shows_bar_hint'))}
  {@render windowSwitch('barOnOpen', 'set.bar_on_open', t('set.bar_on_open_hint'))}
</div>

<div class="set-group">{t('sec.pointer')}</div>
<div class="set-panel">
  <!-- A click and a double click, each a row of named actions: the same rows as onboarding's Habits
       step (ClickChoices.svelte), under the label and its hint. -->
  <SettingRow id="set.video_click" hint={t('set.video_click_hint')}>
    {#snippet below()}<ClickChoices />{/snippet}
  </SettingRow>

  <!-- macOS only: nowhere else does anything native see a pinch as a pinch
       rather than as Ctrl+wheel. Two named things the gesture can be, so a
       pill; the zoom keeps ⌥+pinch and Ctrl+wheel either way. -->
  {#if IS_MAC}
    <SettingRow id="set.pinch" hint={t('set.pinch_hint')}>
      <div class="segmented">
        {#each PINCH_CHOICES as v (v)}
          <button class="segopt" class:sel={windowPrefs.pinch === v} onclick={() => setPinch(v)}>
            {t(`set.pinch_${v}`)}
          </button>
        {/each}
      </div>
    </SettingRow>
  {/if}
</div>

<!-- What opens the player from outside: the default app for its file types,
     and a portable copy's own registration. One group, so a question about
     "which player opens my videos" has one place to look. -->
<div class="set-group">{t('sec.files')}</div>
<div class="set-panel">
  <!-- macOS: the host's own count, not what was last asked for (Finder's
       "Change All…" or another player may have taken a type since), and the
       player takes the types itself. Windows lets no program choose a
       default: the button opens the player's own page of Settings → Default
       apps, where the viewer does. -->
  <SettingRow id="set.default_app" hint={IS_MAC ? defaultHint() : t('set.default_app_win_hint')}>
    {#if !IS_MAC}
      <button class="btn-outline btn-sm" onclick={() => void openDefaultAppsSettings()}>{t('set.default_app_open')}</button>
    {:else if canSetDefault()}
      {#if isDefault()}
        <span class="default-is">{t('set.default_app_is')}</span>
      {:else}
        <button class="btn-outline btn-sm" disabled={defaultApp.busy} onclick={() => void makeDefault(defaultApp.audio)}>
          {t('set.default_app_make')}
        </button>
      {/if}
      {#if (defaultApp.state?.saved ?? 0) > 0}
        <button class="btn-outline btn-sm" disabled={defaultApp.busy} onclick={() => void restoreDefault()}>
          {t('set.default_app_restore')}
        </button>
      {/if}
    {/if}
  </SettingRow>
  {#if canSetDefault()}
    <SwitchRow
      id="set.default_app_audio"
      hint={t('set.default_app_audio_hint')}
      on={defaultApp.audio}
      onclick={() => setDefaultAudio(!defaultApp.audio)}
    />
  {/if}
  <!-- Only a portable copy has this, and only because Windows gives it no
       choice: a file type is a machine-side registration, so the one thing a
       folder cannot carry is being found by the system. Off until the viewer
       turns it on. The switch is the viewer's choice, so it can always be
       taken back; when another copy has taken the types since, the note
       under it says so. -->
  {#if portable.active}
    <SwitchRow
      id="set.handler"
      hint={t('set.handler_hint')}
      on={portable.wanted}
      onclick={() => void setHandler(!portable.wanted)}
    />
    {#if portable.wanted && !portable.handler}
      <div class="settings-foot set-note">{t('set.handler_elsewhere')}</div>
    {/if}
  {/if}
</div>

<!-- The announcement feed: off, the player makes no request for it at all (announce.svelte.ts). -->
<div class="set-group">{t('sec.news')}</div>
<div class="set-panel">
  <SwitchRow id="set.news" hint={t('set.news_hint')} on={announce.enabled} onclick={() => setNewsEnabled(!announce.enabled)} />
</div>

{#if portable.active}
  <div class="set-group">{t('sec.portable')}</div>
  <div class="set-panel">
    <div class="settings-foot set-note">{t('set.portable_foot', { path: portable.location })}</div>
  </div>
{/if}

<!-- The import from version 1: the setup's step, opened by itself. It is shown over the demo, so only
     where the setup itself can be. -->
{#if onboardingOffered()}
  <div class="set-group">{t('sec.import_v1')}</div>
  <div class="set-panel">
    <SettingRow id="set.import_v1" hint={t('set.import_v1_hint')}>
      <button class="btn-outline btn-sm" onclick={onImport}>{t('set.import_v1_open')}</button>
    </SettingRow>
  </div>
{/if}

<style>
  .default-is {
    color: var(--fg2);
    font-size: 13px;
  }
</style>
