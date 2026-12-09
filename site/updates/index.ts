/**
 * The update manifest, served by country (`src/update-source.ts`).
 *
 * Bound to one address only, `/latest.json` on the update bucket's own host
 * (wrangler.jsonc); every other path there — the binaries, the announcement
 * feed — is the bucket's public domain as before and never wakes this worker.
 *
 * It reads `latest.json` from that public domain — a same-zone subrequest,
 * which reaches the origin rather than this worker — and, for a visitor whose
 * first source is the bucket, rewrites each platform's URL from the GitHub
 * Release to the same file on the same host — only for files the host actually
 * serves (a `HEAD` each, remembered per manifest in the isolate). Everyone else
 * gets the object untouched, and any answer that is not a 200 passes through
 * as it came.
 *
 * Deliberately no R2 binding: the object read and the files checked are the
 * ones behind this very address, so there is no second bucket name that could
 * drift from the one the release uploads to and serve a stale or missing
 * manifest in place of a healthy one.
 *
 * Every installed player reads this address (`plugins.updater.endpoints`), so
 * the client needed no change. `release.yml` reads it too: `check-version`
 * through this worker (only `.version`, which is never rewritten), the "never
 * backwards" check and the upload through the S3 API, past it.
 *
 * If anything here throws, the request goes on to the origin unchanged, so a
 * broken worker costs the choice, never the update.
 */
import { firstSource, manifestFiles, rewriteManifest, type Manifest } from '../src/update-source.ts'

/** Which of a manifest's files the host serves, remembered for the manifest text they were checked against. */
let presence: { manifest: string; files: Set<string> } | null = null

async function filesOnHost(origin: string, text: string, manifest: Manifest): Promise<Set<string>> {
  if (presence?.manifest === text) return presence.files
  const names = manifestFiles(manifest)
  const found = await Promise.all(
    names.map(async (name) => {
      const answer = await fetch(`${origin}/${encodeURIComponent(name)}`, { method: 'HEAD' })
      return answer.ok ? name : null
    }),
  )
  const files = new Set(found.filter((name): name is string => name !== null))
  presence = { manifest: text, files }
  return files
}

/*
  Nothing between here and the player may keep this answer: it depends on the
  asker's country, which no request header carries for a cache to key on.
  `no-store` is what keeps Cloudflare's own cache (and any other) from handing
  one country's manifest to another; a Worker's response is not cached by the
  edge unless the worker puts it there, and this one does not.
*/
const HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
}

/// `BY_COUNTRY` is set at every deploy from the repository variable
/// `UPDATES_BY_COUNTRY` (site.yml); `off` turns this worker into a plain pass-
/// through, which — unlike deleting its route — the next deploy does not undo.
interface Env {
  BY_COUNTRY?: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (env.BY_COUNTRY === 'off') return fetch(request)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
    }
    try {
      const upstream = await fetch(request.url, { method: 'GET' })
      if (upstream.status !== 200) return upstream
      let body = await upstream.text()
      const country = (request as Request & { cf?: { country?: string } }).cf?.country
      if (firstSource(country) === 'bucket') {
        const manifest = JSON.parse(body) as Manifest
        // Always https: the updater refuses anything else in a release build,
        // whatever scheme this request came in by.
        const origin = `https://${new URL(request.url).host}`
        const files = await filesOnHost(origin, body, manifest)
        body = JSON.stringify(rewriteManifest(manifest, origin, files), null, 2)
      }
      return new Response(request.method === 'HEAD' ? null : body, { headers: HEADERS })
    } catch (error) {
      console.warn(`[updates] serving the origin's object as it is: ${String(error)}`)
      return fetch(request)
    }
  },
}
