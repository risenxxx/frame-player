/**
 * The viewer's "HDR output" choice (Settings, Video), as the page knows it.
 *
 * The choice is mpv's `target-colorspace-hint`: `no` is SDR, anything else is Auto (the default, which
 * the player starts mpv with). Version 2's host reads the option and draws by it (src/hdr_choice.rs): with
 * SDR an HDR file is tone-mapped to SDR and drawn into an 8-bit target, on an HDR display too; with Auto
 * it is drawn as HDR wherever the display is in HDR. Mirrored here for what stands over the picture: an
 * HDR file is an HDR picture on screen only while `allowsHdr` (and the display is in HDR, which
 * `@media (dynamic-range: high)` says), so a rule for an HDR picture reads both.
 *
 * Written from the value mpv was started with (session.ts) and by the settings row (mpv-settings).
 */

let hint = $state('auto');

/** mpv's `target-colorspace-hint` now. A value that is not one (an empty read) changes nothing. */
export function setHdrHint(value: string | null | undefined): void {
  if (value) hint = value;
}

export const hdrOutput = {
  /** Whether HDR output is allowed: Auto. False when the viewer chose SDR. */
  get allowsHdr(): boolean {
    return hint !== 'no';
  },
};
