// Feature `updater`: the host's Velopack update (`src-skathi/src/update.rs`). An installed copy reads
// its platform's signed feed, and the page drives it in three steps: a check, a download whose
// progress it polls, and the restart that applies it. A development build, a host without the calls,
// and a feed that fails its signature all answer "nothing newer".
import { call } from './calls';
import { optional } from './native';

export type UpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'preparing' | 'ready' | 'failed';

/** Where the host's update stands. */
export interface UpdateState {
  phase: UpdatePhase;
  /** The release found, from `available` on. */
  version: string | null;
  /** Its notes, Markdown, when the package carries them. */
  notes: string | null;
  /** Whole percent while downloading; 100 when ready. */
  percent: number | null;
  /** Why the last step failed, for the console. */
  error: string | null;
  /** macOS: why this copy cannot replace itself (run from the disk image), else null. */
  blocked: string | null;
  /** Windows: a portable copy, which is not updated in the background. */
  portable: boolean;
}

export const IDLE: UpdateState = { phase: 'idle', version: null, notes: null, percent: null, error: null, blocked: null, portable: false };

/** The host's answer, held to the shape above whatever an older or newer host sends. */
export function readState(v: unknown): UpdateState {
  if (!v || typeof v !== 'object') return IDLE;
  const o = v as Record<string, unknown>;
  const phases: UpdatePhase[] = ['idle', 'checking', 'available', 'downloading', 'preparing', 'ready', 'failed'];
  const phase = phases.includes(o.phase as UpdatePhase) ? (o.phase as UpdatePhase) : 'idle';
  const str = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);
  const pct = typeof o.percent === 'number' && Number.isFinite(o.percent) ? Math.max(0, Math.min(100, Math.round(o.percent))) : null;
  return { phase, version: str(o.version), notes: str(o.notes), percent: pct, error: str(o.error), blocked: str(o.blocked), portable: o.portable === true };
}

/** What this copy is, and what its own package says changed. */
export interface InstalledNotes {
  /** Null for a development build, which has no package. */
  version: string | null;
  /** The package's release notes, Markdown; null when it was packed without them. */
  notes: string | null;
  /** Velopack restarted the player into this version (the restart of an update). */
  restarted: boolean;
}

/** This copy's own release notes, read from its package (no network). */
export function installedNotes(): Promise<InstalledNotes> {
  return call('updater.installedNotes', async () => {
    const v = (await optional.updateInstalledNotes?.()) as Record<string, unknown> | null | undefined;
    const str = (x: unknown) => (typeof x === 'string' && x.trim() !== '' ? x : null);
    return { version: str(v?.version), notes: str(v?.notes), restarted: v?.restarted === true };
  });
}

/** One check of the feed. */
export function updateCheck(): Promise<UpdateState> {
  return call('updater.check', async () => readState(await optional.updateCheck?.()));
}

/**
 * Starts downloading what the check found, on a thread of the host's; resolves at once with the state
 * (`downloading`). The download goes on to `preparing` (the patch and the checks, no percent) and
 * ends `ready` or `failed`: {@link updateState} says which.
 */
export function updateDownload(): Promise<UpdateState> {
  // An older host answered with a promise of the state; this one answers with the state itself.
  return call('updater.download', async () => readState(await optional.updateDownload?.()));
}

/** The download is still going: the host is fetching or preparing it. */
export const downloading = (s: UpdateState) => s.phase === 'downloading' || s.phase === 'preparing';

/** The state now, without asking the feed: what the page polls during a download. */
export function updateState(): Promise<UpdateState> {
  return call('updater.state', () => readState(optional.updateState?.()));
}

/** Applies the downloaded release: the host closes the window and the new version starts. */
export function updateApply(): Promise<void> {
  return call('updater.apply', () => {
    if (!optional.updateApply) throw 'this host has no update';
    optional.updateApply();
  });
}
