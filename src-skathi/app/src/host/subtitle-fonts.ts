// The viewer's own fonts for subtitles: a folder in the data directory that mpv is pointed at.
import { call } from './calls';
import { mpv } from './native';

export interface ImportedFont {
  name: string;
  families: string[];
}

export function subtitleFontsDir(): Promise<string> {
  return call('subtitleFonts.dir', () => mpv.subtitleFontsDir());
}

export function subtitleFontsList(): Promise<ImportedFont[]> {
  return call('subtitleFonts.list', () => mpv.subtitleFontsList() as Promise<ImportedFont[]>);
}

export function subtitleFontAdd(arg: { path: string }): Promise<ImportedFont> {
  return call('subtitleFonts.add', () => mpv.subtitleFontAdd(String(arg.path ?? '')) as Promise<ImportedFont>);
}

export function subtitleFontRemove(arg: { name: string }): Promise<void> {
  return call('subtitleFonts.remove', () => mpv.subtitleFontRemove(String(arg.name ?? '')));
}
