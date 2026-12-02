// Frame export: where screenshots go, and a frame on the clipboard.
import { call } from './calls';
import { mpv } from './native';

export function screenshotDir(): Promise<string> {
  return call('screenshots.dir', () => mpv.screenshotDir());
}

/** The temporary file a frame is written to on its way to the clipboard. */
export function screenshotClipPath(): Promise<string> {
  return call('screenshots.clipPath', () => mpv.screenshotClipPath());
}

export function screenshotToClipboard(arg: { path: string }): Promise<void> {
  return call('screenshots.toClipboard', () => mpv.screenshotToClipboard(String(arg.path ?? '')));
}
