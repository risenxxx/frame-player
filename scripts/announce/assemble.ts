/**
 * Build a feed from drafts: one entry per file, media named by their content.
 *
 *   bun scripts/announce/assemble.ts --drafts <dir> --serial <n> --out <dir>
 *        [--base https://updates.frameplayer.app/announce/feed.json]
 *        [--video-base https://<video host>/announce]
 *
 * Each `<drafts>/*.json` is one entry (shared/announce/README.md, "An entry").
 * A media path in a draft that names a local file — relative to the drafts
 * directory — is copied to `<out>/media/<name>.<sha256:12>.<ext>` and the
 * entry gets that path and, for images and posters, the checksum, so nobody
 * writes a hash by hand. A video file goes to `<out>/video/` instead when
 * `--video-base` is given (video lives in a bucket of its own) and the entry
 * gets the absolute address there. An https path is left as it is.
 *
 * Then the whole feed is checked (check-lib.ts) and nothing is written when it
 * fails. Upload `media/` and `video/` first, the feed last.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkFeed } from './check-lib';

const { values } = parseArgs({
  options: {
    drafts: { type: 'string' },
    serial: { type: 'string' },
    out: { type: 'string' },
    base: { type: 'string', default: 'https://updates.frameplayer.app/announce/feed.json' },
    'video-base': { type: 'string' },
  },
});
if (!values.drafts || !values.serial || !values.out) {
  console.error('usage: assemble.ts --drafts <dir> --serial <n> --out <dir> [--base <feed url>] [--video-base <url>]');
  process.exit(2);
}
const drafts = resolve(values.drafts);
const out = resolve(values.out);
const serial = Number(values.serial);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm']);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const copied = new Map<string, { path: string; sha: string }>();

/** A local file → its published path and checksum; anything else unchanged. */
function publish(src: unknown): { path: string; sha: string } | null {
  if (typeof src !== 'string' || /^https?:\/\//.test(src)) return null;
  const file = join(drafts, src);
  if (!existsSync(file)) throw new Error(`media not found: ${src} (looked in ${drafts})`);
  const done = copied.get(file);
  if (done) return done;
  const bytes = readFileSync(file);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const ext = extname(file).toLowerCase();
  const name = `${basename(file, extname(file)).replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}.${sha.slice(0, 12)}${ext}`;
  const video = VIDEO_EXT.has(ext) && values['video-base'];
  const dir = join(out, video ? 'video' : 'media');
  mkdirSync(dir, { recursive: true });
  copyFileSync(file, join(dir, name));
  const path = video ? `${values['video-base']!.replace(/\/$/, '')}/${name}` : `media/${name}`;
  const result = { path, sha };
  copied.set(file, result);
  return result;
}

function walkBlocks(entry: Obj) {
  const post = isObj(entry.post) ? entry.post : null;
  if (!post || !Array.isArray(post.blocks)) return;
  for (const b of post.blocks) {
    if (!isObj(b)) continue;
    if (b.type === 'image') {
      const m = publish(b.src);
      if (m) Object.assign(b, { src: m.path, sha256: m.sha });
    } else if (b.type === 'video') {
      const m = publish(b.poster);
      if (m) Object.assign(b, { poster: m.path, posterSha256: m.sha });
      if (Array.isArray(b.sources))
        for (const s of b.sources) {
          if (!isObj(s) || s.type !== 'file') continue;
          const f = publish(s.src);
          if (f) s.src = f.path;
          if (isObj(s.subtitles))
            for (const [lang, sub] of Object.entries(s.subtitles)) {
              const v = publish(sub);
              if (v) s.subtitles[lang] = v.path;
            }
        }
    }
  }
}

const files = readdirSync(drafts)
  .filter((f) => f.endsWith('.json'))
  .sort();
const entries = files.map((f) => {
  const entry = JSON.parse(readFileSync(join(drafts, f), 'utf8')) as Obj;
  walkBlocks(entry);
  return entry;
});

const feed = { format: 1, serial, published: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), entries };
const body = JSON.stringify(feed, null, 2) + '\n';
const problems = checkFeed(feed, Buffer.byteLength(body), { base: values.base! });
if (problems.length) {
  for (const p of problems) console.error(`  ${p.path}: ${p.message}`);
  console.error(`${problems.length} problem(s); nothing written.`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'feed.json'), body);
console.log(`feed.json: serial ${serial}, ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, ${copied.size} media file(s) → ${out}`);
