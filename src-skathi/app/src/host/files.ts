// Files on disk: what arrived from the system, what lies beside the file opened, the bin.
import { call } from './calls';
import { mpv } from './native';
import { neverReports, notYet } from './unavailable';

/** The files the system handed the process ("Open with", the command line), once: the list is emptied. */
export function takePendingFiles(): Promise<string[]> {
  return call('files.takePending', () => mpv.takePendingFiles());
}

/** Whether the command line asked for fullscreen (`-f`), once: the request is taken with the answer. */
export function takeFullscreenRequest(): Promise<boolean> {
  return call('files.takeFullscreenRequest', () => mpv.takeFullscreenRequest());
}

/** Feature `openFileSignal`: tells the host the page is ready for that signal. */
export function openFileReady<R = void>(): Promise<R> {
  return notYet('openFileSignal', 'files.openFileReady');
}

/** Feature `openFileSignal`: a file arrived while running. */
export function onOpenFile(_handler: () => void): () => void {
  return neverReports('openFileSignal');
}

export function folderEntries(arg: { path: string }): Promise<string[]> {
  return call('files.folderEntries', () => mpv.folderEntries(String(arg.path ?? '')));
}

export function pathsExist(arg: { paths: string[] }): Promise<boolean[]> {
  return call('files.pathsExist', () => mpv.pathsExist(arg.paths ?? []));
}

/** The folders beside a file that hold its subtitles and its separate audio tracks. */
export function externalTrackDirs(arg: { path: string }): Promise<{ subs: string[]; audio: string[] }> {
  return call('files.externalTrackDirs', () => mpv.externalTrackDirs(String(arg.path ?? '')));
}

/** The title each container carries, in the order asked; `null` where it has none. */
export function containerTitles(arg: { paths: string[] }): Promise<(string | null)[]> {
  return call('files.containerTitles', () => mpv.containerTitles(arg.paths ?? []));
}

/** To the Trash or the Recycle Bin. */
export function trashFile(arg: { path: string }): Promise<void> {
  return call('files.trash', () => mpv.trashFile(String(arg.path ?? '')));
}

/** What the host must leave no trace of (the watch history's excluded folders; `all` with history off). */
export function setPrivatePaths(arg: { paths: string[]; all: boolean }): Promise<void> {
  return call('files.setPrivatePaths', () => mpv.setPrivatePaths(arg.paths ?? [], !!arg.all));
}

export function thirdPartyNotices(): Promise<string> {
  return call('files.thirdPartyNotices', () => mpv.thirdPartyNotices());
}

/** Feature `audioFiles`. */
export function audioDurations<R>(_arg: { paths: string[] }): Promise<R> {
  return notYet('audioFiles', 'files.audioDurations', []);
}

/** Feature `audioFiles`. */
export function audioTrackNumbers<R>(_arg: { paths: string[] }): Promise<R> {
  return notYet('audioFiles', 'files.audioTrackNumbers', []);
}

/** Feature `coverArt`. */
export function coverArt<R>(_arg: { path: string }): Promise<R> {
  return notYet('coverArt', 'files.coverArt');
}

/** A local file's hash and size, for watching together; refuses a private file and one under 128 KiB. */
export function releaseHash(arg: { path: string }): Promise<{ hash: string; size: number }> {
  return call('files.releaseHash', () => mpv.releaseHash(String(arg.path ?? '')));
}
