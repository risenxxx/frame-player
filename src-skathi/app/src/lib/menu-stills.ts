/**
 * Asks for the pictures of the rows a list is showing: as it opens, and as it is
 * scrolled. Only those rows: a chapter list can hold fifty.
 */

import { wantStills, type Wanted } from './stills.svelte';

/** An attachment for the panel a list of `MenuStill`s is in. */
export function stillsInView(panel: HTMLElement): () => void {
  const box = panel.querySelector<HTMLElement>('.menu-body') ?? panel;
  let raf = 0;
  const ask = () => {
    raf = 0;
    const view = box.getBoundingClientRect();
    const wanted: Wanted[] = [];
    for (const el of box.querySelectorAll<HTMLElement>('[data-still]')) {
      const r = el.getBoundingClientRect();
      // A row beyond either edge too, which is the one a scroll shows next.
      if (r.bottom < view.top - r.height || r.top > view.bottom + r.height) continue;
      wanted.push({ path: el.dataset.stillPath ?? '', pos: Number(el.dataset.still) });
    }
    wantStills(wanted);
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(ask);
  };
  // Two frames: the list scrolls itself to the entry being played as it opens.
  const first = requestAnimationFrame(schedule);
  box.addEventListener('scroll', schedule, { passive: true });
  return () => {
    cancelAnimationFrame(first);
    if (raf) cancelAnimationFrame(raf);
    box.removeEventListener('scroll', schedule);
    wantStills([]);
  };
}
