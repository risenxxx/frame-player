import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

/**
 * Where the download buttons point, resolved once at build time.
 *
 * The release workflow attaches these to each version's GitHub Release, with
 * the version in every name (and the in-place update's zips beside them):
 *
 *     FramePlayer_<version>_x64-setup.exe        the Windows installer
 *     FramePlayer_<version>_arm64-setup.exe      the same for Windows on ARM
 *     FramePlayer_<version>_aarch64.dmg          the macOS disk image
 *     FramePlayer_<version>_aarch64.app.tar.gz   what the updater installs
 *
 * …and then uploads `latest.json` to the update bucket, last, once the release
 * and its files are up. So the manifest is the authority on which version
 * exists, and the file names follow from it. The files are linked on the
 * release rather than in the bucket: a release asset is reachable on networks
 * that cut long transfers from the bucket's host, and a `/releases/download/`
 * address hands over the file itself, never the release page. Outside the
 * networks that cut the bucket the bucket is the faster of the two, so the
 * same files are also resolved there, and `/download/*` picks between them by
 * the visitor's country in the site's worker (`update-source.ts`); the
 * release's link stays the default and the fallback. Each link is
 * checked at build time and falls back to the same file in the bucket, then
 * to the release page, so a manifest that names a version whose release never
 * finished (or a restored older one) does not turn a button into a 404.
 * The manifest's macOS URL points at the `.app.tar.gz` — that is the updater's
 * payload, not a thing a person should be handed, so the image is composed from
 * the version instead. The ARM64 installer is linked only when the manifest
 * has a `windows-aarch64` key: releases before it have no such file, and a
 * link composed from the version alone would be a 404.
 *
 * Which version is current changes every release, which is why this is
 * resolved at build time from the manifest rather than written down: a
 * hard-coded link would survive exactly one release. The site is rebuilt at
 * the end of a release for the same reason.
 *
 * Without `UPDATES_ORIGIN` — a local build, a fork, a preview — the buttons
 * fall back to the GitHub release page, which is always correct and never
 * stale. The version then comes from the application's own manifest, so the
 * page never invents a number.
 */
const GITHUB = 'https://github.com/frameplayer/frame-player'
/** Where a download falls back to: always correct, never stale. */
export const RELEASES_PAGE = `${GITHUB}/releases/latest`

export interface Release {
  version: string
  windows: string
  /** The Windows on ARM installer, or null when this release has none — the
      page then offers no such link rather than one that leads nowhere. */
  windowsArm: string | null
  macos: string
  /** When that version was published, ISO 8601, from `latest.json`'s `pub_date`.
      Null when the manifest could not be read — a date is either known or not
      claimed. */
  date: string | null
  /** True when the buttons hand over a file rather than a release page. */
  direct: boolean
  /** The same three files in the update bucket, each only when the bucket
      answered for it — what `/download/*` sends a visitor whose first source is
      the bucket (`update-source.ts`). Null without the manifest. */
  bucket: { windows: string | null; windowsArm: string | null; macos: string | null } | null
}

/*
  Resolved against the working directory, not against `import.meta.url`: this
  module is bundled into `dist/pages/` before it runs, so a path relative to the
  module would climb out of the wrong directory. Astro builds with the site
  directory as the cwd, in CI as well.
*/
async function versionFromRepo(): Promise<string> {
  const conf = resolve(process.cwd(), '..', 'src-tauri', 'tauri.conf.json')
  const { version } = JSON.parse(await readFile(conf, 'utf8'))
  return version
}

/**
 * The addresses that stay put across releases. `astro.config.ts` writes them
 * into `_redirects`, pointing at whatever `release()` resolved.
 */
export const DOWNLOAD_PATHS = {
  windows: '/download/windows',
  windowsArm: '/download/windows-arm64',
  macos: '/download/macos',
} as const

