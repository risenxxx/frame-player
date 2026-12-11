// The system's file panels.
import { call } from './calls';
import { mpv } from './native';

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

/** Skathi's `showSaveFilePicker` (the `dialogs` feature), as much of it as is used here. */
type SaveFilePicker = (options: {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}) => Promise<{
  name: string;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}>;

/**
 * The save panel and the writing, in one call: a text file where the viewer says. Answers the name
 * the file was given, `null` when the panel was cancelled. Skathi's `showSaveFilePicker`, which
 * opens only inside a user's gesture, so this is called from the click itself, before any `await`.
 * The handle carries a name and no path, which is why the writing is here and not a call of its own.
 */
export function saveText(arg: { suggestedName: string; kind: string; extension: string; text: string }): Promise<string | null> {
  return call('dialogs.saveText', async () => {
    const pick = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
    if (!pick) throw new Error('no save panel in this build');
    let file: Awaited<ReturnType<SaveFilePicker>>;
    try {
      file = await pick({
        suggestedName: arg.suggestedName,
        types: [{ description: arg.kind, accept: { 'text/plain': [`.${arg.extension}`] } }],
      });
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return null;
      throw e;
    }
    const out = await file.createWritable();
    await out.write(arg.text);
    await out.close();
    return file.name;
  });
}
