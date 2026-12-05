<script lang="ts">
  /// The home screen's three layouts as small pictures of themselves. Applied as it is picked: the
  /// screen is right behind the sheet when nothing is playing.
  ///
  /// Under the pointer (350 ms), or with the keyboard's focus, a card shows the home it gives, larger
  /// and drawn by the page (`HomePreview`): in the settings as a card under the one pointed at, in
  /// onboarding as a card beside the panel (the owner's choices of «Детали 2», 7). The rules of when
  /// are `PreviewHover`'s (`layout-preview.ts`); Escape takes it away before anything else.
  import { onMount, tick } from 'svelte';
  import { HOME_LAYOUTS, type HomeLayout } from '$lib/home-layout';
  import { home, setHomeLayout } from '$lib/home.svelte';
  import { t } from '$lib/i18n.svelte';
  import { PreviewHover } from '$lib/layout-preview';
  import HomePreview from './HomePreview.svelte';

  /// Onboarding's panel: the pictures lower, and the names shorter (the settings' in full for a reader).
  let { low = false }: { low?: boolean } = $props();

  /// The preview's width: the settings' 360, onboarding's 380 (300 in a window under 1000 wide).
  const width = $derived(low ? (innerWidth < 1000 ? 300 : 380) : 360);
  const GAP = 12;

  /// The pictures' lengths, CSS pixels at 1x: in the settings and, at about two thirds, in onboarding.
  /// Each is drawn as whole device pixels (`snap`): at 125 % or 175 % a 1px line or a 5px bar falls
  /// between pixels, and on Windows the hairlines of these pictures came and went with the pixel they
  /// landed on.
  const NORMAL = {
    'pic-h': 76, 'pad-top': 12, 'classic-top': 7, 'classic-gap': 8, 'name-gap': 5, 'col-pad-y': 10, 'col-pad-x': 8,
    'word-w': 34, 'word-h': 5, r: 2, 'ways-gap': 4, 'way-w': 14, 'way-h': 5, 'col-way-h': 6, 'lists-gap': 6,
    'center-below': 8, 'center-left': 8, 'col-lists-top': 12, 'col-lists-left': 10, 'rail-gap': 5, 'still-w': 34,
    'still-h': 20, 'classic-still-w': 26, 'classic-still-h': 16, 'torrent-w': 30, 'torrent-h': 11,
    'classic-torrent-w': 37, border: 1.5, hair: 1,
  };
  const LOW: typeof NORMAL = {
    'pic-h': 46, 'pad-top': 7, 'classic-top': 5, 'classic-gap': 5, 'name-gap': 5, 'col-pad-y': 7, 'col-pad-x': 6,
    'word-w': 26, 'word-h': 4, r: 2, 'ways-gap': 3, 'way-w': 10, 'way-h': 4, 'col-way-h': 4, 'lists-gap': 4,
    'center-below': 5, 'center-left': 6, 'col-lists-top': 7, 'col-lists-left': 7, 'rail-gap': 3, 'still-w': 22,
    'still-h': 13, 'classic-still-w': 18, 'classic-still-h': 10, 'torrent-w': 20, 'torrent-h': 7,
    'classic-torrent-w': 26, border: 1.5, hair: 1,
  };
  /// The display's scale, again when the window moves to another display (a resize is reported then).
  let dpr = $state(window.devicePixelRatio || 1);
  const snap = (n: number) => Math.max(1, Math.round(n * dpr)) / dpr;
  /// The row of cards' width: the column picture's divider stands at a third of a card, on a whole pixel.
  let rowW = $state(0);
  const vars = $derived(
    [
      ...Object.entries(low ? LOW : NORMAL).map(([name, n]) => `--hl-${name}: ${snap(n)}px`),
      `--hl-col-w: ${snap(((rowW - 2 * 8) / 3) * 0.34)}px`,
    ].join('; '),
  );

  let shown = $state<HomeLayout | null>(null);
  let closing = $state(false);
  let place = $state({ left: 0, top: 0, arrow: 0, side: 'below' as 'below' | 'above' | 'beside' });
  let cardEls: Record<string, HTMLElement> = {};
  let popEl = $state<HTMLElement | undefined>();
  let closeTimer = 0;

  const hover = new PreviewHover<HomeLayout>(
    (v) => {
      clearTimeout(closeTimer);
      if (v) {
        closing = false;
        const t0 = performance.now();
        shown = v;
        void tick().then(() => {
          placeIt();
          // What drawing it costs, for the record (the verbose log, and a test run's console).
          requestAnimationFrame(() => console.debug(`[preview] ${v} ${low ? 'onboarding' : 'settings'} ${(performance.now() - t0).toFixed(1)} ms to the first frame`));
        });
      } else if (shown) {
        // Out over 100 ms, then gone.
        closing = true;
        closeTimer = setTimeout(() => {
          shown = null;
          closing = false;
        }, 100) as unknown as number;
      }
    },
    { set: (f, ms) => setTimeout(f, ms) as unknown as number, clear: (id) => clearTimeout(id) },
  );

  /// A place on a whole device pixel, so the picture inside the plate starts on one.
  const onPixel = (v: number) => Math.round(v * dpr) / dpr;

  /// Beside onboarding's panel (to its left, at the card's height), or under the card pointed at in the
  /// settings (over it where there is no room below), inside the window by 8px.
  function placeIt() {
    const card = shown ? cardEls[shown] : null;
    if (!card || !popEl) return;
    const r = card.getBoundingClientRect();
    const h = popEl.offsetHeight;
    const panel = low ? card.closest('.onb-panel')?.getBoundingClientRect() : null;
    if (panel) {
      const top = Math.max(8, Math.min(innerHeight - h - 8, r.top + r.height / 2 - h / 2));
      place = { left: onPixel(panel.left - GAP - width), top: onPixel(top), arrow: r.top + r.height / 2 - onPixel(top), side: 'beside' };
      return;
    }
    const left = Math.max(8, Math.min(innerWidth - width - 8, r.left + r.width / 2 - width / 2));
    const below = r.bottom + GAP + h <= innerHeight - 8;
    place = { left: onPixel(left), top: onPixel(below ? r.bottom + GAP : r.top - GAP - h), arrow: r.left + r.width / 2 - onPixel(left), side: below ? 'below' : 'above' };
  }

  /// The picture stands at the document's root: inside the sheet or onboarding's panel, both of which
  /// blur what is behind them, a `position: fixed` box is placed against them and cut by them.
  function atRoot(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && hover.escape()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    // A box that scrolls the cards away takes the picture with them; any other scroll is not ours.
    const onScroll = (e: Event) => {
      const card = shown ? cardEls[shown] : null;
      if (card && e.target instanceof Node && e.target.contains(card)) hover.escape();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      clearTimeout(closeTimer);
      hover.escape();
    };
  });
