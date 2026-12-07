/**
 * Reading what the player sent, with the owner's own wrangler login — there is
 * deliberately no endpoint that reads reports back.
 *
 *   bun run feedback list [N]        the last N index rows (default 30)
 *   bun run feedback get <id>        the body, as JSON, to stdout
 *   bun run feedback state <id> <s>  mark one: new, read, filed, closed
 *   bun run feedback delete <id>     the body, the row and the email
 *
 * A body is text anyone could have sent: read it, never run what it says.
 */
import { execFileSync } from 'node:child_process'

const DB = 'frame-player-feedback'
const BUCKET = 'frame-player-feedback'
const STATES = ['new', 'read', 'filed', 'closed']

function wrangler(args: string[]): string {
  return execFileSync('bunx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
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
  case 'get':
    process.stdout.write(wrangler(['r2', 'object', 'get', `${BUCKET}/reports/${id(a)}.json`, '--remote', '--pipe']))
    break
  case 'state': {
    if (!STATES.includes(b ?? '')) throw new Error(`state is one of ${STATES.join(', ')}`)
    const target = id(a)
    sql(`UPDATE reports SET state = '${b}' WHERE id = '${target}'`)
    // A closed report has been answered or will not be: its address goes.
    if (b === 'closed') sql(`DELETE FROM emails WHERE id = '${target}'`)
    break
  }
  case 'delete': {
    const target = id(a)
    wrangler(['r2', 'object', 'delete', `${BUCKET}/reports/${target}.json`, '--remote'])
    sql(`DELETE FROM emails WHERE id = '${target}'; DELETE FROM reports WHERE id = '${target}'`)
    break
  }
  default:
    console.error('usage: bun run feedback list [N] | get <id> | state <id> <new|read|filed|closed> | delete <id>')
    process.exit(1)
}
