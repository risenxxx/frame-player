<script lang="ts" module>
  import type { GlyphName } from './Glyph.svelte';

  export interface MenuRow {
    glyph: GlyphName;
    name: string;
    act: () => void;
    /// Coloured under the pointer alone.
    danger?: boolean;
    /// Cannot be chosen now, and why.
    why?: string;
    /// Starts a group.
    parted?: boolean;
  }

  export interface CardMenuState {
    title?: string;
    rows: MenuRow[];
    /// Where: a point (a right click), or the button it hangs from.
    point?: { x: number; y: number };
    anchor?: HTMLElement;
    /// Opened by a key: the first row has it.
    keyboard: boolean;
  }
</script>

<script lang="ts">
  import { menuEnds } from '$lib/menu-ends';
  /// A card's menu, in the page: what the "…" and a right click on a card open.
  ///
  /// Drawn outside `.overlay`, which scrolls, in the window's coordinates, and gone as soon as
  /// anything moves under it.
  import { onMount, tick } from 'svelte';
  import { blockContextMenu, keepFocusInView } from '$lib/dom';
  import { pointAxis, shiftAxis } from '$lib/floating';
  import Glyph from './Glyph.svelte';

  let { menu, onclose }: { menu: CardMenuState; onclose: () => void } = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Rendered hidden, measured, shown.
  let place = $state<{ x: number; y: number; max: number } | null>(null);
  let opener: HTMLElement | null = null;

  const rowsOf = () => [...(el?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];

  $effect(() => {
    const { point, anchor, keyboard } = menu;
    void tick().then(() => {
      if (!el) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const a = anchor?.getBoundingClientRect();
      const x = a ? a.right - w : (point?.x ?? 0);
      let v = pointAxis(a ? a.bottom + 4 : (point?.y ?? 0), h, window.innerHeight);
      // Over its button, not on it.
      if (a && v.pos < a.bottom) v = pointAxis(a.top - 4, h, window.innerHeight);
      place = { x: shiftAxis(x, w, window.innerWidth), y: v.pos, max: v.room };
      if (keyboard) rowsOf()[0]?.focus();
      else el.focus({ preventScroll: true });
    });
  });

  onMount(() => {
    const box = el;
    opener = menu.anchor ?? (document.activeElement as HTMLElement | null);
    const away = (e: Event) => {
      const at = e.target as Element | null;
      // The button it hangs from closes it by itself.
      if (at && (el?.contains(at) || menu.anchor?.contains(at))) return;
      onclose();
    };
    const onkey = (e: KeyboardEvent) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      const rows = rowsOf();
      const now = rows.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape' || e.key === 'Tab') onclose();
      else if (step) rows[now < 0 ? (step > 0 ? 0 : rows.length - 1) : (now + step + rows.length) % rows.length]?.focus();
      else if (e.key === 'Home') rows[0]?.focus();
      else if (e.key === 'End') rows[rows.length - 1]?.focus();
      // A row is pressed by its own key; the player's hotkeys are not for now.
      else if (e.key !== 'Enter' && e.key !== ' ') return e.stopPropagation();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', onkey, true);
    window.addEventListener('resize', onclose);
    window.addEventListener('blur', onclose);
    // A scroll does not bubble, hence the capture.
    window.addEventListener('scroll', away, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', onkey, true);
      window.removeEventListener('resize', onclose);
      window.removeEventListener('blur', onclose);
      window.removeEventListener('scroll', away, true);
      const at = document.activeElement;
      // Left with the keyboard nowhere, or on a row that has gone.
      if (opener?.isConnected && (!at || at === document.body || at === document.documentElement || box?.contains(at))) {
        opener.focus({ preventScroll: true });
      }
    };
  });

  /// The page's own key handler is on the window too and runs the player's actions: a key pressed on a
  /// row is the row's.
  const hold = (e: Event) => e.stopPropagation();
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="cardmenu scrollable"
  use:menuEnds
  role="menu"
  tabindex="-1"
  aria-label={menu.title}
  bind:this={el}
  style="left: {place?.x ?? 0}px; top: {place?.y ?? 0}px; max-height: {place ? `${place.max}px` : 'none'}; visibility: {place ? 'visible' : 'hidden'}"
  onclick={hold}
  ondblclick={hold}
  onkeydown={hold}
  onfocusin={keepFocusInView}
  oncontextmenu={blockContextMenu}
>
  {#if menu.title}<div class="menu-title">{menu.title}</div>{/if}
  {#each menu.rows as row (row.name)}
    {#if row.parted}<div class="menu-sep"></div>{/if}
    <button class="menu-item choice" class:danger={row.danger} role="menuitem" disabled={!!row.why} data-tip={row.why} onclick={row.act}>
      <Glyph name={row.glyph} />
      <span class="choice-name">{row.name}</span>
    </button>
  {/each}
</div>

<style>
  .cardmenu {
    position: fixed;
    z-index: 60;
    min-width: 210px;
    max-width: calc(var(--win-w) - 16px);
    padding: 5px;
    overflow-x: hidden;
    overflow-y: auto;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
  }

  .cardmenu:focus-visible {
    outline: none;
  }

  /* The glyph follows the row's colour: app.css holds it at --fg2 otherwise. */
  .menu-item.danger:hover:not(:disabled),
  .menu-item.danger:hover:not(:disabled) > :global(.glyph) {
    color: var(--error);
  }
</style>
