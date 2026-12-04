/**
 * Check a feed, a draft entry or a directory of drafts against the contract
 * and the surfaces' limits — what `assemble` and `sign` also refuse.
 *
 *   bun scripts/announce/check.ts <feed.json | entry.json | drafts dir>
 *        [--base <feed url>] [--reachable] [--sig <feed.json.sig> --live|--test]
 *
 * `--reachable` asks the host for every media address (HEAD, then a 1-byte
 * range GET) and refuses one that does not answer 200/206 — what a publish
 * runs after uploading. `--sig` verifies a signature against the live keys in
 * shared/announce/keys.json (or the test key with `--test`).
 *
 * Exits 1 on any problem, after printing all of them.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import KEYS from '../../shared/announce/keys.json';
import type { Problem } from '../../src/lib/announce/feed';
import { readEntry } from '../../src/lib/announce/feed';
import { checkEntry, checkFeed } from './check-lib';
import { verifyFeed } from './sign-lib';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: 'string', default: 'https://updates.frameplayer.app/announce/feed.json' },
    reachable: { type: 'boolean', default: false },
    sig: { type: 'string' },
    live: { type: 'boolean', default: false },
    test: { type: 'boolean', default: false },
  },
});
const target = positionals[0];
if (!target || !existsSync(target)) {
  console.error('usage: check.ts <feed.json | entry.json | drafts dir> [--base <url>] [--reachable] [--sig <file> --live|--test]');
  process.exit(2);
}

const problems: Problem[] = [];
const media: string[] = [];
const opts = { base: values.base! };

function collectMedia(raw: unknown) {
  const e = readEntry(raw, opts);
  for (const b of e?.post.blocks ?? []) {
    if (b.type === 'image') media.push(b.src);
    if (b.type === 'video') {
      media.push(b.poster);
      for (const s of b.sources) if (s.type === 'file') media.push(s.src, ...Object.values(s.subtitles));
    }
  }
}

if (statSync(target).isDirectory()) {
  for (const f of readdirSync(target).filter((f) => f.endsWith('.json')).sort()) {
    const raw = JSON.parse(readFileSync(join(target, f), 'utf8'));
    // A draft's local media paths are resolved by `assemble`; here they are
    // checked as if already published beside the feed.
    problems.push(...checkEntry(raw, f, opts).filter((p) => !/media host|sha256/.test(p.message)));
  }
} else {
  const body = readFileSync(target);
  const raw = JSON.parse(body.toString('utf8'));
  if ('format' in raw || 'entries' in raw) {
    problems.push(...checkFeed(raw, body.length, opts));
    for (const e of raw.entries ?? []) collectMedia(e);
  } else {
    problems.push(...checkEntry(raw, 'entry', opts));
    collectMedia(raw);
  }
  if (values.sig) {
    const keys = values.test ? [KEYS.test] : KEYS.live;
    if (!keys.length) problems.push({ path: 'sig', message: 'no live key in shared/announce/keys.json yet' });
    else if (!verifyFeed(body, readFileSync(values.sig, 'utf8'), keys))
      problems.push({ path: 'sig', message: `does not verify against the ${values.test ? 'test' : 'live'} key(s)` });
  }
}

if (values.reachable) {
  for (const url of new Set(media)) {
    let ok = false;
    try {
      const r = await fetch(url, { method: 'HEAD' });
      ok = r.ok;
      if (!ok) ok = (await fetch(url, { headers: { Range: 'bytes=0-0' } })).status === 206;
    } catch {
      ok = false;
    }
    if (!ok) problems.push({ path: url, message: 'not reachable' });
  }
}

for (const p of problems) console.error(`  ${p.path}: ${p.message}`);
if (problems.length) {
  console.error(`${problems.length} problem(s).`);
  process.exit(1);
}
console.log(`ok${values.reachable ? `, ${new Set(media).size} media reachable` : ''}${values.sig ? ', signature verified' : ''}.`);
