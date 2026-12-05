<script lang="ts" module>
  /// The button a panel was opened from with the keyboard, across the panels it
  /// is followed by, and whether one that closed is waiting for the next.
  const keyboard: { opener: HTMLElement | null; handed: boolean } = { opener: null, handed: false };
</script>

<script lang="ts">
  import { deferWhileResizing, forgetDeferred } from '$lib/chrome.svelte';
  import { menuEnds } from '$lib/menu-ends';
  /// The part of an OSC panel that scrolls, and the statement that it does.
  ///
  /// Every panel over the control bar — the queue, the chapters, the two track
  /// menus, the cast picker and the overflow panel — wraps its rows in this.
  /// The panel itself (`.menu`, in app.css) keeps the shape, the fill and the
  /// border; what is in here is the list, its scrollbar, and the two edges that
  /// say the list goes on past them.
  ///
  /// **A mask, where the dialogs paint.** `ScrollFade` lays the sheet's own
  /// fill back over the text, which is right for a sheet: it stands on a dimmed
  /// backdrop, and the 3% of picture the paint takes away there is at most
  /// 4/255. A panel is 0.94 over the picture itself, undimmed, so the same
  /// paint removes 6% of up to 255 — measured over white, the band came out at
  /// 16 against the panel's 30, a dark rectangle with its own left and right
  /// edges, stopping short of the scrollbar. That is the darker band `MenuBack`
  /// records twice, and no tint fixes it: anything painted over a see-through
  /// surface adds to its alpha. A mask is the one thing that takes the rows
  /// away and leaves the surface under them as it was — and a mask covers
  /// everything the masked element paints, its own background included, which
  /// is why the list had to become a box of its own inside the panel rather
  /// than the panel.
  ///
  /// **The scrollbar is counted in the panel's width from the first layout.**
  /// A panel is as wide as its longest row. WebKit leaves an `overflow: auto`
  /// bar out of that width on the layout that discovers the bar is needed, and
  /// counts it on every layout after — so a panel opened 10px too narrow, its
  /// longest names cut to an ellipsis by the bar that had just taken their
  /// room, and grew to fit them at the first thing that dirtied its layout.
  /// That was the pointer arriving: the row's hover styles are enough. Measured
  /// in a WKWebView harness against the built stylesheet — 318px and four names
  /// cut on a fresh layout, 328px and none after adding the hover declarations
  /// to one row. Blink counts the bar from the start (327px in every state), so
  /// this was only ever wrong on macOS. `overflow-y: scroll` is counted by both
  /// on the first layout (measured: 328px fresh), so the list is given that for
  /// as long as it has something to scroll, and `auto` back when it fits —
  /// where a permanent `scroll` would hold 10px on one side of a panel whose
  /// rows are inset 6px on both.
  import { onMount, type Snippet } from 'svelte';

  import { keepFocusInView } from '$lib/dom';

  interface Props {
    children: Snippet;
  }

  let { children }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Something is past the bottom edge. False whenever the list fits, which is
  /// what keeps both edges off entirely.
  let more = $state(false);
  /// Something is past the top one. The chapter list and the queue open
  /// scrolled to the entry being played, so this is as often true on arrival
  /// as `more` is.
  let above = $state(false);
  /// Suppresses the transition for one update — see `jump` below.
  let instant = $state(false);

  /// A panel opened from the keyboard takes the keyboard: the chosen row, or the
  /// first. One panel replaced by another (the overflow's) hands it over, and the
  /// last one to close gives it back to the button it came from. Opened with the
  /// pointer, nothing is focused and no ring is drawn.
  onMount(() => {
    const at = document.activeElement as HTMLElement | null;
    if (at?.matches('.menu-toggle:focus-visible')) keyboard.opener = at;
    else if (!keyboard.handed) keyboard.opener = null;
    keyboard.handed = false;
    if (keyboard.opener) {
      (el?.querySelector<HTMLElement>('.sel:not(:disabled)') ?? el?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    }
    return () => {
      if (!keyboard.opener || !el?.contains(document.activeElement)) return;
      const opener = keyboard.opener;
      keyboard.handed = true;
      setTimeout(() => {
        if (!keyboard.handed) return;
        keyboard.handed = false;
        if (opener.isConnected) opener.focus();
      });
    };
  });

  /// A pixel or two of slack, for the reason `ScrollFade` carries the same:
  /// `scrollHeight` and the sum of the fractional row heights do not always
  /// agree to the last unit, and an edge that never goes away on a list
  /// already scrolled to its end is worse than one that leaves a hair early.
  const EDGE = 2;

  /// How much of each end fades: a row and a third.
  const FADE = 42;

  /// A chevron's click: just under a view, so the row at the edge stays in
  /// sight and carries the eye across — the recents rail's arrows, turned on
  /// their side. The scroll this starts arrives as the viewer's own, so the
  /// edges fade as they do under a wheel.
  function page(dir: -1 | 1) {
    el?.scrollBy({ top: dir * el.clientHeight * 0.8, behavior: 'smooth' });
  }

  /// The two ends' fade, as the list's mask, in pixels of its own box. Skathi drew none of the
  /// stylesheet's mask (two layers, the stops `calc()`s of registered properties): the list ended
  /// hard under its chevron (beta.67). One layer of plain percentages of the list's height, written
  /// here at every measure, is what it draws: a stop `calc(100% - 42px)` drops the whole layer, and a
  /// stop in px is read in device pixels, half the length at 2x (both measured). The height it is
  /// written for is watched for the panel's first half second, frame by frame: the list grows as
  /// the panel opens and its rows arrive, and painted for an early height it was cut there; the scrollbar fades with the rows at the ends now, and an end comes and goes at
  /// once rather than over 140 ms.
  let paintedH = 0;
  function paintMask(box: HTMLElement, top: number, bottom: number) {
    const h = box.offsetHeight;
    paintedH = h;
    const at = (px: number) => `${((px / h) * 100).toFixed(2)}%`;
    const image =
      h > 0 && (top || bottom)
        ? `linear-gradient(to bottom, transparent 0%, transparent ${at(top * 0.24)}, rgba(0, 0, 0, 0.22) ${at(top * 0.52)}, #000 ${at(top)}, ` +
          `#000 ${at(h - bottom)}, rgba(0, 0, 0, 0.22) ${at(h - bottom * 0.52)}, transparent ${at(h - bottom * 0.24)}, transparent 100%)`
        : '';
    box.style.setProperty('mask-image', image);
    box.style.setProperty('-webkit-mask-image', image);
  }

  $effect(() => {
    const box = el;
    const frame = box?.parentElement;
    const panel = frame?.parentElement;
    if (!box || !frame || !panel) return;

    let raf = 0;
    let clear = 0;
    /// **Only a scroll earns the transition** — the rule `ScrollFade` records,
    /// for the reason it records: an edge that grows in answers the viewer's
    /// own gesture, and one that creeps in a beat after the panel opened or
    /// its content changed reads as a flicker. Set before the measure rather
    /// than inside it, so the flag and the two states reach the DOM in one
    /// flush.
    let jump = true;
    const measure = () => {
      raf = 0;
      /// Decided on the local, never on `instant`: reading back a `$state`
      /// this effect writes would subscribe the effect to itself (the
      /// ScrollFade lesson, 95 class writes in 1.5s on an idle box).
      const now = jump;
      jump = false;
      /// First, because it decides the panel's width and therefore everything
      /// read below. No slack here: the question is whether a bar exists, and
      /// one pixel of content too many is enough to raise it.
      box.style.overflowY = box.scrollHeight > box.clientHeight ? 'scroll' : '';
      /// The bar's width is kept out of the mask and out of the chevrons'
      /// centering, so both need to know it — read off the box rather than
      /// copied from the scrollbar skin in app.css.
      frame.style.setProperty('--menu-bar', `${box.offsetWidth - box.clientWidth}px`);
      /// **The edges are for a panel at its full height.** Once the window is
      /// what limits the panel — a short window, the mini player — the list is
      /// visibly cut off by the window itself, which says "scroll" without any
      /// help, and two 42px edges would be most of what is left of it. Both
      /// numbers are the panel's own (`--menu-cap` and the `max-height` built
      /// from it, in app.css), read here rather than repeated. An answer that
      /// cannot be read is a yes: a panel with no cap has all the room it
      /// wants.
      const style = getComputedStyle(panel);
      const cap = Number.parseFloat(style.getPropertyValue('--menu-cap'));
      const room = Number.parseFloat(style.maxHeight);
      const edges = !(room < cap);
      /// Written straight to the element rather than through a class: the
      /// panel that owns this list scrolls to its entry in the same tick, and
      /// `scroll-padding` has to be in force by then whatever order the two
      /// effects' writes are flushed in.
      frame.style.setProperty('--menu-fade', edges ? `${FADE}px` : '0px');
      instant = now;
      more = edges && box.scrollHeight - box.scrollTop - box.clientHeight > EDGE;
      above = edges && box.scrollTop > EDGE;
      paintMask(box, above ? FADE : 0, more ? FADE : 0);
      /// Given back on the next frame, by which time the value is committed —
      /// restoring a transition never animates anything retroactively.
      if (now) {
        cancelAnimationFrame(clear);
        clear = requestAnimationFrame(() => (instant = false));
      }
    };
    const schedule = (animated: boolean) => {
      if (!animated) jump = true;
      if (!raf) raf = requestAnimationFrame(measure);
    };
    /// A scroll is the viewer's own only once the panel has been on screen.
    /// The chapter list and the queue scroll themselves to the entry being
    /// played as they open, and that arrives here as a scroll like any other.
    /// Two frames rather than one, because which side of the first frame's
    /// callbacks a scroll event lands on is the engine's business.
    let settled = false;
    let settle = requestAnimationFrame(() => {
      settle = requestAnimationFrame(() => (settled = true));
    });
    let watched = 0;
    let watch = requestAnimationFrame(function again() {
      if (box.offsetHeight !== paintedH) schedule(false);
      watch = ++watched < 30 ? requestAnimationFrame(again) : 0;
    });
    const onScroll = () => schedule(settled);

    measure();
    box.addEventListener('scroll', onScroll, { passive: true });
    // Not while the window is resized by hand: a measure lays the page out
    // again inside each of its steps. Once, at the release.
    const resized = () => {
      if (!deferWhileResizing(resized)) schedule(false);
    };
    const ro = new ResizeObserver(resized);
    ro.observe(box);
    /// (The window crossing the height the edges need is a resize of the box
    /// too — below it the box is as tall as the window lets it be.)
    /// The box resizing is not enough on its own: the queue's names arrive
    /// after the panel has opened and an entry can be removed from it, and
    /// under a `max-height` neither changes the size of the box. Attributes
    /// are not observed — the rows' own classes and styles change on every
    /// hover and every drag.
    const mo = new MutationObserver(() => schedule(false));
    mo.observe(box, { childList: true, subtree: true, characterData: true });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (clear) cancelAnimationFrame(clear);
      cancelAnimationFrame(settle);
      if (watch) cancelAnimationFrame(watch);
      box.removeEventListener('scroll', onScroll);
      ro.disconnect();
      mo.disconnect();
      forgetDeferred(resized);
    };
  });
