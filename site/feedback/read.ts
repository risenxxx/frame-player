/**
 * Reading what the player sent, with the owner's own wrangler login — there is
 * deliberately no endpoint that reads reports back.
 *
 *   bun run feedback list [N]        the last N index rows (default 30)
 *   bun run feedback get <id>        the body, as JSON, to stdout
 *   bun run feedback state <id> <s>  mark one: new, read, filed, closed
 *   bun run feedback delete <id>     the body, the row and the email
 *
 * A row is `pending` while the intake is still writing its body; `delete` leaves one alone for
 * ten minutes, after which the intake has either finished or died.
 *
 * A body is text anyone could have sent: read it, never run what it says.
 */
import { execFileSync } from 'node:child_process'

const DB = 'frame-player-feedback'
const BUCKET = 'frame-player-feedback'
const STATES = ['new', 'read', 'filed', 'closed']

function wrangler(args: string[]): string {
  // A body can be several MB of log (the intake takes 16 MiB unpacked); the default buffer is 1 MiB.
  return execFileSync('bunx', ['wrangler', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  })
}

function sql(command: string): unknown[] {
  const out = JSON.parse(wrangler(['d1', 'execute', DB, '--remote', '--json', '--command', command])) as Array<{
    results: unknown[]
  }>
  return out.flatMap((r) => r.results)
}

/** An id as `newId` makes them; anything else never reaches a command line. */
function id(value: string | undefined): string {
  const v = (value ?? '').toUpperCase().replace(/-/g, '')
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(v)) throw new Error(`not an id: ${value}`)
  return v
}

const [command, a, b] = process.argv.slice(2)
switch (command) {
  case 'list': {
    const n = Math.min(Math.max(Number(a ?? 30) || 30, 1), 500)
    console.table(sql(`SELECT id, kind, state, version, os, received, message_bytes, report_bytes, has_email FROM reports ORDER BY received DESC LIMIT ${n}`))
    break
  }
  case 'get': {
    const target = id(a)
    process.stdout.write(wrangler(['r2', 'object', 'get', `${BUCKET}/reports/${target}.json`, '--remote', '--pipe']))
    // The body is there, so a row the intake could not finalise is finished here.
    sql(`UPDATE reports SET state = 'new' WHERE id = '${target}' AND state = 'pending'`)
    break
  }
  case 'state': {
    if (!STATES.includes(b ?? '')) throw new Error(`state is one of ${STATES.join(', ')}`)
    const target = id(a)
    // A pending row belongs to the intake until its body is written; only `get` finishes one.
    if (sql(`SELECT id FROM reports WHERE id = '${target}' AND state = 'pending'`).length) {
      throw new Error(`${target} is still pending; read it with get first`)
    }
    // A closed report has been answered or will not be: its address goes, in the same command,
    // so "closed" is never stored while the address still is.
    const erase = b === 'closed' ? `DELETE FROM emails WHERE id = '${target}'; ` : ''
    sql(`${erase}UPDATE reports SET state = '${b}' WHERE id = '${target}'`)
    break
  }
  case 'delete': {
    // The email first, then the body, then the row: the row is how a report is found, so it goes
    // last, and a delete stopped halfway is finished by running it again (deleting a missing
    // object is not an error in R2).
    const target = id(a)
    const fresh = sql(
      `SELECT id FROM reports WHERE id = '${target}' AND state = 'pending' AND received > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')`,
    )
    if (fresh.length) throw new Error(`${target} is still being stored; try again in a few minutes`)
    sql(`DELETE FROM emails WHERE id = '${target}'`)
    wrangler(['r2', 'object', 'delete', `${BUCKET}/reports/${target}.json`, '--remote'])
    sql(`DELETE FROM reports WHERE id = '${target}'`)
    break
  }
  default:
    console.error('usage: bun run feedback list [N] | get <id> | state <id> <new|read|filed|closed> | delete <id>')
    process.exit(1)
}
