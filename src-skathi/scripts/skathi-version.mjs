// Holds the app's JavaScript half to the Skathi crate it is built against. The host refuses a payload
// whose `sk` differs from its own version ("this app was built by Skathi X and this library is Y"),
// and only at start, so a mismatch would otherwise reach an installer unseen.
//
// How it happened (beta.29): bun keeps an unpacked copy of a `file:` tarball under a key made from
// its path, not its content (fetch-skathi.mjs). Another checkout of this repository, at an older
// pin, installed its own tarballs into that same key; this checkout's next `bun install` then
// reinstalled that older copy after fetch-skathi.mjs had already checked the installed version.
//
//   node src-skathi/scripts/skathi-version.mjs installed   # exit 1 unless both installed packages match
//   node src-skathi/scripts/skathi-version.mjs drop        # drop bun's copies and the installed ones
//   node src-skathi/scripts/skathi-version.mjs payload [file.skpk]   # exit 1 unless the payload's sk matches
//
// The version wanted is the `sk-app` crate's in Cargo.lock, at the pinned Skathi commit.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'app');

function wanted() {
  const cargo = readFileSync(join(root, 'Cargo.toml'), 'utf8');
  const pin = /^skathi\s*=\s*\{[^}]*rev\s*=\s*"([0-9a-f]{40})"/m.exec(cargo)?.[1];
  if (!pin) throw new Error('Cargo.toml: no skathi pin');
  const lock = readFileSync(join(root, 'Cargo.lock'), 'utf8');
  for (const block of lock.split('[[package]]')) {
    if (/^name = "sk-app"$/m.test(block) && block.includes(pin)) return /^version = "([^"]+)"$/m.exec(block)[1];
  }
  throw new Error(`Cargo.lock: no sk-app at ${pin.slice(0, 8)} (run cargo metadata or a build first)`);
}

function installed(name) {
  const file = join(app, 'node_modules', '@skathi-native', name, 'package.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).version : 'none';
}

const [cmd, arg] = process.argv.slice(2);
const want = wanted();
if (cmd === 'installed') {
  const bad = ['cli', 'runtime'].map((n) => [n, installed(n)]).filter(([, v]) => v !== want);
  for (const [n, v] of bad) console.error(`skathi version: @skathi-native/${n} ${v} is installed, the Skathi crate is ${want}`);
  if (bad.length) process.exit(1);
  console.log(`skathi version: packages ${want}, as the crate`);
} else if (cmd === 'drop') {
  const cache = execFileSync('bun', ['pm', 'cache'], { cwd: app, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  let n = 0;
  for (const e of existsSync(cache) ? readdirSync(cache) : []) {
    const m = join(cache, e, 'package.json');
    if (!existsSync(m)) continue;
    const { name } = JSON.parse(readFileSync(m, 'utf8'));
    if (name === '@skathi-native/cli' || name === '@skathi-native/runtime') {
      rmSync(join(cache, e), { recursive: true, force: true });
      n++;
    }
  }
  rmSync(join(app, 'node_modules', '@skathi-native'), { recursive: true, force: true });
  console.log(`skathi version: dropped ${n} cached cop${n === 1 ? 'y' : 'ies'} and the installed packages`);
} else if (cmd === 'payload') {
  const file = arg ?? join(app, 'dist', 'release', '.sk', 'app.skpk');
  const have = /"skathi":"([0-9][^"]*)"/.exec(readFileSync(file).toString('latin1'))?.[1] ?? 'none';
  if (have !== want) {
    console.error(`skathi version: ${file} was built by sk ${have}; the Skathi crate is ${want}, so the app would not start`);
    process.exit(1);
  }
  console.log(`skathi version: payload built by sk ${have}, as the crate`);
} else {
  console.error('usage: skathi-version.mjs installed | drop | payload [file]');
  process.exit(2);
}