</script>

<div class="menu-frame">
  <div class="menu-body scrollable" use:menuEnds class:above class:more class:instant bind:this={el} onfocusin={keepFocusInView}>
    {@render children()}
  </div>
  <!-- Outside the list, because everything inside it is under the mask — at
       the two edges most of all. A chevron that looks like a button gets
       clicked like one: it was a caption only, and a viewer reported the arrow
       "doing nothing". So a click turns the page. Still hidden from a screen
       reader and out of the tab order — the list scrolls by itself for both,
       and "there is more" is something the scroll container already says. -->
  <button
    class="menu-edge up"
    class:on={above}
    class:instant
    tabindex="-1"
    aria-hidden="true"
    onclick={() => page(-1)}
  >
    <svg viewBox="0 0 16 16">
      <path
        d="M3.5 10 8 5.5 12.5 10"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
  <button
    class="menu-edge down"
    class:on={more}
    class:instant
    tabindex="-1"
    aria-hidden="true"
    onclick={() => page(1)}
  >
    <svg viewBox="0 0 16 16">
      <path
        d="M3.5 6 8 10.5 12.5 6"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </button>
</div>

<style>
  /* The panel's one flex item: it takes what is left of the panel's
     `max-height`, and the list inside it scrolls. Positioned, so the chevrons
     have the list's own box to stand against. */
  .menu-frame {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .menu-body {
    /* Without this the list is as tall as its rows and the panel's cap is
       never passed down to it: a flex item does not shrink below its content
       unless told to. */
    min-height: 0;
    overflow-y: auto;
    /* Same reason as .ctxmenu: sideways is never a direction this scrolls, and
       leaving it `visible` next to a scrolling axis computes it to `auto`. */
    overflow-x: hidden;
    /* The panel's own inset, moved in here with the rows it is around. A scroll
       container's padding scrolls with its content, which is what it always
       did — the first row still starts 6px under the panel's edge and the last
       one still ends 6px over it. */
    padding: 6px;
    /* The list scrolls itself to the entry being played (`nearest`), and
       without this the entry lands on the very edge — under the fade, which is
       the one row that must not be. `--menu-fade` is 0 where there are no
       edges, and the entry goes back to the edge it always went to. */
    scroll-padding-block: var(--menu-fade, 0px);

    /* The ends' fade is the list's mask, written by `paintMask` in plain pixels. */
  }

  /* `ScrollFade`'s chevron: the same glyph, the same 8px from the edge it
     points past. Centered on the rows rather than on the panel, which differ by
     half a scrollbar. Opacity, because this one appears and disappears — the
     three-strength rule about small glyphs is for controls that stay.

     The button is the hit area and the glyph sits in it: 48×27, its glyph 15px
     and 6px from the button's own edge, so the button stands 2px in from the
     list's edge and the glyph lands on the 8px it always did. Wider than tall
     because the rows under it are wide and short — a target that is a square
     the width of a row's height covers the middle of the faded row and no
     more. */
  .menu-edge {
    position: absolute;
    left: calc((100% - var(--menu-bar, 0px)) / 2);
    display: grid;
    place-items: center;
    width: 48px;
    height: 27px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    transform: translateX(-50%);
    color: var(--fg2);
    cursor: pointer;
    /* A target only while it is shown: a faded-out chevron is a click on the
       row underneath, as it always was. */
    pointer-events: none;
    opacity: 0;
    transition: opacity 140ms ease;
  }

  .menu-edge svg {
    width: 15px;
    height: 15px;
  }

  .menu-edge.up {
    top: 2px;
    align-items: start;
    padding-top: 6px;
  }

  .menu-edge.down {
    bottom: 2px;
    align-items: end;
    padding-bottom: 6px;
  }

  .menu-edge.on {
    pointer-events: auto;
    opacity: 1;
  }

  /* Colour on hover, not a fill: a pill appearing over the faded rows would be
     paint over the see-through panel, the dark band this file exists to
     avoid. */
  .menu-edge.on:hover {
    color: #fff;
  }

  .menu-edge.instant {
    transition: none;
  }
</style>
