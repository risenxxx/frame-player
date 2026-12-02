// Which system the player runs on, from Skathi's `skathi:os`, and the one place that says so. The
// page reads it through `$lib/platform`, the host layer and the shell from here; nobody reads the
// user agent, which is a browser's guess at the same answer (Skathi's names a "Macintosh; Intel"
// on an arm64 Mac) and is not there at all in a unit test.
//
// A leaf: `skathi:os` is installed by the host before any script of the page runs, on every
// workload (an embedder's and a stock one alike), so these are constants by the time the first
// module that imports them is evaluated.
import { os } from 'skathi:os';

/** Node's names: `darwin`, `win32`, `linux`. */
export const platform = os.platform;
export const IS_MAC = platform === 'darwin';
export const IS_WINDOWS = platform === 'win32';
