/**
 * Whether the picture is HDR (PQ or HLG). On a display showing it as HDR its highlights are several
 * times the interface's white (2.6 times on a MacBook's own display, 4.3 on the Windows test monitor,
 * measured), so what stands over the picture on a translucent shade needs a denser one. The rules that
 * use it sit under `@media (dynamic-range: high)`, which says the display is in HDR and the window can
 * draw it; this says the file is.
 */
import { player } from './player.svelte';

export const hdrPicture = {
  get on(): boolean {
    return player.sourceTransfer === 'pq' || player.sourceTransfer === 'hlg';
  },
};
