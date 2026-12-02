// The system's file panels.
import { call } from './calls';
import { mpv } from './native';
import { notYet } from './unavailable';

export interface DialogFilter {
  name: string;
  extensions: string[];
}

export interface OpenDialogOptions {
  multiple?: boolean;
  directory?: boolean;
  /**
   * Not carried to the panel: the host's takes only `multiple` and `directory`.
   * TODO(skathi-api): Skathi's `showOpenFilePicker` has the filters (`types`), and not the rest: it
   * opens only inside a user's gesture (ours opens from a key's action after an `await` too), its
   * `startIn` is a handle or a well-known folder and never a path, and it has no title.
   */
  title?: string;
  filters?: DialogFilter[];
  defaultPath?: string;
}

/** The open panel: one path, a list with `multiple`, `null` when cancelled. */
export function open(options: OpenDialogOptions & { multiple: true }): Promise<string[] | null>;
export function open(options?: OpenDialogOptions & { multiple?: false }): Promise<string | null>;
export function open(options?: OpenDialogOptions): Promise<string | string[] | null>;
export function open(options: OpenDialogOptions = {}): Promise<string | string[] | null> {
  return call('dialogs.open', async () => {
    const paths = await mpv.openDialog(!!options.multiple, !!options.directory);
    if (options.multiple) return paths.length ? paths : null;
    return paths[0] ?? null;
  });
}

/** Feature `saveDialog`: answers as a cancelled panel. */
export function save(_options?: { title?: string; defaultPath?: string; filters?: DialogFilter[] }): Promise<string | null> {
  return notYet('saveDialog', 'dialogs.save');
}
