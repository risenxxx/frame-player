<script lang="ts">
  /// One row of cards (or two, filled a column at a time) that scrolls across: the wheel, a trackpad,
  /// the arrow keys, two arrows over its ends, and a fade at an end there is more beyond.
  ///
  /// How long it is and how wide it is seen are its caller's arithmetic (`home-layout.ts`) and not a
  /// measurement, so the fades and the arrows are right in the first frame.
  import type { Snippet } from 'svelte';
  import { t } from '$lib/i18n.svelte';
  import { railStep } from '$lib/home-layout';
  import { RailWheel } from '$lib/wheel';
  import Glyph from './Glyph.svelte';

  interface Props {
    label: string;
    /// Its height, whatever is in it.
    height: number;
    /// How much of it is seen, and how long it is, its margins included.
    view: number;
    length: number;
    /// Margins inside it: a rail that reaches the window's edge starts on the page's line.
    pad: { left: number; right: number };
    rows?: 1 | 2;
    gap: number;
    rowGap?: number;
    /// Where an arrow stands, down from the top: the middle of what it moves.
    arrow: number;
    /// The middle of the rail when everything fits.
    centered?: boolean;
    x?: number;
    children: Snippet;
  }

  let { label, height, view, length, pad, rows = 1, gap, rowGap = 0, arrow, centered = false, x = $bindable(0), children }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();

  /// Room for an end card's focus ring (2px at 1px out) and its hover ring, where the rail does not
  /// reach the window's edge: the box that scrolls stands this much out on that side and its row is
  /// padded by as much, so the cards line up where they did and nothing of theirs is clipped
  /// (beta.67: the first and the last card's ring cut by the rail). Where a side has a margin of its
  /// own (`pad`), that margin is the room.
  const RING = 6;
  const outL = $derived(pad.left > 0 ? 0 : RING);
  const outR = $derived(pad.right > 0 ? 0 : RING);

  const span = $derived(Math.max(0, length - view));
  const at = $derived(Math.min(x, span));
  const before = $derived(at > 1);
  const after = $derived(at < span - 1);

  function page(dir: -1 | 1) {
    // Just under a full view, so the card at the edge stays and carries the eye across.
    el?.scrollBy({ left: dir * view * 0.8, behavior: 'smooth' });
  }

  /// Up and down is the page's where the page scrolls, and the rail's where nothing else would move: a
  /// mouse has one wheel. Across is the rail's. All of it is done here, by the direction the gesture
  /// takes in its first 30px (`RailWheel`), and none of it is left to the engine, for three things it did:
  /// - it gives a box that scrolls only sideways the vertical wheel as well, so a rail in a page that
  ///   scrolls held the page under the pointer;
  /// - in a swipe across, the momentum's up-and-down part moved the rail too, backwards: a fast swipe
  ///   ended swinging back by as much as 22px (measured, `hptr:swipetail` and `rlog` of FPUI_GLASS_SEQ);
  /// - an arrow that appears under the pointer (the first scroll shows it) took the rest of the swipe:
  ///   the rail stopped 4px in. So the handler is on the rail, the arrows included.
  /// What a cancelled event moves is moved a frame later: written during the event, it was undone, since
  /// Skathi puts every box under the pointer back where it found them after a cancelled wheel
  /// (measured: the rail stayed at 0 through a whole swipe).
  const wheel = new RailWheel();
  let owed = { page: 0, rail: 0 };
  let paying = 0;
  function pay() {
    paying = 0;
    const screen = el?.closest('.start');
    if (screen && owed.page) screen.scrollTop += owed.page;
    if (el && owed.rail) el.scrollLeft += owed.rail;
    owed = { page: 0, rail: 0 };
  }
  function onwheel(e: WheelEvent) {
    const screen = el?.closest('.start');
    if (!el || !screen || e.ctrlKey) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view : 1;
    const { way, by } = wheel.route(e.deltaX * k, e.deltaY * k, performance.now());
    if (way === 'across') owed.rail += by;
    else if (way === 'down') {
      if (!e.shiftKey && screen.scrollHeight > screen.clientHeight + 1) owed.page += by;
      else owed.rail += by;
    }
    if (!paying && (owed.page || owed.rail)) paying = requestAnimationFrame(pay);
  }

  /// The cards in order, by the control that has the keyboard: what opens one, or its menu.
  function stops(of: Element): HTMLElement[] {
    const kind = of.matches('.card-more') ? '.card-more' : '.card-open';
    return [...(el?.querySelectorAll<HTMLElement>(kind) ?? [])];
  }

  function onkeydown(e: KeyboardEvent) {
    const from = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !from.matches('.card-open, .card-more')) return;
    const list = stops(from);
    const to = railStep(e.key, list.indexOf(from), list.length, rows);
    if (!/^(Arrow|Home|End)/.test(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (to !== null) list[to].focus();
  }

  /// Skathi moves the focus and leaves the box where it was.
  function onfocusin(e: FocusEvent) {
    const card = (e.target as HTMLElement).closest('[data-card]');
    if (!el || !card) return;
    const r = el.getBoundingClientRect();
    const box = { left: r.left + outL, right: r.right - outR };
    const c = card.getBoundingClientRect();
    const edge = Math.max(pad.left, 12);
    if (c.left < box.left + edge) el.scrollBy({ left: c.left - box.left - edge });
    else if (c.right > box.right - edge) el.scrollBy({ left: c.right - box.right + edge });
  }
</script>

<!-- The wheel is the rail's, over its arrows too (`onwheel`). -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="rail" style="width: {view}px; height: {height}px" {onwheel}>
  <!-- The list is what the keyboard walks; the div itself takes nothing. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="rail-view"
    style:margin-left="{-outL}px"
    style:margin-right="{-outR}px"
    class:faded={before || after}
    style:--fade-a={before ? '36px' : '0px'}
    style:--fade-b={after ? '36px' : '0px'}
    bind:this={el}
    onscroll={() => (x = el?.scrollLeft ?? 0)}
    {onkeydown}
    {onfocusin}
  >
    <div
      class="rail-row"
      class:two={rows === 2}
      class:centered={centered && span === 0}
      role="list"
      aria-label={label}
      style="column-gap: {gap}px; row-gap: {rowGap}px; padding: 0 {pad.right + outR}px 0 {pad.left + outL}px; width: {Math.max(length, view) + outL + outR}px; height: {height}px"
    >
      {@render children()}
    </div>
  </div>
  {#if before}
    <button class="rail-arrow prev" style="top: {arrow - 17}px; left: {pad.left > 0 ? 10 : -16}px" tabindex="-1" aria-label={t('start.rail_prev')} onclick={() => page(-1)}>
      <Glyph name="back" size={16} />
    </button>
  {/if}
  {#if after}
    <button class="rail-arrow" style="top: {arrow - 17}px; right: {pad.right > 0 ? 10 : -16}px" tabindex="-1" aria-label={t('start.rail_next')} onclick={() => page(1)}>
      <Glyph name="next" size={16} />
    </button>
  {/if}
</div>

<style>
  .rail {
    position: relative;
    flex: none;
  }

  /* The margin is the focus ring's: a ring lies outside its box, and what scrolls clips (the sides'
     are written by the script, `RING`). */
  .rail-view {
    margin-top: -5px;
    margin-bottom: -5px;
    padding: 5px 0;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
  }

  .rail-view.faded {
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--fade-a), #000 calc(100% - var(--fade-b)), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 var(--fade-a), #000 calc(100% - var(--fade-b)), transparent 100%);
  }

  .rail-row {
    display: flex;
    align-items: flex-start;
  }

  .rail-row.centered {
    justify-content: center;
  }

  .rail-row.two {
    flex-direction: column;
    flex-wrap: wrap;
    align-content: flex-start;
  }

  .rail-arrow {
    position: absolute;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border: 1px solid var(--plate-line);
    border-radius: 50%;
    background: var(--plate);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
    color: var(--fg);
    opacity: 0;
    cursor: pointer;
  }

  .rail:hover .rail-arrow,
  .rail:focus-within .rail-arrow {
    opacity: 1;
  }

  .rail-arrow:hover {
    background: rgba(44, 44, 50, 0.94);
  }
</style>
