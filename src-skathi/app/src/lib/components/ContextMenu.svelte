<script lang="ts">
  import { menuEnds } from '$lib/menu-ends';
  /// The right-click menu.
  ///
  /// Grouped rather than listed: anything with more than two related entries
  /// (file, frame, playback, geometry, picture, window) is a submenu, which took
  /// it from ~19 rows to 12 — a menu that had to scroll in an ordinary window
  /// was the sign it had outgrown a flat list. What stays at the top level is what has
  /// no group and is reached often.
  ///
  /// The submenu machinery lives here because nothing outside needs it: which
  /// panel is open, where it lands, and the hover bridge that keeps it open
  /// across the gap are all this menu's business. What the menu cannot do for
  /// itself arrives in `actions` — every one of those reaches into the player.
  import { filmBehind } from '$lib/start-screen.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import ContextRows, { type CtxSub, type MenuActions } from '$lib/components/ContextRows.svelte';
  import Glyph, { type GlyphName } from '$lib/components/start/Glyph.svelte';
  import { onMount, tick } from 'svelte';

  import { flipAxis, pointAxis, shiftAxis } from '$lib/floating';
  import { t } from '$lib/i18n.svelte';
  import { keepFocusInView, blockContextMenu, holdSlider } from '$lib/dom';
  import { dismissAdjustConflict, type AdjustParam } from '$lib/picture-adjust.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { firstMenuOfSession, menuLog, menuLogOn } from '$lib/menu-log';

  interface Props {
    /// Where the right-click landed. The menu places itself from it. `sub`
    /// opens with a submenu already out (the picture panel's key).
    at: { x: number; y: number; sub?: 'picture' };
    fullscreen: boolean;
    close: () => void;
    /// Everything the menu cannot do by itself (ContextRows.svelte has the list).
    actions: MenuActions;
  }

  let { at, fullscreen, close, actions }: Props = $props();

  /// The menu's own root, measured to place both the menu and its submenus.
  let ctxEl = $state<HTMLDivElement | undefined>();

  /// The correction applied once the menu has a size to measure, or null before
  /// that. Placed from the menu's real height rather than an estimate —
  /// eyeballed ones go stale as items are added — so it is render → measure →
  /// correct, all before paint. The height cap is the part a clamp alone cannot
  /// do: in the mini window the menu is taller than the whole player, so no
  /// position shows all of it and it has to scroll instead.
  let placed = $state<{ x: number; y: number; maxH: number } | null>(null);

  /// Falls back to the raw click point for the one frame before the
  /// measurement, which is what the page did before this moved into a
  /// component. Derived rather than captured: right-clicking while the menu is
  /// already up hands it a new point, and Svelte may reuse this component
  /// rather than remount it — read once at creation, the menu would stay where
  /// the previous click put it.
  const at_ = $derived(placed ?? { x: at.x, y: at.y, maxH: window.innerHeight });

  $effect(() => {
    const point = at;
    placed = null;
    void tick().then(() => {
      if (!ctxEl) return;
      const v = pointAxis(point.y, ctxEl.offsetHeight, window.innerHeight);
      placed = {
        x: shiftAxis(point.x, ctxEl.offsetWidth, window.innerWidth),
        y: v.pos,
        maxH: v.room,
      };
      if (point.sub) openSubmenu(point.sub);
    });
  });

  /// The keyboard goes into the menu, to the menu itself (no ring), and back
  /// where it was when the menu leaves: Tab is then the menu's rows.
  onMount(() => {
    // The verbose log (menu-log.ts, issue #140): the menu inside the player's window.
    if (menuLogOn()) {
      if (firstMenuOfSession()) menuLog(`session: menu inside the player's window, fullscreen ${fullscreen}`);
      menuLog('level top shown in the page');
    }
    const before = document.activeElement as HTMLElement | null;
    ctxEl?.focus({ preventScroll: true });
    return () => {
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    };
  });

  /// Opened by the keyboard: the panel's first row has it next.
  async function enterSubmenu() {
    await tick();
    ctxSubEl?.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
  }

  /// Which submenu of the context menu is open. An id rather than a boolean
  /// since there are two of them, and only ever one at a time — so the panel
  /// itself still needs a single ref, while the ANCHORS need one each: every
  /// head is always in the DOM, and sharing a ref would leave it pointing at
  /// whichever rendered last rather than at the open one.
  let ctxSubmenu = $state<CtxSub | null>(null);
  let ctxSubEl = $state<HTMLDivElement | undefined>();
  /// One anchor per head, keyed by submenu. A plain object rather than $state:
  /// it is read imperatively by placeSubmenu after a tick, never rendered.
  const ctxWraps: Partial<Record<CtxSub, HTMLDivElement>> = {};
  /// Submenu offset from its parent item, in pixels. Computed after render
  /// from the actual size: eyeballed estimates go stale as items are added —
  /// the same scheme as the clamping of the context menu itself.
  let ctxSubPos = $state<{ left: number; top: number; maxH: number } | null>(null);

  /// Below this window width a menu and its submenu cannot stand side by side
  /// (two 256px menus plus their margins, with room for content that pushes
  /// one of them wider), so the submenu covers the parent instead.
  const SIDE_BY_SIDE_MIN = 600;

  /// Drill-down mode: the submenu takes the parent's place instead of standing
  /// beside it. Decided once, when the menu opens, because it governs how
  /// submenus are *opened* and not only where they land — and a window resized
  /// underneath an open menu is not a case worth chasing.
  ///
  /// `const`, not `$state`: this component is rendered inside `{#if ctxAt}`, so
  /// it mounts afresh on every right-click and the initializer is what re-reads
  /// the width. Nothing assigns it after that, and saying `$state` would claim
  /// otherwise.
  const ctxDrill = window.innerWidth < SIDE_BY_SIDE_MIN;

  let ctxSubTimer: ReturnType<typeof setTimeout> | undefined;

  function openSubmenu(id: CtxSub) {
    clearTimeout(ctxSubTimer);
    if (ctxSubmenu === id) return;
    ctxSubmenu = id;
    void placeSubmenu();
  }

  /// Delayed close — otherwise the submenu collapses right under the cursor.
  /// The path from the item to the submenu is diagonal and briefly crosses the
  /// gap between them, which belongs to neither, so mouseleave concludes the
  /// cursor left entirely. The delay is enough for the cursor to arrive;
  /// entering either area cancels it.
  function closeSubmenuSoon() {
    clearTimeout(ctxSubTimer);
    ctxSubTimer = setTimeout(() => (ctxSubmenu = null), 220);
  }

  /// Hover opens a submenu only when there is room for it beside the menu.
  /// In the mini player the submenu covers the parent, so opening on hover
  /// means the parent is unusable: every pointer move across it lands on
  /// another submenu head, and the menu cannot even be scrolled. There the
  /// submenu is a place you go to deliberately and come back from.
  function hoverSubmenu(which: CtxSub) {
    if (!ctxDrill) openSubmenu(which);
  }

  function hoverLeaveSubmenu() {
    // A slider drag routinely leaves the panel, and closing it under the drag
    // would take the slider away mid-gesture.
    if (!ctxDrill && !peeking) closeSubmenuSoon();
  }

  /// The picture slider being dragged. While one is, both menus go almost
  /// transparent except for that slider's own row, so the adjustment is judged
  /// against the whole frame and not against the part the menu leaves showing.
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

  /// The bars stay away from the first touch of a slider until the picture
  /// panel closes, rather than for the length of each drag: between drags the
  /// pointer moves too, and bars bobbing up in the pauses were the complaint.
  /// A question the panel asked is dropped with it.
  $effect(() => {
    if (ctxSubmenu === 'picture') return;
    chrome.tuning = false;
    dismissAdjustConflict();
  });
  $effect(() => () => {
    chrome.tuning = false;
    dismissAdjustConflict();
  });

  function closeSubmenuNow() {
    clearTimeout(ctxSubTimer);
    ctxSubmenu = null;
  }

  async function placeSubmenu() {
    ctxSubPos = null;
    await tick();
    const wrapEl = ctxSubmenu ? ctxWraps[ctxSubmenu] : undefined;
    if (!ctxSubEl || !wrapEl) return;
    const sub = ctxSubEl.getBoundingClientRect();
    const wrap = wrapEl.getBoundingClientRect();

    // Viewport coordinates, not the wrapper's: the parent menu scrolls when it
    // is taller than the window, and `overflow` clips descendants — an
    // absolutely positioned submenu inside it would be cut off at the parent's
    // own edge. Fixed positioning takes it out of that box, and the parent
    // closes it on scroll rather than dragging it along.
    const h = flipAxis({
      near: wrap.left,
      far: wrap.right,
      size: sub.width,
      limit: window.innerWidth,
      // From the item: the parent's padding and border, and 3px between the two
      // plates. The bridge (`.submenu::before`) is wider than that.
      gap: 9,
      preferBefore: false,
    });
    // Neither side had room — which is the normal case in the mini player,
    // where the window is narrower than two menus side by side. Half-overlapping
    // the parent there reads as a menu growing out of its own middle and being
    // clipped by it; so the submenu covers the parent instead, aligned to it,
    // which is the drill-down every small-screen menu uses. `room` is what the
    // chosen side could actually give.
    const menu = ctxEl?.getBoundingClientRect();
    const cramped = (ctxDrill || h.room < sub.width) && !!menu;
    ctxSubPos = {
      left: cramped ? shiftAxis(menu.left, sub.width, window.innerWidth) : h.pos,
      // Level with the item, slid up only as far as it takes to fit — or with
      // the parent's own top when it is standing in for the parent.
      top: shiftAxis(cramped ? menu.top : wrap.top - 6, sub.height, window.innerHeight),
      maxH: window.innerHeight - 16,
    };
  }
