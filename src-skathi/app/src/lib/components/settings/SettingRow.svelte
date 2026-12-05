<script lang="ts">
  /// One row of a settings page: what it is on the left, its control on the
  /// right, and under both whatever needs the card's whole width.
  ///
  /// The row is named by its label's dictionary key, which is what the search
  /// finds it by (`sections.ts`) and scrolls to (`data-set`). A control that
  /// does not fit beside the text goes under it by itself: the row wraps.
  import type { Snippet } from 'svelte';
  import { t, type MessageKey } from '$lib/i18n.svelte';
  import { mark } from '$lib/settings/mark.svelte';

  interface Props {
    id: MessageKey;
    /// What the label says when it is not the key's own text.
    label?: string;
    hint?: string;
    /// A tooltip on the label (`data-tip`): what the control does that its
    /// text does not say, such as a slider's double-click.
    tip?: string;
    /// Has lost its meaning under the current settings: there, but dimmed.
    muted?: boolean;
    /// Its slider is being dragged and the sheet is see-through (`peek`).
    live?: boolean;
    /// The control is taller than a line (a list of choices): the label stands at its top, on the
    /// middle of its first choice, rather than at the middle of the whole list.
    top?: boolean;
    /// More lines under the hint: a readout, a warning.
    more?: Snippet;
    /// Across the card, under the label and the control.
    below?: Snippet;
    children?: Snippet;
  }

  /// A hint of this many characters would stand beside a wide control as a
  /// narrow column, so its text asks for more of the row and the control goes
  /// under it.
  const LONG = 170;

  let { id, label, hint, tip, muted = false, live = false, top = false, more, below, children }: Props = $props();
</script>

<div class="srow" class:muted class:live class:top class:set-marked={mark.id === id} data-set={id}>
  <div class="srow-text" class:long={(hint?.length ?? 0) > LONG}>
    <div class="srow-label" data-tip={tip}>{label ?? t(id)}</div>
    {#if hint}<div class="srow-hint">{hint}</div>{/if}
    {@render more?.()}
  </div>
  {#if children}<div class="srow-ctl">{@render children()}</div>{/if}
  {#if below}<div class="srow-below">{@render below()}</div>{/if}
</div>

<style>
  .srow {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    column-gap: 24px;
    row-gap: 8px;
    padding: 10px;
    border-radius: var(--r1);
  }

  /* The line between two rows of a card. */
  .srow::before {
    content: '';
    position: absolute;
    left: 10px;
    right: 10px;
    top: 0;
    height: 1px;
    background: var(--line);
  }

  .srow:first-child::before {
    display: none;
  }

  .srow-text {
    flex: 1 1 210px;
    min-width: 0;
  }

  /* A list's first choice is 30px under its 3px of padding: its middle 18px down, the label's line
     (19px) centred on it. */
  .srow.top {
    align-items: flex-start;
  }

  .srow.top .srow-text {
    padding-top: 8px;
  }

  .srow-text.long {
    flex-basis: 330px;
  }

  .srow-label {
    color: var(--fg);
    font-size: 14px;
    line-height: 19px;
  }

  .srow-hint {
    margin-top: 1px;
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
  }

  .srow-ctl {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .srow-below {
    flex: 1 0 100%;
    min-width: 0;
  }

  .srow.muted .srow-text,
  .srow.muted .srow-ctl,
  .srow.muted .srow-below {
    opacity: 0.45;
  }

  /* Alone over the picture, on a ground of its own. */
  .srow.live {
    background: rgba(var(--sheet-rgb), 0.9);
  }

  .srow.live::before {
    display: none;
  }
</style>
