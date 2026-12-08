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
 * address hands over the file itself, never the release page.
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
const GITHUB = 'https://github.com/risenxxx/frame-player'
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

export async function release(): Promise<Release> {
  const origin = process.env.UPDATES_ORIGIN?.replace(/\/+$/, '')
  const fallback = async (): Promise<Release> => ({
    version: await versionFromRepo(),
    windows: RELEASES_PAGE,
    // Unknown without the manifest; the release page lists whatever there is.
    windowsArm: RELEASES_PAGE,
    macos: RELEASES_PAGE,
    date: null,
    direct: false,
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
    return {
      version,
      windows: `${files}/FramePlayer_${version}_x64-setup.exe`,
      windowsArm: manifest.platforms?.['windows-aarch64'] ? `${files}/FramePlayer_${version}_arm64-setup.exe` : null,
      macos: `${files}/FramePlayer_${version}_aarch64.dmg`,
      date: manifest.pub_date ?? null,
      direct: true,
    }
  } catch (error) {
    // A build must not fail because the update host is having a moment.
    console.warn(`[site] falling back to the GitHub release page: ${String(error)}`)
    return fallback()
  }
}
