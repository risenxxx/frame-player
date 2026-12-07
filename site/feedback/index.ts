/**
 * Problem reports and feature requests sent from the player (version 2's
 * "Report a problem", ROADMAP-v2 V2-26), reached only through the site's
 * worker (`/api/feedback`, a service binding — this worker has no address of
 * its own).
 *
 * What arrives is what the viewer read in the dialog and pressed Send on: their
 * own words, an optional address for an answer, and for a problem the issue
 * report the player built and redacted itself (`redact.ts` over the assembled
 * text — this side cannot know the file and device names only the player
 * knows, so nothing here pretends to redact). The body is gzip-compressed JSON:
 * a report is mostly log, and logs compress about tenfold.
 *
 * What is kept: the body as one JSON object in R2 (`reports/<id>.json`), an
 * index row in D1 (id, kind, version, OS, time, state, sizes — no text a viewer
 * wrote), and the email, if one was given, in a table of its own so it can be
 * deleted without touching the report. Nothing is published: a report reaches
 * the public tracker only when somebody files an issue from it, written anew.
 *
 * What is not kept: the address. As the installation counter, the day's rate
 * limit counts a salted hash of it, the salt random per UTC day and deleted
 * with the day's counts the first time the next day's is made.
 *
 * Read with `bun run feedback list` / `bun run feedback get <id>`
 * (feedback/read.ts), which go through wrangler with the owner's login.
 */

interface D1Statement {
  bind(...values: unknown[]): D1Statement
  first<T>(): Promise<T | null>
  run(): Promise<unknown>
}

interface Env {
  DB: {
    prepare(sql: string): D1Statement
    batch(statements: D1Statement[]): Promise<unknown>
  }
  BODIES: {
    /** Null when `onlyIf` did not hold: here, when the key already exists. */
    put(
      key: string,
      value: string,
      options?: { httpMetadata?: { contentType?: string }; onlyIf?: { etagDoesNotMatch: string } },
    ): Promise<unknown | null>
  }
}

/** Compressed, as sent. A verbose report is a few MB of text and well under this packed. */
const MAX_BODY = 2 * 1024 * 1024
/** Unpacked: what a body may grow to before it is refused rather than read further. */
const MAX_UNPACKED = 16 * 1024 * 1024
const MAX_MESSAGE = 10_000
const MAX_EMAIL = 254
/** Per address per UTC day. */
const DAILY_LIMIT = 10

const KINDS = ['problem', 'request'] as const
type Kind = (typeof KINDS)[number]

export interface Submission {
  kind: Kind
  message: string
  email: string | null
  report: string | null
  version: string
  os: string
}