</script>

<!-- `stopPropagation`, so a click inside the menu does not reach the handler
     that closes it (see the note in docs/rules/ui-surfaces.md about hoisted panels losing their
     parent's guards). Nothing to activate: the rows are buttons. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="ctxmenu scrollable afloat"
  use:menuEnds
  class:masked={ctxDrill && !!ctxSubmenu}
  class:peek={!!peeking}
  bind:this={ctxEl}
  style="left: {at_.x}px; top: {at_.y}px; max-height: {at_.maxH}px"
  role="menu"
  tabindex="-1"
  onscroll={closeSubmenuNow}
  onfocusin={keepFocusInView}
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
>
  <ContextRows part="top" {close} {actions} head={submenuHead} {peeking} onpeek={startPeek} closeSubmenu={closeSubmenuNow} />
  <ScrollFade />
</div>
<!-- The panels are rendered OUTSIDE the menu, not inside the item that
     opens them. The menu scrolls when it is taller than the window, and a
     scroll container is a clip: a panel inside it can only be as wide as
     what is left of the menu. Placement is in viewport coordinates either
     way (placeSubmenu), so nothing but the clip depended on the nesting —
     and the hover bridge is geometric, so it does not either. -->
{@render submenuPanel('file')}
{@render submenuPanel('frame')}
{@render submenuPanel('playback')}
{@render submenuPanel('geometry')}
{@render submenuPanel('picture')}
{@render submenuPanel('window')}

{#snippet submenuHead(key: CtxSub, glyph: GlyphName, label: string, disabled: boolean)}
  <!-- Opens on hover and on click — the click is for keyboard and for
       trackpads without hover, and it is the ONLY way in when the window is
       too narrow for a panel beside the menu (see hoverSubmenu). -->
  <div
    class="submenu-wrap"
    role="presentation"
    bind:this={ctxWraps[key]}
    onmouseenter={() => hoverSubmenu(key)}
    onmouseleave={hoverLeaveSubmenu}
  >
    <button
      class="menu-item submenu-head"
      class:open={ctxSubmenu === key}
      {disabled}
      onclick={(e) => {
        if (ctxSubmenu === key) closeSubmenuNow();
        else openSubmenu(key);
        // A press of Enter is a click with no presses of the button in it.
        if (e.detail === 0 && e.currentTarget === document.activeElement && ctxSubmenu === key) void enterSubmenu();
      }}
    >
      <Glyph name={glyph} />
      <span class="label">{label}</span>
      <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path
          d="M6 3.5 10.5 8 6 12.5"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </button>
  </div>
{/snippet}

{#snippet submenuPanel(key: CtxSub)}
  {#if ctxSubmenu === key}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="ctxmenu submenu scrollable"
      use:menuEnds
      class:peek={!!peeking}
      role="menu"
      tabindex="-1"
      onfocusin={keepFocusInView}
      bind:this={ctxSubEl}
      onmouseenter={() => hoverSubmenu(key)}
      onmouseleave={hoverLeaveSubmenu}
      onclick={(e) => e.stopPropagation()}
      ondblclick={(e) => e.stopPropagation()}
      oncontextmenu={blockContextMenu}
      style={ctxSubPos
        ? `left: ${ctxSubPos.left}px; top: ${ctxSubPos.top}px; max-height: ${ctxSubPos.maxH}px`
        : 'left: 0; top: 0; visibility: hidden'}
    >
      {@render submenuBack()}
      <ContextRows part={key} {close} {actions} {peeking} onpeek={startPeek} closeSubmenu={closeSubmenuNow} />
      <ScrollFade />
    </div>
  {/if}
{/snippet}

{#snippet submenuBack()}
  <!-- Only in drill-down: the parent is hidden behind this panel, so without
       a way back the only exit is closing the menu and opening it again. -->
  {#if ctxDrill}
    <button class="menu-item back" onclick={closeSubmenuNow}>
      <svg class="caret" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>{t('ctx.back')}</span>
    </button>
    <div class="menu-sep"></div>
  {/if}
{/snippet}

<style>  .ctxmenu {
    position: fixed;
    z-index: 60;
    /* One minimum for every menu in the app; content widens them from there.
       Wide enough for the five-option speed row, which at 230px gave each
       option 37px and let "1.25×" fill it edge to edge. */
    min-width: 256px;
    /* Taller than the window in the mini player, and on a short screen with a
       long chapter list. The cap comes from the placement (floating.ts), which
       computes it from the room on screen and therefore means the whole box —
       the global border-box reset is what makes the `max-height` it hands over
       mean the same thing. Before the reset this menu rendered 14px taller than
       it was told (6+6 padding, 1+1 border) and ate the 8px margin it was
       meant to keep from the window edge.
       `overflow-x` must be set too: leaving it `visible` next to a scrolling
       axis computes it to `auto`, and a row a fraction of a pixel too wide then
       raises a horizontal bar that eats a row's worth of height. Nothing here
       is meant to scroll sideways. */
    overflow-y: auto;
    overflow-x: hidden;
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    box-shadow: var(--shade);
    padding: 5px;
  }

  /* Nested menu. Opens to the right; with no room there it flips left (the
     browser clamps to the window edge itself through right: 100% on .flip). */
  .submenu-wrap {
    position: relative;
  }

  /* Mantine style: the item is a flex row, the chevron pushed to the right by
     space-between and centered on the line. `margin-left: auto` alone would
     not work — .menu-item is display: block unless a rule lays it out
     otherwise (as the one for a row with a key hint does, further down).
     The selector must use two classes: the rule `.menu-item { display: block }`
     is declared LOWER in the file, and at equal specificity it would win — flex
     silently did not apply, the chevron stayed right after the text and sat on
     the baseline, i.e. above the center of the line. */
  .menu-item.back {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--fg2);
  }

  .menu-item.back .caret {
    flex: none;
  }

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

  /* Drill-down: the submenu stands in for the parent rather than beside it, so
     the parent gets out of the way. `visibility` and not `display`, because the
     placement still measures it — and it works only because the submenu is no
     longer one of its descendants. */
  .ctxmenu.masked {
    visibility: hidden;
  }

  .ctxmenu.submenu {
    /* Fixed, not absolute: the parent scrolls, and a scroll container clips
       what sticks out of it. Placed in viewport coordinates by placeSubmenu. */
    position: fixed;
    /* left/top come from JS, computed from the actual size (placeSubmenu). Wide
       enough for three named scopes in one row of cells. */
    min-width: 300px;
  }

  /* An invisible bridge across the gap between the item and the submenu:
     extends the hover area by 10px on both sides, so ordinary cursor movement
     never leaves the submenu and the close delay is not even needed. It goes
     under the block itself (z-index: -1) so it does not intercept clicks on the
     items. Works both ways — the submenu can also open to the left when there
     is no room on the right. */
  .ctxmenu.submenu::before {
    content: '';
    position: absolute;
    inset: 0 -10px;
    z-index: -1;
  }

  /* See-through while a picture slider is dragged (`peeking`). Everything but
     the slider in hand fades out, and the menus' own fill with it, so the frame
     is judged whole. The live row keeps a backing of its own: over a bright
     frame a white track on nothing would be lost. */
  .ctxmenu {
    transition: background-color 0.15s ease, border-color 0.15s ease;
  }

  .ctxmenu > :global(*) {
    transition: opacity 0.15s ease;
  }

  .ctxmenu.peek {
    background: transparent;
    backdrop-filter: none;
    border-color: transparent;
    box-shadow: none;
  }

  .ctxmenu.peek > :global(:not(.adjust)),
  .ctxmenu.peek > :global(.scrollfade),
  .ctxmenu.peek :global(.adj-row:not(.live)) {
    opacity: 0;
  }

  .ctxmenu.peek :global(.adj-row.live) {
    background: rgba(var(--sheet-rgb), 0.9);
  }

  @media (prefers-reduced-motion: reduce) {
    .ctxmenu,
    .ctxmenu > :global(*) {
      transition: none;
    }
  }

  /* `.speedopt` itself lives in app.css: the delay stepper in the track menus
     is a sibling component using the same class, and a scoped copy here left
     that one unstyled. */</style>