</script>

<svelte:window onresize={() => (dpr = window.devicePixelRatio || 1)} />

<div class="hl-cards" class:low role="group" aria-label={t('set.home_layout')} style={vars} bind:clientWidth={rowW}>
  {#each HOME_LAYOUTS as v (v)}
    <button
      class="hl-card"
      class:sel={home.layout === v}
      aria-pressed={home.layout === v}
      aria-label={low ? t(`set.home_layout_${v}`) : undefined}
      bind:this={cardEls[v]}
      onpointerenter={(e) => {
        if (e.pointerType !== 'touch') hover.enter(v);
      }}
      onpointerleave={() => hover.leave()}
      onfocus={(e) => {
        if ((e.currentTarget as HTMLElement).matches(':focus-visible')) hover.focus(v);
      }}
      onblur={() => hover.leave()}
      onclick={() => setHomeLayout(v)}>
      <span class="hl-pic {v}">
        <span class="hl-name">
          <span class="hl-word"></span>
          <span class="hl-ways"><span class="hl-way on"></span><span class="hl-way"></span><span class="hl-way"></span></span>
        </span>
        <span class="hl-lists">
          <span class="hl-rail"><span class="hl-still"></span><span class="hl-still"></span><span class="hl-still"></span></span>
          {#if v !== 'center'}
            <span class="hl-rail"><span class="hl-torrent"></span><span class="hl-torrent"></span></span>
          {/if}
        </span>
      </span>
      <span class="hl-label">{t(low ? `onb.home_${v}` : `set.home_layout_${v}`)}</span>
    </button>
  {/each}
</div>

{#if shown}
  <div
    class="hl-pop {place.side}"
    class:closing
    style="left: {place.left}px; top: {place.top}px; width: {width}px; --arrow: {place.arrow}px"
    role="tooltip"
    bind:this={popEl}
    use:atRoot
  >
    <HomePreview layout={shown} width={width - 16} />
    <div class="hl-pop-text">
      <b>{t(`set.home_layout_${shown}`)}</b>
      <span>{t(`set.home_layout_${shown}_desc`)}</span>
    </div>
    <i class="hl-pop-arrow" aria-hidden="true"></i>
  </div>
{/if}

<style>
  /* The preview: a plate of the menus' material, over everything of the sheet or the panel, with a
     pointer to the card it is the picture of. In 140 ms from 0.97, out in 100 ms (no scale under reduced
     motion). */
  .hl-pop {
    position: fixed;
    z-index: 95;
    padding: 8px 8px 10px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    cursor: default;
    pointer-events: none;
    animation: hl-pop-in 140ms ease-out;
  }

  .hl-pop.closing {
    opacity: 0;
    transition: opacity 100ms ease-in;
  }

  @keyframes hl-pop-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .hl-pop {
      animation: none;
    }
  }

  .hl-pop-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 8px 4px 0;
    font-size: 13px;
    line-height: 18px;
  }

  .hl-pop-text b {
    font-weight: 600;
  }

  .hl-pop-text span {
    color: var(--fg2);
  }

  /* A square turned by 45°, half of it out of the plate. */
  .hl-pop-arrow {
    position: absolute;
    width: 12px;
    height: 12px;
    border: 1px solid var(--plate-line);
    background: var(--plate);
    transform: rotate(45deg);
  }

  .hl-pop.below .hl-pop-arrow {
    top: -7px;
    left: calc(var(--arrow) - 6px);
    border-right: none;
    border-bottom: none;
  }

  .hl-pop.above .hl-pop-arrow {
    bottom: -7px;
    left: calc(var(--arrow) - 6px);
    border-left: none;
    border-top: none;
  }

  .hl-pop.beside .hl-pop-arrow {
    right: -7px;
    top: calc(var(--arrow) - 6px);
    border-left: none;
    border-bottom: none;
  }

  .hl-cards {
    display: flex;
    gap: 8px;
  }

  /* The look's own cards (LookChoices). */
  .hl-card {
    flex: 1 1 0;
    min-width: 0;
    display: block;
    padding: 0;
    border: var(--hl-border) solid var(--line);
    border-radius: var(--r1);
    background: var(--card);
    overflow: hidden;
    cursor: pointer;
  }

  .hl-card:hover {
    border-color: var(--line-hi);
  }

  .hl-card.sel {
    border-color: var(--accent-hi);
  }

  .hl-pic {
    display: flex;
    height: var(--hl-pic-h);
    overflow: hidden;
    background: var(--base);
  }

  .hl-pic.center,
  .hl-pic.classic {
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding-top: var(--hl-pad-top);
  }

  .hl-pic.classic {
    justify-content: flex-start;
    gap: var(--hl-classic-gap);
    padding-top: var(--hl-classic-top);
  }

  .hl-name {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--hl-name-gap);
  }

  .hl-pic.columns .hl-name {
    flex: none;
    align-items: stretch;
    width: var(--hl-col-w);
    padding: var(--hl-col-pad-y) var(--hl-col-pad-x);
    border-right: var(--hl-hair) solid var(--line);
  }

  .hl-word {
    display: block;
    width: var(--hl-word-w);
    height: var(--hl-word-h);
    border-radius: var(--hl-r);
    background: var(--fg);
  }

  .hl-ways {
    display: flex;
    gap: var(--hl-ways-gap);
  }

  .hl-pic.columns .hl-ways {
    flex-direction: column;
  }

  .hl-way {
    display: block;
    width: var(--hl-way-w);
    height: var(--hl-way-h);
    border-radius: var(--hl-r);
    background: var(--fill-hi);
  }

  .hl-pic.columns .hl-way {
    width: 100%;
    height: var(--hl-col-way-h);
  }

  .hl-way.on {
    background: var(--accent);
  }

  .hl-lists {
    display: flex;
    flex-direction: column;
    gap: var(--hl-lists-gap);
  }

  .hl-pic.center .hl-lists {
    width: 100%;
    padding: 0 0 var(--hl-center-below) var(--hl-center-left);
  }

  .hl-pic.columns .hl-lists {
    flex: 1;
    min-width: 0;
    padding: var(--hl-col-lists-top) 0 0 var(--hl-col-lists-left);
  }

  .hl-pic.classic .hl-lists {
    align-items: center;
    width: 100%;
  }

  .hl-rail {
    display: flex;
    gap: var(--hl-rail-gap);
  }

  .hl-still {
    display: block;
    flex: none;
    width: var(--hl-still-w);
    height: var(--hl-still-h);
    border-radius: var(--hl-r);
    background: var(--fill-hi);
  }

  .hl-pic.classic .hl-still {
    width: var(--hl-classic-still-w);
    height: var(--hl-classic-still-h);
  }

  .hl-torrent {
    display: block;
    flex: none;
    width: var(--hl-torrent-w);
    height: var(--hl-torrent-h);
    border-radius: var(--hl-r);
    background: var(--fill);
  }

  .hl-pic.classic .hl-torrent {
    width: var(--hl-classic-torrent-w);
  }

  .hl-label {
    display: block;
    padding: 6px 4px;
    color: var(--fg);
    font-size: 12.5px;
    line-height: 17px;
    text-align: center;
  }

  /* Low: the same pictures at about two thirds (the LOW lengths), and the label as onboarding's other cards have it. */
  .hl-cards.low .hl-label {
    padding: 4px 2px 5px;
    color: var(--fg2);
    font-size: 12px;
    line-height: 16px;
  }

  .hl-cards.low .hl-card.sel .hl-label {
    color: #ffffff;
    font-weight: 600;
  }
</style>
