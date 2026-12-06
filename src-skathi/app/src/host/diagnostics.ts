// The verbose log and the issue report.
import { os } from 'skathi:os';

import { call } from './calls';
import { cast, mpv } from './native';
import { FEATURES, notYet } from './unavailable';

export interface LogState {
  verbose: boolean;
  since: number | null;
  from_env: boolean;
}

export function debugLogState(): Promise<LogState> {
  return call('diagnostics.logState', () => mpv.debugLogState());
}

export function debugLogSet(arg: { on: boolean }): Promise<LogState> {
  return call('diagnostics.logSet', () => mpv.debugLogSet(!!arg.on));
}

/**
 * A name a report must not carry, which `redact.ts` takes out of the text: this machine's, and the
 * televisions' own names the host read while it searched for them (`native:cast`'s `castSecrets`).
 */
export interface Secret {
  kind: 'home' | 'user' | 'host' | 'device';
  value: string;
}

/** The host's part of an issue report. */
export interface HostReport {
  os: string;
  arch: string;
  /** The process runs translated (Rosetta, Prism). */
  translated: boolean;
  secrets: Secret[];
  state: LogState;
  /**
   * The tail of the host's own log (`frameplayer.log`, where an installed copy sends stderr):
   * 256 KiB, 1 MiB while the verbose log is on. A run whose stderr is a terminal has no lines, and
   * `capture` says why.
   */
  native: { lines: string[]; dropped: number; capture: string } | null;
  /** The tail of mpv's log (the player's file, or the one the viewer's mpv.conf names); null without one. */
  mpvLog: { source: 'player' | 'mpv.conf'; tail: string; total: number; shown: number } | null;
  /** The FFmpeg the previews decode with, which is not mpv's. */
  ffmpeg: string | null;
  copy: { installed: boolean; portable: boolean } | null;
  /** The file "Open log folder" shows selected in its folder; null when there is none yet. */
  logFile: string | null;
}

export function diagCollect(arg: { confRefused: boolean }): Promise<HostReport> {
  return call('diagnostics.collect', async () => {
    const user = os.homedir.split(/[\\/]/).filter(Boolean).pop() ?? '';
    const secrets: Secret[] = [
      { kind: 'home', value: os.homedir },
      { kind: 'user', value: user },
      { kind: 'host', value: os.hostname },
      // `name.local`, as the network has it, beside the bare name.
      { kind: 'host', value: os.hostname.split('.')[0] },
      ...(cast?.castSecrets() ?? []),
    ];
    const system = os.platform === 'darwin' ? 'macOS' : os.platform === 'win32' ? 'Windows' : 'Linux';
    const [native, mpvLog] = await Promise.all([mpv.diagNativeTail(), mpv.diagMpvTail(!!arg.confRefused)]);
    const build = mpv.diagBuild();
    return {
      os: `${system} ${os.release}`,
      arch: os.arch,
      translated: os.arch !== os.machineArch,
      secrets: secrets.filter((s) => s.value.length > 1),
      state: mpv.debugLogState(),
      native,
      mpvLog,
      ffmpeg: build.ffmpeg || null,
      // Version 2 has no portable copy.
      copy: { installed: build.installed, portable: false },
      logFile: mpv.diagLogFile(),
    };
  });
}

/** Whether a report can be written to a file: it needs the save panel and the host's writing. */
export const canSaveReport = !('report' in FEATURES) && !('saveDialog' in FEATURES);

/** Feature `report`: the report written to a file. */
export function diagSave<R = void>(_arg: { path: string; text: string }): Promise<R> {
  return notYet('report', 'diagnostics.save');
}
