/**
 * Whether the picture on screen is HDR: the file is (PQ or HLG) and the viewer's HDR output choice lets
 * it be drawn as HDR (hdr-output.svelte.ts; with SDR chosen the host tone-maps it to SDR on any
 * display). On a display showing it as HDR its highlights are several times the interface's white (2.6
 * times on a MacBook's own display, 4.3 on the Windows test monitor, measured), so what stands over the
 * picture on a translucent shade needs a denser one. The rules that use it sit under
 * `@media (dynamic-range: high)`, which says the display is in HDR and the window can draw it; this says
 * the picture is.
 */
import { hdrOutput } from './hdr-output.svelte';
import { player } from './player.svelte';
import { upscale } from './upscale.svelte';

export const hdrPicture = {
  get on(): boolean {
    if ((player.sourceTransfer === 'pq' || player.sourceTransfer === 'hlg') && hdrOutput.allowsHdr) return true;
    // An SDR file the NVIDIA driver is converting is an HDR picture too: its
    // whites reached 650 nits under text left at SDR white (measured, a 4K
    // film; the conversion's own switch and the driver's are both on).
    return upscale.hdrActive && upscale.applied.rtxHdr !== false;
  },
};
