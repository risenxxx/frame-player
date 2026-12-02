<script lang="ts">
  /// Settings → General: the language, the window, the controls and the
  /// pointer, a portable copy's handler.
  import { portable, setHandler } from '$lib/portable.svelte';

  import { IS_MAC } from '$lib/platform';
  import { windowTransition } from '$lib/window-transition';
  import { locale, t, type MessageKey } from '$lib/i18n.svelte';
  import {
    AUTO_HIDE_CHOICES,
    HIDE_DELAY_CHOICES,
    CURSOR_HIDE_CHOICES,
    VIDEO_CLICK_CHOICES,
    PINCH_CHOICES,
    setAutoHide,
    setCursorHide,
    setHideDelay,
    setVideoClick,
    setPinch,
    toggleWindowPref,
    windowPrefs,
    windowFit,
    setWindowFit,
    WINDOW_FIT_CHOICES,
    type WindowSwitch,
  } from '$lib/window-prefs.svelte';
  import { LANGUAGES, chooseLocale } from '$lib/locale-choice';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import SwitchRow from '$lib/components/settings/SwitchRow.svelte';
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
</div>

<div class="set-group">{t('sec.pointer')}</div>
<div class="set-panel">
  <!-- Three named things a click on the picture can mean, so a pill. The
       default tells a click from a double click without waiting, and the
       two others are for whoever would rather not pay for that: the
       blink of a pause under a double click, or a pause where a double
       click was meant. -->
  <SettingRow id="set.video_click" hint={t('set.video_click_hint')}>
    <div class="segmented">
      {#each VIDEO_CLICK_CHOICES as v (v)}
        <button class="segopt" class:sel={windowPrefs.videoClick === v} onclick={() => setVideoClick(v)}>
          {t(`set.video_click_${v}`)}
        </button>
      {/each}
    </div>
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

<!-- Only a portable copy has this, and only because Windows gives it no
     choice: a protocol handler and a file type are machine-side
     registrations, so the one thing a folder cannot carry is being found by
     the system. The switch shows what is true rather than what was asked
     for — another copy may have taken the association since. -->
{#if portable.active}
  <div class="set-group">{t('sec.portable')}</div>
  <div class="set-panel">
    <!-- The switch belongs to a copy that nobody installed. An installation
         that keeps its state beside itself — the installer's checkbox makes
         one — got its protocol and its associations from that installer, and
         the player has no business taking them over or giving them back; it
         says who owns them instead. -->
    {#if portable.installed}
      <div class="settings-foot set-note">{t('set.handler_installer')}</div>
    {:else}
      <SwitchRow
        id="set.handler"
        hint={t('set.handler_hint')}
        on={portable.handler}
        onclick={() => void setHandler(!portable.handler)}
      />
    {/if}
    <div class="settings-foot set-note">{t('set.portable_foot', { path: portable.location })}</div>
    <div class="settings-foot set-note">{t('set.portable_keychain')}</div>
  </div>
{/if}
