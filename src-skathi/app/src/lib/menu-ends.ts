/**
 * A menu's two end rows and its corner (the owner, task 13, revising task 12's note 30): every row
 * keeps the menu rows' own radius, and only the row that stands against the menu's top gets the
 * menu's corner less the inset on its top corners, the one against the bottom on its bottom ones
 * (`--row-r`, app.css, per kind of menu). Which rows those are is a matter of where they stand, not
 * of their place among their siblings: a title, a separator, a stepper or the scroll fade's element
 * can come first or last, and the context menu's heads are each in a wrapper of their own.
 *
 * `menuEnds` (a Svelte action on the box that holds the rows and scrolls) writes `data-end` = `top`,
 * `bottom` or `both` on them, again whenever the rows change.
 */

/** What counts as a row of a menu. */
export const MENU_ROWS = '.menu-item, .adj-row, .speedrow';

export interface RowBox {
  top: number;
  bottom: number;
}

/**
 * Which rows are the ends: the first row if nothing but the inset is above it, the last if nothing
 * but the inset is below it. Positions are in the list's content, `start` and `end` the content's
 * edges inside the padding; `slack` is a fraction of a pixel that layout may round away.
 */
export function endRows(rows: RowBox[], start: number, end: number, slack = 1): { top: number; bottom: number } {
  const n = rows.length;
  const top = n && rows[0].top - start <= slack ? 0 : -1;
  const bottom = n && end - rows[n - 1].bottom <= slack ? n - 1 : -1;
  return { top, bottom };
}

function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.height > 0 && r.width > 0;
}

export function menuEnds(box: HTMLElement) {
  let raf = 0;
  const mark = () => {
    raf = 0;
    const cs = getComputedStyle(box);
    const outer = box.getBoundingClientRect();
    // A panel that opens with a scale (the speed's) is measured in its own pixels, not the screen's.
    const k = box.offsetHeight > 0 && outer.height > 0 ? outer.height / box.offsetHeight : 1;
    const border = parseFloat(cs.borderTopWidth) || 0;
    const start = parseFloat(cs.paddingTop) || 0;
    // A list that does not scroll ends at its own height: Skathi's `scrollHeight` of a flex column that
    // fits was a few px more than its `clientHeight` (the speed's menu, measured: no bottom end found).
    const scrolls = box.scrollHeight > box.clientHeight + 2;
    const end = (scrolls ? box.scrollHeight : box.clientHeight) - (parseFloat(cs.paddingBottom) || 0);
    const rows = [...box.querySelectorAll<HTMLElement>(MENU_ROWS)].filter(visible);
    const boxes = rows.map((r) => {
      const b = r.getBoundingClientRect();
      // In the content, wherever the list is scrolled to.
      const at = (y: number) => (y - outer.top) / k - border + box.scrollTop;
      return { top: at(b.top), bottom: at(b.bottom) };
    });
    const ends = endRows(boxes, start, end);
    rows.forEach((r, i) => {
      const at = i === ends.top && i === ends.bottom ? 'both' : i === ends.top ? 'top' : i === ends.bottom ? 'bottom' : null;
      if (at) {
        if (r.getAttribute('data-end') !== at) r.setAttribute('data-end', at);
      } else if (r.hasAttribute('data-end')) r.removeAttribute('data-end');
    });
  };
  const later = () => {
    if (!raf) raf = requestAnimationFrame(mark);
  };
  mark();
  // Rows arrive after the panel (a track list, a chapter's picture) and the panel grows as it opens.
  const mo = new MutationObserver(later);
  mo.observe(box, { childList: true, subtree: true });
  const ro = new ResizeObserver(later);
  ro.observe(box);
  let frames = 0;
  const settle = () => {
    mark();
    if (++frames < 30) raf = requestAnimationFrame(settle);
    else raf = 0;
  };
  raf = requestAnimationFrame(settle);
  return {
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
      ro.disconnect();
    },
  };
}
