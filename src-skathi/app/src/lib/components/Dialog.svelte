<script lang="ts">
  /// The shell every dialog in the player shares: backdrop, sheet, head, close.
  ///
  /// Seven dialogs (settings, link, yt-dlp update, torrent file picker,
  /// subtitles, media info, cast diagnosis) were each carrying their own copy
  /// of this markup, which is how they drifted — one guarded its backdrop click
  /// against a busy state and the rest did not, one wrote the head inline and
  /// the rest across five lines. The shell is the same in all of them, so it is
  /// written once.
  ///
  /// **The body stays with its caller.** `children` is a snippet rendered by
  /// whoever passes it, so its content keeps *that* component's style scope —
  /// which is why moving this shell out needed no change to a single rule
  /// belonging to a dialog's contents. Only the shell's own CSS moved here.
  ///
  /// The variant is a named prop rather than a class string because Svelte
  /// prunes CSS selectors it cannot statically see used in the template: a
  /// `class={sheetClass}` passed in from outside would leave `.link-dialog`
  /// looking unused and it would be dropped from the bundle.
  import { onMount, type Snippet } from 'svelte';
  import Parts from '$lib/components/Parts.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import { blockContextMenu, keepFocusInView } from '$lib/dom';
  import { dragFromTitleStrip } from '$lib/chrome.svelte';
  import { t } from '$lib/i18n.svelte';
  import { parts, type Part } from '$lib/parts';

  interface Props {
    /// Shown in the head. Also the accessible name unless `label` overrides it —
    /// the torrent picker displays the torrent's name but announces itself as
    /// the picker.
    title: string;
    /// A second line of the head: what the list in the body is, or where it is
    /// from. A list is the parts of a line, drawn with `Parts`.
    sub?: string | readonly Part[];
    label?: string;
    /// Sheet geometry. `settings` is the default width. `split` is a frame
    /// alone: no head and nothing that scrolls, two columns the caller fills
    /// (the settings).
    variant?: 'settings' | 'link' | 'subs' | 'diag' | 'catalog' | 'split';
    /// Marks a sheet whose content scrolls. Purely documentation — the
    /// scrollbar skin in app.css is universal (see the note there).
    scrollable?: boolean;
    /// A picture slider inside is being dragged: the backdrop and the sheet go
    /// transparent, and so does every child of a `split` sheet but the one
    /// marked `peek-keep`, so the frame is judged whole and undimmed. What is
    /// shown *inside* that child is the caller's business.
    peek?: boolean;
    /// While set, neither the backdrop nor the × closes the dialog. The yt-dlp
    /// update dialog uses it to hold itself open across a download.
    closeDisabled?: boolean;
    onclose: () => void;
    children: Snippet;
    /// The dialog's actions, under the part that scrolls: secondary ones left,
    /// `.dlg-space`, then the primary one.
    footer?: Snippet;
  }

  let {
    title,
    sub,
    label,
    variant = 'settings',
    scrollable = false,
    closeDisabled = false,
    peek = false,
    onclose,
    children,
    footer,
  }: Props = $props();

  let sheetEl = $state<HTMLElement | undefined>();
  /// The body has more under the footer: then, and only then, a line stands over the footer, as a
  /// shade does under a head (the owner's choice of «Детали 2», 14: 20px round, no line at rest).
  let more = $state(false);

  /// The keyboard goes into the dialog with the eye and back to where it was
  /// when the dialog leaves. The sheet itself takes it, not a control: nothing
  /// is pressed by the key that led here, and no ring is drawn for the mouse.
  /// A dialog that puts it into a field of its own does so after this.
  onMount(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!sheetEl?.contains(before)) sheetEl?.focus({ preventScroll: true });
    return () => {
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    };
  });

  const STOPS = 'button, input, select, textarea, a[href], summary, [tabindex="0"]';

  /// Tab goes round inside the sheet: what lies behind it is dimmed and out of
  /// reach of the pointer too.
  function onSheetKey(e: KeyboardEvent) {
    if (e.code !== 'Tab' || !sheetEl) return;
    const stops = [...sheetEl.querySelectorAll<HTMLElement>(STOPS)].filter(
      (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && el.getClientRects().length > 0,
    );
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const end = e.shiftKey ? at <= 0 : at === stops.length - 1;
    if (!end) return;
    e.preventDefault();
    stops[e.shiftKey ? stops.length - 1 : 0].focus();
  }

  function requestClose() {
    if (closeDisabled) return;
    onclose();
  }

  /// The press went to moving the window (see `dragFromTitleStrip`); the click
  /// it may still produce is not a request to close.
  let pressMovedWindow = false;
  /// Where the press began. A click whose press or release was on the sheet is
  /// not a click on the backdrop, though the browser says it is: it sends the
  /// `click` to the nearest element the two have in common, which is the
  /// backdrop. A drag out of a slider, or into the sheet from outside, closed
  /// the dialog that way.
  let pressedOnBackdrop = false;
</script>

<!-- Clicking the backdrop closes the dialog, and its keyboard equivalent is
     Escape, which `closeTopmost` has handled all along — not a keydown on a
     `role="presentation"` scrim, which would put a tab stop on the dimming. -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="settings-backdrop"
  class:plain={variant !== 'split'}
  class:top={variant === 'catalog'}
  class:peeking={peek}
  role="presentation"
  onmousedown={(e) => {
    pressedOnBackdrop = e.target === e.currentTarget;
    pressMovedWindow = dragFromTitleStrip(e);
  }}
  onclick={(e) => {
    const close = pressedOnBackdrop && !pressMovedWindow && e.target === e.currentTarget;
    pressedOnBackdrop = false;
    pressMovedWindow = false;
    if (close) requestClose();
  }}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
>
  <div
    class="settings"
    class:link-dialog={variant === 'link'}
    class:subs-dialog={variant === 'subs'}
    class:diag-dialog={variant === 'diag'}
    class:catalog-dialog={variant === 'catalog'}
    class:split={variant === 'split'}
    role="dialog"
    aria-label={label ?? title}
    aria-modal="true"
    tabindex="-1"
    bind:this={sheetEl}
    onkeydown={onSheetKey}
    onclick={(e) => e.stopPropagation()}
  >
    {#if variant === 'split'}
      {@render children()}
    {:else}
      <!-- The head stands outside what scrolls, so the × is always in reach
           and nothing slides behind the title. -->
      <div class="settings-head">
        <div class="settings-heads">
          <div class="settings-title">{title}</div>
          {#if typeof sub === 'string'}
            {#if sub}<div class="settings-sub">{sub}</div>{/if}
          {:else if sub && parts(...sub).length}
            <div class="settings-sub"><Parts line={sub} wrap /></div>
          {/if}
        </div>
        <button
          class="settings-close"
          data-tip={t('set.close')}
          aria-label={t('bar.close')}
          disabled={closeDisabled}
          onclick={requestClose}
        >
          <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10"/></svg>
        </button>
      </div>
      <div class="settings-body" class:scrollable class:footed={!!footer} onfocusin={keepFocusInView}>
        {@render children()}
        <!-- The body is the scroll container, so this belongs here rather than
             in each of the bodies, and it stays off entirely for the ones that
             fit. It is last on purpose: the contract is "final child of the box
             that scrolls". -->
        <ScrollFade bind:more={more} />
      </div>
      {#if footer}
        <div class="settings-footer" class:lined={more}>{@render footer()}</div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .settings-backdrop {
    transition: background-color 0.15s ease;
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: grid;
    place-items: center;
    /* The dialog's inset from the window; the top clears the title bar (48px
       of content). The sizes of the sheet below are counted from the window
       with these numbers rather than in per cent of the grid's area: there a
       per cent inside `min()` is of the whole backdrop, padding and all, and
       a sheet of `min(940px, 100%)` ran past the window's right edge. */
    padding: 52px 24px 24px;
    z-index: 70;
  }

  /* Hung from the top, as a search palette is: the sheet grows downward as results arrive and its top
     (the field) never moves while the viewer types (the owner, beta.67). */
  .settings-backdrop.top {
    place-items: start center;
  }

  /* A column: the head, and the body that scrolls under it. An outer width,
     as every size here is. */
  .settings {
    width: min(598px, calc(var(--win-w) - 48px));
    max-height: calc(var(--win-h) - 52px - 24px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--sheet);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    box-shadow: var(--shade);
    color: var(--fg);
  }

  /* Narrower than the default: it holds one field. */
  .link-dialog {
    width: min(558px, calc(var(--win-w) - 48px));
  }

  /* Wider than the link dialog: a row here carries a release name, which is
     the one field that must not be truncated to uselessness — it is how you
     tell one rip from another. */
  .subs-dialog {
    width: min(680px, calc(var(--win-w) - 48px));
  }

  /* The widest sheet with a head, and the width is arithmetic rather than
     taste: the poster grid is five columns of 150px with a 16px gap, i.e. 814px
     of content, plus the body's own 40px of padding and the border. Five
     because a poster is 2:3 and four of them leave the row looking like a
     shelf with a gap in it, while six needs a window wider than the 1280 this
     player is routinely used at. `100%` still wins in a narrow window, where
     the grid drops to four, three, two columns (CatalogDialog, `.cat-grid`). */
  .catalog-dialog {
    width: min(856px, calc(var(--win-w) - 48px));
  }

  .diag-dialog {
    width: min(500px, calc(var(--win-w) - 48px));
  }

  /* Two columns and no head: the settings. One height whatever the page in it,
     so the sheet does not jump as the viewer goes through them. */
  .split {
    flex-direction: row;
    width: min(940px, calc(var(--win-w) - 48px));
    height: min(690px, calc(var(--win-h) - 52px - 24px));
  }

  /* 20px from the sheet's edge everywhere (the owner's choice, «Детали 2» 14): the head's text, the
     body, the footer's buttons at the sides and at the bottom; the × in the corner is 16px in, the
     corner's own inset, so its glyph stands on the text's edge. */
  .settings-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 16px 16px 8px 20px;
  }

  .settings-heads {
    flex: 1;
    min-width: 0;
  }

  .settings-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 17px;
    font-weight: 600;
  }

  .settings-sub {
    margin-top: 2px;
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
  }

  /* Stands under what scrolls, so the actions are in reach of a list of any
     length. Wraps rather than squeezes a button in a narrow window. */
  .settings-footer {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    padding: 16px 20px 20px;
    border-top: 1px solid transparent;
  }

  /* Only while there is more of the body under it. */
  .settings-footer.lined {
    border-top-color: var(--line);
  }

  .settings-footer > :global(.dlg-space) {
    flex: 1;
    min-width: 0;
  }

  .settings-footer > :global(.dlg-note) {
    flex: 1;
    min-width: 120px;
    color: var(--fg3);
    font-size: 13px;
    line-height: 18px;
  }

  /* A low window: the head, the actions and the margins give their height to
     the body. Not the settings', which lay themselves out. */
  @media (max-height: 420px) {
    .settings-backdrop.plain {
      padding-top: 48px;
      padding-bottom: 8px;
    }

    .plain .settings {
      max-height: calc(var(--win-h) - 56px);
    }

    .plain .settings-head {
      padding: 6px 8px 4px 16px;
    }

    .plain .settings-body {
      padding: 2px 16px 10px;
    }

    .plain .settings-body.footed {
      padding-bottom: 2px;
    }

    .plain .settings-footer {
      padding: 8px 16px;
    }
  }

  /* The scrollbar is drawn over the padding and takes no width of its own. */
  .settings-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 20px 20px;
  }

  /* With a footer the 16px over its buttons is the space under the body. */
  .settings-body.footed {
    padding-bottom: 4px;
  }

  .settings-close {
    flex: none;
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    background: transparent;
    border: none;
    border-radius: var(--r1);
    color: var(--fg2);
    cursor: pointer;
  }

  .settings-close svg {
    width: 10px;
    height: 10px;
  }

  .settings-close:hover {
    background: var(--hover);
    color: var(--fg);
  }

  /* See-through while a picture slider is dragged (`peek`). */
  .settings-backdrop.peeking {
    background: transparent;
  }

  .settings-backdrop.peeking .settings {
    background: transparent;
    backdrop-filter: none;
    border-color: transparent;
    box-shadow: none;
  }

  .split > :global(*) {
    transition: opacity 0.15s ease;
  }

  .settings-backdrop.peeking .split > :global(:not(.peek-keep)) {
    opacity: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .settings-backdrop,
    .split > :global(*) {
      transition: none;
    }
  }
</style>
