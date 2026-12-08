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
 * Every path is asked: the one mpv holds and the ones the cast session knows
 * the file by on disk (`castPrivacy`: the source it resolved and, for a torrent
 * still downloading, the file it is being written to or, before that file
 * exists, the torrent's folder) — for a torrent the first is a loopback URL and
 * only the others say where the data lies.
 *
 * `casting` holds until the session's transport has been let go, not only
 * while the window is a remote: an AirPlay route still attached can show what
 * Now Playing says.
 *
 * `unknown` is the session moving to another queue entry — mpv already names
 * the next file while the session's paths still describe the previous one, so
 * until the next start has recorded where its file lies nothing is named — or
 * a torrent whose folder could not be learned at all, which is private until
 * proven otherwise: a missing title is the smaller harm.
 */
export function nowPlayingVeiled(
  casting: boolean,
  paths: readonly (string | null | undefined)[],
  isPrivate: (path: string) => boolean,
  unknown = false,
): boolean {
  return casting && (unknown || paths.some((p) => !!p && isPrivate(p)));
}
