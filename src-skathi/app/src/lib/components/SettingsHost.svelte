<script lang="ts">
  /// Where the settings are drawn: in the player's window, as the sheet they
  /// have always been, or in a window of their own with the system's title bar
  /// (`settings-place.ts` says which, once, as they open).
  ///
  /// **It hosts whatever the settings render and knows nothing of what is in
  /// them.** `children` is the dialog, `layers` what the dialog raises over
  /// itself (the notices, the report): in the player's window the page draws
  /// those where it always did, here they are drawn inside the settings'
  /// window, over the settings. What the window changes of the dialog's look is
  /// restated below over `Dialog`'s own classes, so the dialog's files stay as
  /// they are for the sheet.
  ///
  /// The window is a part of this page painted by a second system window
  /// (`$host/settings-window`): one document, so the theme's tokens on the
  /// root, the language and every piece of state reach it as they are, and a
  /// key pressed in it arrives at the page's own handlers. What does not reach
  /// it is inherited text style (the family, the colour), which is why the
  /// root names them again.
  import { onMount, type Snippet } from 'svelte';
  import {
    HostWindow,
    WINDOW_OWNED,
    contentOf,
    displays,
    openingBounds,
    playerFrame,
    windowFrame,
    windowRehang,
    windowToFront,
  } from '$host/settings-window';
  import Tooltip from '$lib/components/Tooltip.svelte';
  import { t } from '$lib/i18n.svelte';
  import { dismissMenus, overlays } from '$lib/overlays.svelte';
  import { SETTINGS_NEED } from '$lib/settings/need';
  import { TITLE_BAR, clampToArea, displayKey, displayOf, placeWindow, type Rect } from '$lib/settings-place';
  import {
    saveGeometry,
    savedGeometry,
    settingsAt,
    settingsHaveKey,
    windowFailed,
    windowReports,
  } from '$lib/settings-place.svelte';
  import { hideTooltip, tips } from '$lib/tooltip.svelte';
  import { mini, windowPrefs } from '$lib/window-prefs.svelte';

  interface Props {
    onclose: () => void;
    /// The settings' dialog.
    children: Snippet;
    /// What it raises over itself, drawn here only while the settings are in
    /// their own window.
    layers: Snippet;
  }

  let { onclose, children, layers }: Props = $props();

  /// The content's rectangle the window opens at; null until the screens are
  /// known (one promise), and the window is not made before.
  let bounds = $state<Rect | null>(null);
  /// Where its content is meant to stand, which is not always what a window
  /// is opened with (`openingBounds`).
  let wanted: Rect | null = null;
  let root = $state<HTMLElement | null>(null);
  let opened = false;
  let settled = false;
  let visible = $state(true);
  /// The window's content as it last reported it, CSS px.
  let size = { width: 0, height: 0 };
  /// This window's own viewport (CSS px), for the stylesheets of what is drawn
  /// in it: `--win-w` and `--win-h` on the root are the player's
  /// (lib/window-size.ts).
  let winW = $state(0);
  let winH = $state(0);
  let screens: Awaited<ReturnType<typeof displays>> = [];
  let last = '';
  /// Where the window's content stood the last time it was looked at with the
  /// player at rest: what a re-placing of the window goes back to.
  let stood: Rect | null = null;
  let playerWas = '';
  /// The place last asked for by a re-placing (`hangAgain`), until the window is seen elsewhere.
  let placed: Rect | null = null;

  /// How long the window may take to exist before the sheet is shown instead.
  /// It opens on the next effect cycle; a host that never answers is one that
  /// cannot open it.
  const OPEN_WAIT_MS = 1500;

  const apart = $derived(settingsAt.place === 'window');
  $effect(() => {
    settingsAt.askedBounds = bounds;
  });

  /// Over a player that floats (the mini player, "always on top") the settings
  /// float too. On macOS the window is the player's child and stands over it by
  /// that alone; the level is still said, because the host sets it with every
  /// change of a live property and "not on top" there put a child under a
  /// floating parent. On Windows it is the only thing that keeps an ordinary
  /// window over a topmost one.
  const onTop = $derived(mini.on || windowPrefs.alwaysOnTop);

  onMount(() => {
    if (!apart) return;
    let gone = false;
    let wait: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        screens = await displays();
        if (gone) return;
        const player = playerFrame();
        const on = displayOf(player, screens);
        if (!on) throw new Error('no display');
        wanted = placeWindow({ saved: savedGeometry(displayKey(on)), player, area: on.area });
        bounds = openingBounds(wanted, TITLE_BAR);
        size = { width: wanted.width, height: wanted.height };
        windowReports({ width: wanted.width });
        wait = setTimeout(() => {
          if (!opened && !gone) fallBack('the window did not open');
        }, OPEN_WAIT_MS);
      } catch (e) {
        if (!gone) fallBack(e);
      }
    })();
    // Nothing says that the window was moved: it is asked where it is, while it is open.
    const watch = setInterval(remember, 500);
    return () => {
      gone = true;
      clearTimeout(wait);
      clearInterval(watch);
      if (tips.host && tips.host === root) hideTooltip();
      windowReports({ width: null, key: false, root: null });
    };
  });

  /// The sheet, as before there was a window: this opening and the rest of the run.
  function fallBack(why: unknown) {
    console.warn('the settings stay in the player window:', why);
    bounds = null;
    windowFailed();
  }

  /// Keeps the window's place for the display it is on. The frame is the
  /// window's with its title bar; what is kept is the content's rectangle,
  /// which is what a window is opened with.
  function remember() {
    if (!opened || !visible || !root) return;
    const at = windowFrame(root);
    if (!at?.shown || !size.width || !size.height) return;
    const f = at.frame;
    const content = contentOf(f, size);
    const key = `${content.x},${content.y},${content.width},${content.height}`;
    // A window that belongs to the player's moves with it: while the player is
    // on its way somewhere, where the settings are is not a place they were put.
    const p = playerFrame();
    const player = `${p.x},${p.y},${p.width},${p.height}`;
    const moving = player !== playerWas;
    playerWas = player;
    if (moving && last !== '') return;
    // A place this component asked for comes back a pixel off (the host rounds a live position its
    // own way): read as the viewer's place it walked a pixel with every re-placing (measured: 8px
    // over 16 toggles of the mini player). Within 2px of what was asked, it is what was asked.
    if (placed && Math.abs(content.x - placed.x) <= 2 && Math.abs(content.y - placed.y) <= 2 && content.width === placed.width && content.height === placed.height) {
      stood = placed;
      last = key;
      return;
    }
    placed = null;
    stood = content;
    if (key === last) return;
    const first = last === '';
    last = key;
    // The place it opened at is not the viewer's choice yet.
    if (first) return;
    const on = displayOf(f, screens);
    if (on) saveGeometry(displayKey(on), content);
  }

  /// The window is up: if its content is not where it was meant to be (the host
  /// reads an opening position its own way, `openingBounds`), it is put there.
  function settle() {
    const at = windowFrame(root);
    if (!wanted || !at || !size.height) return;
    const c = contentOf(at.frame, size);
    if (Math.abs(c.x - wanted.x) <= 2 && Math.abs(c.y - wanted.y) <= 2) return;
    bounds = { ...wanted };
  }

  /// A request to open made while the window is open brings it to the front,
  /// with the keyboard: the host's own call where it has one (`windowToFront`),
  /// else the window is hidden and shown again, which is when `activate` is read.
  let answered = settingsAt.asked;
  $effect(() => {
    if (settingsAt.asked === answered) return;
    answered = settingsAt.asked;
    if (!apart || !opened || settingsHaveKey() || windowToFront()) return;
    visible = false;
    requestAnimationFrame(() => (visible = true));
  });

  /// **The mini player, toggled while the window is open (macOS).** Skathi makes
  /// a floating player that shows on every Space out of another system window
  /// (a panel), moves the page's view into it and orders the old window out; the
  /// settings' window is a child of the old one and goes off the screen with it,
  /// and is not given to the new one (measured: listed, not shown, for as long
  /// as the mini player lasts; the same on the way back). The host hangs it on
  /// the window the player has now (`windowRehang`). On the way it was dragged
  /// along with the player to the corner, so it is also put back where it stood.
  const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  let miniWas = mini.on;
  $effect(() => {
    const now = mini.on;
    if (now === miniWas) return;
    miniWas = now;
    if (apart && opened && WINDOW_OWNED) void hangAgain();
  });

  async function hangAgain() {
    const back = stood;
    const on = displayOf(playerFrame(), screens);
    if (!windowRehang()) {
      // No call of the host's: a child is attached when it is shown.
      visible = false;
      await frame();
      visible = true;
    }
    await frame();
    if (!back || !on) return;
    const target = clampToArea(back, on.area);
    // A place is applied when it differs from the last one asked for, and the
    // one asked for last may be the very place the window has left.
    bounds = { ...target, x: target.x + 1 };
    await frame();
    bounds = target;
    placed = target;
    last = '';
  }

  function onWindowBlur() {
    windowReports({ key: false });
    hideTooltip();
    // The keyboard left the settings' window. To the player: nothing more to
    // do. To another application: the player's menus go, as they do when the
    // player's own window is the one left (boot.ts `closeMenusOnBlur`), which
    // this time heard no `blur` of its own.
    setTimeout(() => {
      if (!document.hasFocus() && !settingsHaveKey()) dismissMenus('settings window blur, app left');
    }, 0);
  }
