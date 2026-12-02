// Feature `subtitleSearch`: OpenSubtitles. Not ported.
import { notYet } from './unavailable';

export function subsAccount<R>(_arg: { refresh: boolean }): Promise<R> {
  return notYet('subtitleSearch', 'subtitleSearch.account');
}
export function subsLogin<R>(_arg: { username: string; password: string; rememberPassword: boolean }): Promise<R> {
  return notYet('subtitleSearch', 'subtitleSearch.login');
}
export function subsLogout<R>(): Promise<R> {
  return notYet('subtitleSearch', 'subtitleSearch.logout');
}
export function subsSearch<R>(_arg: { path: string | null; query: string | null; languages: string; season: number | null; episode: number | null }): Promise<R> {
  return notYet('subtitleSearch', 'subtitleSearch.search', []);
}
export function subsDownload<R>(_arg: { fileId: number; videoPath: string | null; language: string }): Promise<R> {
  return notYet('subtitleSearch', 'subtitleSearch.download');
}
export function subsDeleteFile<R = void>(_arg: { path: string }): Promise<R> {
  return notYet('subtitleSearch', 'subtitleSearch.deleteFile');
}