/**
 * What the buttons link to: the stable addresses rather than the files, so a
 * link somebody copies off the page still works after the next release.
 * `astro dev` does not serve `_redirects`, so there the buttons keep the
 * resolved targets instead of pointing at a 404.
 */
export async function downloads(): Promise<Release> {
  const resolved = await release()
  if (import.meta.env.DEV) return resolved
  return { ...resolved, ...DOWNLOAD_PATHS, windowsArm: resolved.windowsArm && DOWNLOAD_PATHS.windowsArm }
}

/**
 * Whether a file answers: its first byte, following the release's redirect to
 * the storage host — a ranged GET rather than a HEAD, which a signed storage
 * URL need not accept. The release workflow probes the manifest's URLs the
 * same way before it publishes them.
 */
async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      headers: { range: 'bytes=0-0' },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

/*
  Once per module instance: the pages and the config's `_redirects` hook each
  ask, and every answer costs a round of network checks.
*/
let resolved: Promise<Release> | undefined
export function release(): Promise<Release> {
  resolved ??= resolveRelease()
  return resolved
}

async function resolveRelease(): Promise<Release> {
  const origin = process.env.UPDATES_ORIGIN?.replace(/\/+$/, '')
  const fallback = async (): Promise<Release> => ({
    version: await versionFromRepo(),
    windows: RELEASES_PAGE,
    // Unknown without the manifest; the release page lists whatever there is.
    windowsArm: RELEASES_PAGE,
    macos: RELEASES_PAGE,
    date: null,
    direct: false,
    bucket: null,
  })

  if (!origin) return fallback()

  try {
    const res = await fetch(`${origin}/latest.json`, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(`latest.json: ${res.status}`)
    const manifest = (await res.json()) as {
      version?: string
      pub_date?: string
      platforms?: Record<string, unknown>
    }
    const version = manifest.version
    if (!version) throw new Error('latest.json carries no version')
    const files = `${GITHUB}/releases/download/v${version}`
    // Each file is checked rather than assumed: the manifest names a version,
    // not a release — a restored older manifest, or a release that never
    // finished, would otherwise turn a working button into a 404. The release
    // asset first, then the same file in the bucket (where the buttons used to
    // point, and where the last few versions still are), then the release page.
    const pick = async (name: string): Promise<string> => {
      for (const url of [`${files}/${name}`, `${origin}/${name}`]) {
        if (await reachable(url)) return url
      }
      console.warn(`[site] ${name} is neither on the release nor in the bucket; linking the release page`)
      return RELEASES_PAGE
    }
    // The bucket's copy on its own, for the visitors who get it first: kept
    // only when it answers, or `/download/*` falls back to the choice above.
    const inBucket = async (name: string): Promise<string | null> =>
      (await reachable(`${origin}/${name}`)) ? `${origin}/${name}` : null
    const names = {
      windows: `FramePlayer_${version}_x64-setup.exe`,
      windowsArm: manifest.platforms?.['windows-aarch64'] ? `FramePlayer_${version}_arm64-setup.exe` : null,
      macos: `FramePlayer_${version}_aarch64.dmg`,
    }
    const [windows, windowsArm, macos, bucketWindows, bucketArm, bucketMacos] = await Promise.all([
      pick(names.windows),
      names.windowsArm ? pick(names.windowsArm) : null,
      pick(names.macos),
      inBucket(names.windows),
      names.windowsArm ? inBucket(names.windowsArm) : null,
      inBucket(names.macos),
    ])
    return {
      version,
      windows,
      windowsArm,
      macos,
      date: manifest.pub_date ?? null,
      direct: windows !== RELEASES_PAGE,
      bucket: { windows: bucketWindows, windowsArm: bucketArm, macos: bucketMacos },
    }
  } catch (error) {
    // A build must not fail because the update host is having a moment.
    console.warn(`[site] falling back to the GitHub release page: ${String(error)}`)
    return fallback()
  }
}
