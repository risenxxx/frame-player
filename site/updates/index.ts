/**
 * The update manifest, served by country (`src/update-source.ts`).
 *
 * Bound to one address only, `/latest.json` on the update bucket's own host
 * (wrangler.jsonc); every other path there — the binaries, the announcement
 * feed — is the bucket's public domain as before and never wakes this worker.
 *
 * It reads `latest.json` from the bucket through its binding and, for a
 * visitor whose first source is the bucket, rewrites each platform's URL from
 * the GitHub Release to the same file in the bucket — only for files the
 * bucket actually holds (a `head` each, cheap and inside Cloudflare, cached per
 * manifest version in the isolate). Everyone else gets the object untouched.
 *
 * Every installed player reads this address (`plugins.updater.endpoints`), so
 * the client needed no change. `release.yml` reads it too: `check-version`
 * through this worker (only `.version`, which is never rewritten), the "never
 * backwards" check and the upload through the S3 API, past it.
 *
 * If the binding fails, the request goes on to the bucket's public domain —
 * a same-zone subrequest, which reaches the origin rather than this worker —
 * so a broken worker costs the choice, never the update.
 */
import { firstSource, manifestFiles, rewriteManifest, type Manifest } from '../src/update-source.ts'

interface R2Object {
  etag: string
  text(): Promise<string>
}

interface Env {
  BUCKET: {
    get(key: string): Promise<R2Object | null>
    head(key: string): Promise<{ etag: string } | null>
  }
}

const MANIFEST_KEY = 'latest.json'

/** Which of a manifest's files the bucket holds, remembered for the manifest object they were checked against. */
let presence: { etag: string; files: Set<string> } | null = null

async function filesInBucket(env: Env, etag: string, manifest: Manifest): Promise<Set<string>> {
  if (presence?.etag === etag) return presence.files
  const names = manifestFiles(manifest)
  const found = await Promise.all(names.map(async (name) => ((await env.BUCKET.head(name)) ? name : null)))
  const files = new Set(found.filter((name): name is string => name !== null))
  presence = { etag, files }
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
    }
    let body: string
    try {
      const object = await env.BUCKET.get(MANIFEST_KEY)
      if (object === null) return new Response('not found', { status: 404, headers: { 'cache-control': 'no-store' } })
      body = await object.text()
      const country = (request as Request & { cf?: { country?: string } }).cf?.country
      if (firstSource(country) === 'bucket') {
        const manifest = JSON.parse(body) as Manifest
        const files = await filesInBucket(env, object.etag, manifest)
        // Always https: the updater refuses anything else in a release build,
        // whatever scheme this request came in by.
        const origin = `https://${new URL(request.url).host}`
        body = JSON.stringify(rewriteManifest(manifest, origin, files), null, 2)
      }
    } catch (error) {
      console.warn(`[updates] serving the bucket's object as it is: ${String(error)}`)
      return fetch(request)
    }
    return new Response(request.method === 'HEAD' ? null : body, { headers: HEADERS })
  },
}
