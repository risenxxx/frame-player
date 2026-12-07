/** The device check: everything the player can learn about a television without playing anything. */

import { castDiagnose } from '$host/cast';

import { t } from '../i18n.svelte';
import { plainLine } from '../parts';
import type { TvDevice } from './state.svelte';

export interface CheckLine {
  /// A stable name for the check; the label and the explanation are this
  /// side's, because Rust cannot reach the dictionary.
  id: string;
  state: 'ok' | 'warn' | 'fail' | 'info' | 'timeout';
  /// What only Rust knows: addresses, lists, the device's own error text.
  detail: string;
}

/// The label and, when there is one to give, the sentence that says what the
/// answer means. A check with nothing to explain shows only its data.
export function checkLabel(line: CheckLine): string {
  return t(`diag.${line.id}` as Parameters<typeof t>[0]);
}

export function checkNote(line: CheckLine): string {
  const key = `diag.${line.id}_${line.state}`;
  const note = t(key as Parameters<typeof t>[0]);
  // `t` echoes an unknown key, which is the signal that this state needs no
  // sentence — the data speaks for itself.
  return note === key ? '' : note;
}

/**
 * Everything the player can learn about a device without playing anything.
 *
 * The case it exists for is somebody else's television, where a cast fails and
 * the difference between "the network cannot reach it", "the receiver refused
 * the file" and "this device does not do that at all" is invisible from the
 * outside and decides everything. Each check is one the normal flow already
 * makes; here their answers are written down instead of consumed.
 */
export async function diagnoseDevice(device: TvDevice): Promise<CheckLine[]> {
  // The description URL as discovery found it (SSDP `LOCATION`), never one
  // worked out from the control URL: the command re-reads the whole
  // description, which is where the model, the services and their own
  // descriptions come from.
  const location = device.dlna?.location || null;
  const lines = await castDiagnose({
    ip: device.ip,
    castPort: device.cast?.port ?? null,
    dlnaLocation: location,
  }).catch((e) => [{ id: 'diagnosis', state: 'fail' as const, detail: String(e) }]);
  // A DLNA row with no LOCATION has a renderer the check cannot read; the host,
  // given none, would say there is no DLNA at all.
  if (device.dlna && !location) {
    return lines.map((l) => (l.id === 'dlna_absent' ? { id: 'dlna_description', state: 'fail', detail: 'no SSDP LOCATION' } : l));
  }
  return lines;
}

/// The report as one block of text — what actually reaches a bug report.
export function diagnosisText(device: TvDevice, lines: CheckLine[]): string {
  const head = [
    `Frame Player — device check`,
    `${device.name}${device.model && device.model !== device.name ? ` (${device.model})` : ''}`,
    plainLine([device.ip, `transports: ${[device.cast && 'Chromecast', device.dlna && 'DLNA'].filter(Boolean).join(', ')}`]),
    '',
  ];
  return [
    ...head,
    ...lines.map((l) => `[${l.state}] ${l.id}${l.detail ? `: ${l.detail}` : ''}`),
  ].join('\n');
}
