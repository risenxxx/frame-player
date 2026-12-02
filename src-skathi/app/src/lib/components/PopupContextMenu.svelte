<script lang="ts">
  /// The right-click menu in windows of its own: the same rows as `ContextMenu`
  /// (`ContextRows`), each level a popup of the engine's that belongs to the
  /// player's window and may pass its edges. Behind the switch of
  /// `popup-menu.svelte.ts`; `Dialogs` mounts this or the menu inside the window.
  ///
  /// What the engine does here and the menu inside the window does by hand:
  /// where a level goes (at the point, beside the row that opened it, flipped
  /// and clamped to the screen's work area: nothing of `floating.ts` or of the
  /// player's viewport is used), the hover that opens a submenu and holds it
  /// open on the way to it, the arrows, Escape one level at a time, and closing
  /// everything on a press outside or when the player stops being in front.
  ///
  /// What stays the page's: the rows, the material (`popup-material.ts`), the
  /// see-through state while a picture slider is dragged, and an arrow on a
  /// slider's row, which the engine would spend on leaving the submenu.
  import { filmBehind } from '$lib/start-screen.svelte';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import ContextRows, { type CtxSub, type MenuActions } from '$lib/components/ContextRows.svelte';
  import Glyph, { type GlyphName } from '$lib/components/start/Glyph.svelte';
  import { popupLevel, popupMaterialShown, popupSubmenuTrigger } from '$host/popup-menu';
  import { appearance } from '$lib/appearance.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { blockContextMenu, holdSlider } from '$lib/dom';
  import { locale } from '$lib/i18n.svelte';
  import { adjust, dismissAdjustConflict, setAdjust, type AdjustParam } from '$lib/picture-adjust.svelte';
  import { player } from '$lib/player.svelte';
  import { arrowValue, plateFill, popupMaterial } from '$lib/popup-material';
  import { mini } from '$lib/window-prefs.svelte';

  interface Props {
    /// Where the right click landed, in the player's window. `sub` opens with a
    /// submenu already out (the picture panel's key).
    at: { x: number; y: number; sub?: 'picture' };
    fullscreen: boolean;
    close: () => void;
    actions: MenuActions;
  }

  let { at, fullscreen, close, actions }: Props = $props();

  const SUBS: readonly CtxSub[] = ['file', 'frame', 'playback', 'geometry', 'picture', 'window'];

  /// The material is a level's for as long as it is open (the engine takes a
  /// window's backdrop when it makes it), so it is read once: a change of
  /// theme closes the menu, and the next one is made of the new theme.
  const theme = untrack(() => appearance.look.theme);
  const material = popupMaterial(theme);
  const fill = plateFill(getComputedStyle(document.documentElement).getPropertyValue('--plate'), material.plate);

  let topShown = $state(false);
  const subShown = $state<Record<CtxSub, boolean>>({ file: false, frame: false, playback: false, geometry: false, picture: false, window: false });
  const heads: Partial<Record<CtxSub, HTMLElement>> = {};

  /// The engine says a level closed whoever closed it. The top one going is the
  /// menu going, except when this component is the one moving it to a new point.
  let moving = false;
  const top = popupLevel(
    () => material.backdrop,
    (open) => {
      topShown = open;
      if (!open && !moving) close();
    },
  );
  const levels = Object.fromEntries(
    SUBS.map((key) => [key, popupLevel(() => material.backdrop, (open) => (subShown[key] = open))]),
  ) as Record<CtxSub, ReturnType<typeof popupLevel>>;

  const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

  /// A right click while the menu is up hands it a new point, and Svelte keeps
  /// the component: the menu moves there.
  $effect(() => {
    const point = at;
    untrack(() => {
      // What the menu hangs from only says which window it belongs to.
      const anchor = document.querySelector('main.player') ?? document.body;
      moving = true;
      top.openAt(anchor, point.x, point.y);
      moving = false;
      if (point.sub) void openFromKey(point.sub);
    });
  });

  /// The picture panel's key: the submenu out as the menu opens. Its row has to
  /// have been drawn in the menu's own window before a level can stand beside it.
  async function openFromKey(key: CtxSub) {
    await tick();
    await frame();
    await frame();
    const head = heads[key];
    if (head && topShown) levels[key].openBeside(head, true);
  }

  /// The picture slider being dragged: both levels go see-through but for that
  /// slider's row, as inside the window, and the system's material with them.
  let peeking = $state<AdjustParam | null>(null);
  function startPeek(k: AdjustParam, e: PointerEvent) {
    if (e.button !== 0) return;
    // See-through only over a film (`filmBehind`): over the start screen nothing is hidden.
    if (filmBehind()) {
      peeking = k;
      chrome.tuning = true;
    }
    holdSlider(e, () => (peeking = null));
  }
  $effect(() => {
    popupMaterialShown(!peeking);
  });
  /// The bars stay away from the first touch of a slider until the picture panel
  /// closes (ContextMenu.svelte has why), and a question it asked goes with it.
  $effect(() => {
    if (subShown.picture) return;
    chrome.tuning = false;
    dismissAdjustConflict();
  });

  /// What the menu was opened over is no longer what is there: it closes.
  const born = untrack(() => ({ theme, file: player.filePath, fullscreen, mini: mini.on }));
  $effect(() => {
    if (appearance.look.theme !== born.theme || player.filePath !== born.file || fullscreen !== born.fullscreen || mini.on !== born.mini) close();
  });

  /// An arrow to the side on a picture slider's row is the slider's: before the
  /// engine's own handler (a capture on the document), which would take the
  /// left arrow for "leave this submenu".
  function onKey(e: KeyboardEvent) {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.metaKey || e.ctrlKey) return;
    const row = document.querySelector<HTMLElement>('.popmenu [data-adjust][data-active]');
    const k = row?.dataset.adjust as AdjustParam | undefined;
    if (!k) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    chrome.tuning = true;
    setAdjust(k, arrowValue(adjust.values[k], e.key, e.shiftKey));
  }

  onMount(() => {
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  onDestroy(() => {
    moving = true;
    top.close();
    popupMaterialShown(true);
    chrome.tuning = false;
    dismissAdjustConflict();
  });

  function attachTop(el: HTMLElement) {
    top.attach(el);
    return () => top.attach(null);
  }
  function attachSub(key: CtxSub) {
    return (el: HTMLElement) => {
      levels[key].attach(el);
      return () => levels[key].attach(null);
    };
  }
  function trigger(key: CtxSub) {
    return (el: HTMLElement) => {
      heads[key] = el;
      const undo = popupSubmenuTrigger(el, (keyboard) => {
        if (el.getAttribute('aria-disabled') !== 'true') levels[key].openBeside(el, keyboard);
      });
      return () => {
        undo();
        if (heads[key] === el) delete heads[key];
      };
    };
  }
</script>

{#if topShown}
  <!-- A press in a level must not move the page's focus (the player keeps the
       keyboard), and nothing pressed here is a press on the film under it. -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="popmenu"
    class:peek={!!peeking}
    data-material={material.backdrop}
    lang={locale()}
    style:--pop-plate={fill}
    role="menu"
    tabindex="-1"
    {@attach attachTop}
    onmousedown={(e) => e.preventDefault()}
    onclick={(e) => e.stopPropagation()}
    ondblclick={(e) => e.stopPropagation()}
    oncontextmenu={blockContextMenu}
  >
    <ContextRows part="top" roles {close} {actions} {head} {peeking} onpeek={startPeek} closeSubmenu={() => {}} />
  </div>
{/if}

{#each SUBS as key (key)}
  {#if subShown[key]}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="popmenu sub"
      class:peek={!!peeking}
      data-material={material.backdrop}
      lang={locale()}
      style:--pop-plate={fill}
      role="menu"
      tabindex="-1"
      {@attach attachSub(key)}
      onmousedown={(e) => {
        // A slider and a text field take the press themselves.
        if (!(e.target as HTMLElement).closest('input')) e.preventDefault();
      }}
      onclick={(e) => e.stopPropagation()}
      ondblclick={(e) => e.stopPropagation()}
      oncontextmenu={blockContextMenu}
    >
      <ContextRows part={key} roles {close} {actions} {peeking} onpeek={startPeek} closeSubmenu={() => levels[key].close()} />
    </div>
  {/if}
{/each}

{#snippet head(key: CtxSub, glyph: GlyphName, label: string, disabled: boolean)}
  <!-- The engine opens the submenu: on a hover that rests on the row, on the
       right arrow and on Enter. The click is for a press. -->
  <button
    class="menu-item submenu-head"
    class:open={subShown[key]}
    role="menuitem"
    aria-haspopup="menu"
    aria-expanded={subShown[key]}
    aria-disabled={disabled ? 'true' : undefined}
    {disabled}
    {@attach trigger(key)}
    onclick={(e) => {
      if (!disabled) levels[key].openBeside(e.currentTarget, e.detail === 0);
    }}
  >
    <Glyph name={glyph} />
    <span class="label">{label}</span>
    <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
{/snippet}

<style>
  /* A level fills its window: the corner, the rim and the shadow are the
     system's, so the plate has none of its own. What is behind the plate is
     the window's backdrop (popup-material.ts), not a filter of the page's.
     The font is named here: what a window of its own draws does not take the
     page's from `html` and `body` (measured: the system's face, every row 1px
     lower). */
  .popmenu {
    box-sizing: border-box;
    min-width: 256px;
    padding: 5px;
    color: var(--fg);
    background: var(--pop-plate, var(--plate));
    font-family:
      'Onest', 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI',
      'Microsoft YaHei', system-ui, sans-serif;
    transition: background-color 0.15s ease;
  }

  /* Wide enough for three named scopes in one row of cells, as inside the window. */
  .popmenu.sub {
    min-width: 300px;
  }

  .popmenu > :global(*) {
    transition: opacity 0.15s ease;
  }

  /* The head of a group: the row of ContextMenu.svelte, which has the reasons. */
  .menu-item.submenu-head {
    display: flex;
    align-items: center;
    gap: 11px;
  }

  .menu-item > .label {
    flex: 1;
    min-width: 0;
  }

  .menu-item.submenu-head .caret {
    flex: none;
    color: var(--fg3);
    transition: color 0.12s ease;
  }

  .menu-item.submenu-head:hover .caret,
  .menu-item.submenu-head.open .caret {
    color: var(--fg);
  }

  .menu-item.submenu-head.open {
    background: var(--fill);
  }

  /* The row the arrows are on (the engine marks it), and with a ring when it
     was reached by the keyboard. */
  .popmenu :global([role='menuitem'][data-active]:not(:disabled)) {
    background: var(--fill);
  }

  .popmenu :global([role='menuitem'][data-keyboard]) {
    outline: 2px solid var(--accent-hi);
    outline-offset: -2px;
  }

  /* While a picture slider is dragged: as inside the window. */
  .popmenu.peek {
    background: transparent;
  }

  .popmenu.peek > :global(:not(.adjust)),
  .popmenu.peek :global(.adj-row:not(.live)) {
    opacity: 0;
  }

  .popmenu.peek :global(.adj-row.live) {
    background: rgba(var(--sheet-rgb), 0.9);
  }

  @media (prefers-reduced-motion: reduce) {
    .popmenu,
    .popmenu > :global(*) {
      transition: none;
    }
  }
</style>
