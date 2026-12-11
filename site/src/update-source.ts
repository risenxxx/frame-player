/**
 * Where a download is fetched from first: the GitHub Release or the update
 * bucket, chosen by the visitor's country.
 *
 * Every release puts each file in both places (`release.yml`: the binaries go
 * to the bucket, then the same files are attached to the release). The bucket
 * is the faster of the two almost everywhere — measured at 19–36 MB/s against
 * the release's 4–29 MB/s with stalls — but some networks cut long transfers
 * from the bucket's host after the first few kilobytes, so for those the
 * release is the only one that finishes. The countries where that was seen are
 * listed here, and nowhere else: the update manifest's worker (`updates/`), the
 * site's `/download/*` and the hint the v2 player asks for
 * (`/api/update-source`) all decide through {@link firstSource}.
 *
 * An unknown country goes to GitHub: that is what every visitor got before the
 * choice existed, and it works everywhere — slower, never cut.
 *
 * Imported by three workers and by the site's build, so nothing here may touch
 * Node or the Workers runtime.
 */

/** ISO 3166-1 alpha-2 codes, upper case, as Cloudflare's `request.cf.country` gives them. */
export const GITHUB_FIRST_COUNTRIES: readonly string[] = ['RU']

export type UpdateSource = 'github' | 'bucket'

/** Where the files of a release are attached; a manifest URL under it is one of ours. */
export const GITHUB_RELEASE_FILES = 'https://github.com/frameplayer/frame-player/releases/download/'

/**
 * Where they were attached before the repository moved to its organisation.
 * Every manifest published before the move names this prefix, and GitHub
 * redirects it, so a URL under it is still one of ours.
 */
const GITHUB_RELEASE_FILES_BEFORE_MOVE = 'https://github.com/risenxxx/frame-player/releases/download/'

/**
 * The first source for a visitor from `country`.
 *
 * Cloudflare reports `XX` when it does not know and `T1` for Tor; neither is a
 * country, so both are unknown, and unknown is GitHub. A request that came by
 * the site's mirror is GitHub too, whatever the country: the mirror exists for
 * networks that cut connections to Cloudflare, and the bucket is on Cloudflare.
 */
export function firstSource(country: string | null | undefined, viaMirror = false): UpdateSource {
  if (viaMirror) return 'github'
  const code = (country ?? '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'T1') return 'github'
  return GITHUB_FIRST_COUNTRIES.includes(code) ? 'github' : 'bucket'
}

/**
 * The file a release URL names — `FramePlayer_1.53.1_x64-setup.exe` out of
 * `…/releases/download/v1.53.1/FramePlayer_1.53.1_x64-setup.exe` — or null for
 * any URL that is not one of this repository's release files. Only a plain
 * name is accepted: the bucket keeps every file at its root, and a name with a
 * path in it would be a key nobody uploaded.
 */
export function releaseFileName(url: string): string | null {
  const prefix = [GITHUB_RELEASE_FILES, GITHUB_RELEASE_FILES_BEFORE_MOVE].find((p) => url.startsWith(p))
  if (!prefix) return null
  const rest = url.slice(prefix.length)
  const match = /^v[0-9A-Za-z.+-]+\/([0-9A-Za-z._+-]+)$/.exec(rest)
  if (!match) return null
  const name = match[1]!
  return name === '.' || name === '..' ? null : name
}

/** The update manifest, as much of it as this module reads; every other field passes through. */
export interface Manifest {
  version?: unknown
  platforms?: Record<string, { url?: unknown; [field: string]: unknown }>
  [field: string]: unknown
}

/**
 * The manifest with every platform's release URL replaced by the same file in
 * the bucket at `bucketOrigin`, for the files `inBucket` says are there.
 *
 * Only the URLs change. The updater verifies the `signature` beside each one
 * against the key compiled into the player — a signature over the file, not
 * over where it came from — so the bucket's copy of the same bytes verifies
 * exactly as the release's did. A URL that is not a release file, or a file the
 * bucket does not have, is left as it was: GitHub is the one source that is
 * never missing anything.
 */
export function rewriteManifest(manifest: Manifest, bucketOrigin: string, inBucket: ReadonlySet<string>): Manifest {
  const platforms = manifest.platforms
  if (typeof platforms !== 'object' || platforms === null) return manifest
  const origin = bucketOrigin.replace(/\/+$/, '')
  const rewritten: NonNullable<Manifest['platforms']> = {}
  for (const [key, entry] of Object.entries(platforms)) {
    const name = typeof entry?.url === 'string' ? releaseFileName(entry.url) : null
    rewritten[key] = name !== null && inBucket.has(name) ? { ...entry, url: `${origin}/${name}` } : entry
  }
  return { ...manifest, platforms: rewritten }
}

/** Every file name the manifest's URLs point at on the release, each once. */
export function manifestFiles(manifest: Manifest): string[] {
  const names = new Set<string>()
  for (const entry of Object.values(manifest.platforms ?? {})) {
    const name = typeof entry?.url === 'string' ? releaseFileName(entry.url) : null
    if (name !== null) names.add(name)
  }
  return [...names]
}

/**
 * Where the build writes both sets of download targets (`astro.config.ts`),
 * for the site's worker to choose between. Here rather than in `release.ts`,
 * which reads the file system and must stay out of a worker's bundle.
 */
export const DOWNLOAD_TARGETS = '/download-targets.json'

/** The download buttons' targets in both places, resolved at build time (`release.ts`). */
export interface DownloadTargets {
  github: Record<string, string>
  /** The same addresses in the bucket, each only when the bucket answered for it; missing → GitHub. */
  bucket: Record<string, string>
}

/** Where `/download/<path>` sends a visitor whose first source is `source`, or null for an address that is not a download. */
export function downloadTarget(targets: DownloadTargets, path: string, source: UpdateSource): string | null {
  const github = targets.github[path]
  if (github === undefined) return null
  return source === 'bucket' ? (targets.bucket[path] ?? github) : github
}
