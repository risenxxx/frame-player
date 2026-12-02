// The host's folders, and joining paths the way the platform writes them.
//
// TODO(skathi-api): `Path` of `skathi:fs` (`join`, `sep`) in place of the joining below. The pin has it
// since Skathi 0.10, and it needs no Cargo feature: it is string work in the runtime (README, "Skathi's
// own APIs"). Not taken yet: replacing the joining is a change of its own.
import { call } from './calls';
import { mpv } from './native';
import { IS_WINDOWS } from './platform';

const SEP = IS_WINDOWS ? '\\' : '/';

/** Either separator splits, the platform's own joins (mpv and the Rust side take both). */
function joined(parts: string[]): string {
  const s = parts.filter((p) => p !== '').join(SEP);
  // A doubled separator collapses, except the two that begin a UNC path.
  return s.slice(0, 2) + s.slice(2).replace(/[\\/]{2,}/g, SEP);
}

export function join(...paths: string[]): Promise<string> {
  return call('paths.join', () => joined(paths));
}

/** Where `lua/`, `shaders/` and the notices are. */
export function resourceDir(): Promise<string> {
  return call('paths.resourceDir', () => mpv.resourceDir());
}

/** A file of the resources by its path inside them. */
export function resolveResource(path: string): Promise<string> {
  return call('paths.resourceDir', () => (path ? joined([mpv.resourceDir(), path]) : mpv.resourceDir()));
}

/** The host's data directory (settings files, caches, screenshots). */
export const dataDir = (): string => mpv.dataDir();

/** The platform's separator, for a path built from the data directory. */
export const PATH_SEP = SEP;
