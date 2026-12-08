// Holds the app's JavaScript half to the Skathi crate it is built against. The host refuses a payload
// whose `sk` differs from its own version ("this app was built by Skathi X and this library is Y"),
// and only at start, so a mismatch would otherwise reach an installer unseen.
//
// It happened once (beta.29), while the packages were packed from a git pin as `file:` tarballs and
// bun reused another checkout's unpacked copy of them. From npm they are keyed by version, so what
// is left to catch is package.json and Cargo.toml naming two versions.
//
//   node src-skathi/scripts/skathi-version.mjs installed   # exit 1 unless both installed packages match
//   node src-skathi/scripts/skathi-version.mjs payload [file.skpk]   # exit 1 unless the payload's sk matches
//
// The version wanted is the `skathi` crate's in Cargo.lock.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'app');

function wanted() {
  // A Windows checkout (core.autocrlf) has CRLF line ends; the pattern is written for LF.
  const lock = readFileSync(join(root, 'Cargo.lock'), 'utf8').replace(/\r\n/g, '\n');
  const version = /\[\[package\]\]\nname = "skathi"\nversion = "([^"]+)"\n/.exec(lock)?.[1];
  if (!version) throw new Error('Cargo.lock: no skathi package');
  return version;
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
} else if (cmd === 'payload') {
  const file = arg ?? join(app, 'dist', 'release', '.sk', 'app.skpk');
  const have = /"skathi":"([0-9][^"]*)"/.exec(readFileSync(file).toString('latin1'))?.[1] ?? 'none';
  if (have !== want) {
    console.error(`skathi version: ${file} was built by sk ${have}; the Skathi crate is ${want}, so the app would not start`);
    process.exit(1);
  }
  console.log(`skathi version: payload built by sk ${have}, as the crate`);
} else {
  console.error('usage: skathi-version.mjs installed | payload [file]');
  process.exit(2);
}
