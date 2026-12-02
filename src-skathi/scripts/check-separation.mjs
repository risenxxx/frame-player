// Holds version 2 apart from version 1: nothing under src-skathi/ that is built, staged, packaged or
// run may name a file of version 1's folders, `src-tauri/` and the repository's `src/`.
//
//   node src-skathi/scripts/check-separation.mjs      (a gate: `bun run check-separation` in app/)
//
// Read: every text file of code, scripts and configuration under src-skathi/, outside the folders
// that are generated or fetched. A line fails when it names `src-tauri`, or a relative path that
// climbs out of this folder into the repository's `src` (`../src/…` from here, `../../src/…` from
// app/), which is resolved against the file it is written in, so `../src` from scripts/ (this
// crate's own sources) passes.
//
// Not read: Markdown (the README and KNOWN-ISSUES say where things came from, in prose), and a
// comment, which may say where a module began. What stays common is at the repository root and is
// neither folder's: static/, shared/, licenses/, LICENSE, scripts/, .prototools.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const skathi = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(skathi, '..');
const v1 = [join(repo, 'src'), join(repo, 'src-tauri')];

// Generated, fetched or local: none of it is in git (src-skathi/.gitignore).
const SKIP_DIRS = new Set([
  'node_modules', 'target', 'dist', '.skathi', 'public', 'lib', 'ffmpeg-macos', 'ffmpeg', 'tools',
  'resources', 'runs',
]);
const TEXT = new Set([
  '.rs', '.toml', '.mjs', '.js', '.cjs', '.ts', '.svelte', '.sh', '.json', '.py', '.rc', '.css', '.html', '.lua',
  '.glsl', '.slang', '.m', '.h', '.c', '.cpp', '.plist', '.entitlements', '.diff', '.patch', '.yml', '.yaml', '.ps1',
]);

// A line that names version 1's folder and is not a reference to a file of it. Each entry says why.
const ALLOW = [
  // The message a Windows build prints when it finds no SDK: it tells where version 1's fetch put one.
  { file: 'scripts/build-windows.sh', line: /^\s*(echo "|# )/ },
  // Inside a comment that runs over several lines: where the entitlement's key was measured.
  { file: 'frameplayer2.entitlements', line: /version 1's src-tauri\/entitlements\.plist/ },
  // This script names the folders it looks for.
  { file: 'scripts/check-separation.mjs', line: /./ },
];

/** Where a comment starts on this line, or -1: a whole-line comment, or one after code and a space. */
function commentStart(line) {
  const whole = /^\s*(\/\/|#|\*|\/\*|--|<!--|;)/.exec(line);
  if (whole) return whole.index;
  const tail = /\s(\/\/|#)\s/.exec(line);
  return tail ? tail.index : -1;
}

function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* files(join(dir, e.name));
    } else if (TEXT.has(extname(e.name)) || e.name === 'build.rs') {
      yield join(dir, e.name);
    }
  }
}

const found = [];
for (const file of files(skathi)) {
  const rel = relative(skathi, file).split(sep).join('/');
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    const hits = [];
    for (const m of line.matchAll(/src-tauri/g)) hits.push(m.index);
    // A relative path that climbs: where it lands decides.
    for (const m of line.matchAll(/((?:\.\.[\\/])+)([\w.-]+)/g)) {
      const target = resolve(dirname(file), m[1], m[2]);
      if (v1.includes(target)) hits.push(m.index);
    }
    if (!hits.length) return;
    const comment = commentStart(line);
    if (hits.every((at) => comment !== -1 && at > comment)) return;
    if (ALLOW.some((a) => a.file === rel && a.line.test(line))) return;
    found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`);
  });
}

if (found.length) {
  console.error(`check-separation: ${found.length} line(s) under src-skathi/ name version 1's folders:\n`);
  for (const f of found) console.error(`  ${f}`);
  console.error(
    "\nVersion 2 builds from its own files and from the repository root's common ones (static/, shared/,\n" +
      'licenses/, LICENSE, scripts/). Copy what is needed into src-skathi/, or, for a line that only\n' +
      'tells a reader where version 1 keeps something, add it to ALLOW in this script with the reason.',
  );
  process.exit(1);
}
console.log("check-separation: nothing under src-skathi/ names version 1's folders");
