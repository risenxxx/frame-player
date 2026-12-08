/**
 * Whether Now Playing may name what plays: the pure half of the veil in
 * `now-playing.svelte.ts`.
 *
 * While a private file plays on a television, Now Playing names nothing: over
 * AirPlay the system can show it on the receiver, and the television is the one
 * place a private file's title never goes (the casting chapter's admission
 * line, version 1's #125). Local playback is not veiled: Now Playing stays on
 * this machine, like the window's title.
 *
 * Both paths are asked: the one mpv holds and the one the cast session resolved
 * (`session.castSrcPath`) — for a torrent the first is a loopback URL and only
 * the second says where the file lies on disk.
 */
export function nowPlayingVeiled(
  casting: boolean,
  paths: readonly (string | null | undefined)[],
  isPrivate: (path: string) => boolean,
): boolean {
  return casting && paths.some((p) => !!p && isPrivate(p));
}