/** What the player sends, checked field by field; a reason when it is refused. */
export function check(body: unknown): Submission | string {
  if (typeof body !== 'object' || body === null) return 'not an object'
  const b = body as Record<string, unknown>
  const kind = KINDS.find((k) => k === b.kind)
  if (!kind) return 'kind'
  const message = typeof b.message === 'string' ? b.message.trim() : ''
  if (message.length > MAX_MESSAGE) return 'message too long'
  const report = typeof b.report === 'string' && b.report.length > 0 ? b.report : null
  // A request is words; a problem may be the report alone.
  if (!message && !report) return 'empty'
  let email: string | null = null
  if (typeof b.email === 'string' && b.email.trim()) {
    email = b.email.trim()
    if (email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'email'
  }
  // The two the index carries. Anyone can post here, so they are only kept to
  // a short, plain shape — what they claim is not trusted anywhere.
  const version = typeof b.version === 'string' ? b.version : ''
  if (!/^[0-9A-Za-z.+-]{1,64}$/.test(version)) return 'version'
  const os = typeof b.os === 'string' ? b.os : ''
  if (!/^[0-9A-Za-z .,()_+-]{1,120}$/.test(os)) return 'os'
  return { kind, message, email, report, version, os }
}

/** A short reference a viewer can quote: 8 of Crockford's base-32 digits. */
function newId(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return [...bytes].map((b) => alphabet[b & 31]).join('')
}

async function hash(salt: string, address: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${address}`))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The body's text, unpacked when it says it is packed; null past either cap. */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_BODY || !request.body) return null
  let stream: ReadableStream<Uint8Array> = request.body
  let packed = 0
  stream = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        packed += chunk.byteLength
        if (packed > MAX_BODY) throw new Error('too large')
        out.enqueue(chunk)
      },
    }),
  )
  if ((request.headers.get('content-encoding') ?? '').toLowerCase() === 'gzip') {
    stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>)
  }
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_UNPACKED) return null
      chunks.push(value)
    }
  } catch {
    return null
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

/** Today's salted hash of an address, making the day's salt if it is the first request of the day. */
async function dayKey(env: Env, address: string): Promise<{ day: string; hash: string } | null> {
  const today = new Date().toISOString().slice(0, 10)
  let row = await env.DB.prepare('SELECT salt FROM salts WHERE day = ?').bind(today).first<{ salt: string }>()
  if (!row) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM seen WHERE day < ?').bind(today),
      env.DB.prepare('DELETE FROM salts WHERE day < ?').bind(today),
      env.DB.prepare('INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)').bind(today, crypto.randomUUID()),
    ])
    // Two first requests of a day race to make the salt; both read the winner's.
    row = await env.DB.prepare('SELECT salt FROM salts WHERE day = ?').bind(today).first<{ salt: string }>()
    if (!row) return null
  }
  return { day: today, hash: await hash(row.salt, address) }
}

/** Whether this address is still under the day's limit — asked before the body is read. */
async function underLimit(env: Env, key: { day: string; hash: string }): Promise<boolean> {
  const seen = await env.DB.prepare('SELECT n FROM seen WHERE day = ? AND hash = ?')
    .bind(key.day, key.hash)
    .first<{ n: number }>()
  return (seen?.n ?? 0) < DAILY_LIMIT
}

/** Count one more for this address; false once it is over the day's limit. */
async function count(env: Env, key: { day: string; hash: string }): Promise<boolean> {
  const counted = await env.DB.prepare(
    'INSERT INTO seen (day, hash, n) VALUES (?, ?, 1) ON CONFLICT (day, hash) DO UPDATE SET n = n + 1 RETURNING n',
  )
    .bind(key.day, key.hash)
    .first<{ n: number }>()
  return (counted?.n ?? DAILY_LIMIT + 1) <= DAILY_LIMIT
}

async function submit(request: Request, env: Env): Promise<Response> {
  const address = request.headers.get('x-client-ip')
  if (!address) return new Response('no address', { status: 400 })
  // The limit is asked first, so a sender over it costs a lookup, not a decompression.
  const key = await dayKey(env, address)
  if (!key || !(await underLimit(env, key))) return new Response('too many today', { status: 429 })
  const text = await readBody(request)
  if (text === null) return new Response('too large', { status: 413 })
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return new Response('bad body', { status: 400 })
  }
  const s = check(parsed)
  if (typeof s === 'string') return new Response(s, { status: 400 })
  // The key again: an upload that crossed midnight counts against the day it ends in, whose
  // bucket is live, not against yesterday's, which today's first request has deleted.
  const now = await dayKey(env, address)
  if (!now || !(await count(env, now))) return new Response('too many today', { status: 429 })

  // The index row first, as `pending`, then the body, then the row as `new`: a body is never stored
  // that the index does not name (`bun run feedback` finds reports through it), and `delete` leaves
  // a fresh pending row alone, so it cannot race the body's write. A taken id fails the row's
  // primary key and another is drawn; the body's write is conditional as well, and a failed one
  // takes the row back out, so an id the sender is given always names both.
  const received = new Date().toISOString()
  const bytes = (v: string | null) => (v ? new TextEncoder().encode(v).byteLength : 0)
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = newId()
    const rows = [
      env.DB.prepare(
        "INSERT INTO reports (id, kind, version, os, received, message_bytes, report_bytes, has_email, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
      ).bind(id, s.kind, s.version, s.os, received, bytes(s.message), bytes(s.report), s.email ? 1 : 0),
    ]
    if (s.email) rows.push(env.DB.prepare('INSERT INTO emails (id, email) VALUES (?, ?)').bind(id, s.email))
    try {
      await env.DB.batch(rows)
    } catch {
      continue
    }
    const body = { id, kind: s.kind, version: s.version, os: s.os, received, message: s.message, report: s.report }
    let stored: unknown = null
    try {
      stored = await env.BODIES.put(`reports/${id}.json`, JSON.stringify(body), {
        httpMetadata: { contentType: 'application/json' },
        onlyIf: { etagDoesNotMatch: '*' },
      })
    } catch {
      stored = null
    }
    if (stored !== null) {
      // The report is kept either way, so the sender gets the id rather than an error to retry.
      // The update is tried three times; a row still `pending` after that has its body, and
      // `bun run feedback get` turns it `new` when it reads the body.
      for (let tries = 0; tries < 3; tries++) {
        try {
          await env.DB.prepare("UPDATE reports SET state = 'new' WHERE id = ? AND state = 'pending'").bind(id).run()
          break
        } catch {
          // Tried again, then left `pending`.
        }
      }
      return Response.json({ id }, { status: 201 })
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM emails WHERE id = ?').bind(id),
      env.DB.prepare('DELETE FROM reports WHERE id = ?').bind(id),
    ])
  }
  return new Response('not stored', { status: 503 })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/submit' && request.method === 'POST') return submit(request, env)
    return new Response('not found', { status: 404 })
  },
}