</script>

{#if apart}
  {#if bounds}
    <HostWindow
      title={t('set.title')}
      chrome="default"
      {bounds}
      minWidth={SETTINGS_NEED.min.width}
      minHeight={SETTINGS_NEED.min.height}
      resizable
      activate
      {visible}
      taskbar={!WINDOW_OWNED}
      alwaysOnTop={onTop}
      backdrop="none"
      class="set-win"
      style={winW > 0 && winH > 0 ? `--win-w: ${winW}px; --win-h: ${winH}px` : undefined}
      bind:width={winW}
      bind:height={winH}
      bind:el={root}
      onopen={() => {
        opened = true;
        windowReports({ root });
      }}
      onfocus={() => windowReports({ key: true })}
      onblur={onWindowBlur}
      onresize={(m) => {
        size = { width: m.width, height: m.height };
        windowReports({ width: m.width });
      }}
      onshow={(m) => {
        size = { width: m.width, height: m.height };
        windowReports({ width: m.width });
        if (!settled) settle();
        settled = true;
      }}
      onclose={() => {
        remember();
        opened = false;
        // The system's close button, Cmd+W, the player closing: the settings
        // are closed, as by their own button. Without this the dialog would be
        // drawn in the player's window again.
        if (overlays.settings) onclose();
      }}
    >
      {@render children()}
      {@render layers()}
      {#if tips.tooltip && tips.host && tips.host === root}
        <Tooltip tooltip={tips.tooltip} bind:el={tips.el} />
      {/if}
    </HostWindow>
  {/if}
{:else}
  {@render children()}
{/if}

<style>
  /* The window's ground: the sheet's own colour, whole. Nothing of the film is
     behind this window, so there is nothing for a see-through plate to show;
     the tokens are the root's, and a change of theme is a change of them. */
  :global(.set-win) {
    position: relative;
    overflow: hidden;
    background: rgb(var(--sheet-rgb));
    color: var(--fg);
    /* What the page's `html` and `body` say and a window of its own does not
       take from them (+page.svelte, app.css). */
    font-family:
      var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI',
      'Microsoft YaHei', system-ui, sans-serif;
    /* Its own, as the menu's window has: the player hides the cursor with its bars (`.nocursor` on
       `<main>`, inherited here), and a move in this window no longer brings them, or it, back. */
    cursor: default;
    user-select: none;
    -webkit-user-select: none;
  }

  :global(html[data-lang='zh'] .set-win) {
    font-family:
      'Han Punctuation', var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC',
      'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
  }

  /* The settings fill their window: no margin around the sheet, nothing dimmed
     under it, no corner, rim or shadow of a sheet (the window has the
     system's), and the plate is the window's ground. `:not(.plain)` is the
     settings' own frame (`Dialog`'s `split`); a dialog they raise keeps its
     backdrop and stands over them as it does in the player's window. */
  :global(.set-win > .settings-backdrop:not(.plain)) {
    padding: 0;
    background: none;
    transition: none;
  }

  :global(.set-win > .settings-backdrop:not(.plain) > .settings) {
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    background: none;
    backdrop-filter: none;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }

  /* The system's title bar has the close button. */
  :global(.set-win .set-close) {
    display: none;
  }

  /* A dialog over the settings: the window has no title bar of the page's to
     keep clear of, so the top margin is the side one. */
  :global(.set-win > .settings-backdrop.plain) {
    padding: 24px;
  }

  :global(.set-win > .settings-backdrop.plain > .settings) {
    max-height: calc(var(--win-h) - 48px);
  }
</style>
