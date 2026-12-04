/**
 * Pictures of every version 1 surface, in three languages, from a feed — for
 * the chat, before anything is signed or uploaded.
 *
 *   bun scripts/announce/preview.ts <dir with feed.json and media/> [--out <dir>]
 *        [--chrome <path>] [--os mac|win] [--surfaces titlebar,start,…]
 *
 * `<dir>` is what `assemble.ts` wrote. The player's own components are built
 * into a page (preview/), served with the feed from a loopback port, and
 * photographed by headless Chrome: `<out>/<surface>-<lang>-<os>.png`. The page
 * resolves the feed's media against the loopback server, so a draft is seen
 * whole before its media is anywhere public.
 *
 * Chrome draws, not WebKit or WebView2: the pictures are for judging words and
 * layout; the player's own engine is what the release is checked in.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    chrome: { type: 'string', default: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
    os: { type: 'string', default: 'mac' },
    surfaces: { type: 'string', default: 'titlebar,titlebar-folded,start,toast,post' },
    langs: { type: 'string', default: 'ru,en,zh' },
  },
});
const feedDir = positionals[0] && resolve(positionals[0]);
if (!feedDir || !existsSync(join(feedDir, 'feed.json'))) {
  console.error('usage: preview.ts <dir with feed.json> [--out <dir>] [--chrome <path>] [--os mac|win]');
  process.exit(2);
}
const out = resolve(values.out ?? join(feedDir, 'preview'));
mkdirSync(out, { recursive: true });
const here = import.meta.dirname;
const dist = join(out, '.page');

// 1. The page.
const built = spawnSync('bunx', ['vite', 'build', '--config', join(here, 'preview/vite.config.ts')], {
  stdio: 'inherit',
  env: { ...process.env, PREVIEW_OUT: dist },
  cwd: resolve(here, '../..'),
});
if (built.status !== 0) process.exit(built.status ?? 1);

// 2. The page and the feed, from one loopback origin.
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.vtt': 'text/vtt',
  '.mp4': 'video/mp4',
};
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname);
    for (const root of [dist, feedDir]) {
      const file = join(root, path === '/' ? 'index.html' : path);
      if (file.startsWith(root) && existsSync(file) && statSync(file).isFile())
        return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' } });
    }
    return new Response('not found', { status: 404 });
  },
});
const origin = `http://127.0.0.1:${server.port}`;

// 3. The pictures.
const SIZES: Record<string, [number, number]> = {
  titlebar: [1100, 260],
  'titlebar-folded': [760, 260],
  start: [1000, 560],
  toast: [1000, 560],
  post: [1000, 940],
};
// Its own profile: without one, Chrome hands the page to a Chrome already
// running on the desktop. Spawned asynchronously, because the server above
// answers from this same event loop.
const profile = mkdtempSync(join(tmpdir(), 'fp-preview-'));
let made = 0;
for (const surface of values.surfaces!.split(',')) {
  for (const lang of values.langs!.split(',')) {
    const [w, h] = SIZES[surface] ?? [1000, 640];
    const file = join(out, `${surface}-${lang}-${values.os}.png`);
    rmSync(file, { force: true });
    const url = `${origin}/index.html?surface=${surface}&lang=${lang}&os=${values.os}&feed=${origin}/feed.json`;
    const chrome = Bun.spawn(
      [
        values.chrome!,
        '--headless=new',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--hide-scrollbars',
        '--mute-audio',
        '--force-device-scale-factor=2',
        `--window-size=${w},${h}`,
        '--virtual-time-budget=4000',
        `--screenshot=${file}`,
        url,
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    const timer = setTimeout(() => chrome.kill(), 60_000);
    const status = await chrome.exited;
    clearTimeout(timer);
    if (status === 0 && existsSync(file)) made++;
    else console.error(`  ${surface} ${lang}: chrome failed (${status})`);
  }
}
rmSync(profile, { recursive: true, force: true });
server.stop(true);
console.log(`${made} picture(s) in ${out}`);
