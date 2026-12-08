// Holds the built payload to the Skathi crate it will run on. The payload records the
// @skathi-native/runtime it was built with (`"runtime":{"version":…,"protocol":…}` in its manifest);
// a payload from another Skathi version than the crate is refused at start ("the app was built with
// @skathi-native/runtime …"), and on macOS a stale bun cache once shipped a 0.8.5 payload against a
// 0.9.0 library that way. Run after `bun run payload`, before the payload is staged or packed:
//
//   node src-skathi/scripts/check-payload.mjs [path/to/app.skpk]
//
// Exits 1 when the payload's runtime version differs from the `skathi` version Cargo.lock holds, or
// from the @skathi-native/runtime installed in app/node_modules.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skpk = process.argv[2] ?? join(root, 'app', 'dist', 'release', '.sk', 'app.skpk');
if (!existsSync(skpk)) {
  console.error(`check-payload: no payload at ${skpk}`);
  process.exit(1);
}

// A Windows checkout (core.autocrlf) has CRLF line ends; the pattern below is written for LF.
const lock = readFileSync(join(root, 'Cargo.lock'), 'utf8').replace(/\r\n/g, '\n');
const crate = /\[\[package\]\]\nname = "skathi"\nversion = "([^"]+)"\n/.exec(lock)?.[1];
if (!crate) throw new Error('Cargo.lock: no skathi package');

// The manifest is stored uncompressed in the pack.
const text = readFileSync(skpk).toString('latin1');
const stamp = /"runtime":\{"version":"([^"]*)","protocol":"([^"]*)"\}/.exec(text);
if (!stamp) {
  console.error(`check-payload: ${skpk} records no runtime version`);
  process.exit(1);
}
const [, version, protocol] = stamp;

const installedPath = join(root, 'app', 'node_modules', '@skathi-native', 'runtime', 'package.json');
const installed = existsSync(installedPath) ? JSON.parse(readFileSync(installedPath, 'utf8')).version : undefined;

let bad = 0;
if (version !== crate) {
  console.error(`check-payload: the payload was built with @skathi-native/runtime ${version}, the skathi crate is ${crate}`);
  bad++;
}
if (installed && installed !== version) {
  console.error(`check-payload: app/node_modules has @skathi-native/runtime ${installed}, the payload records ${version}`);
  bad++;
}
if (bad) {
  console.error('check-payload: rebuild the payload (bun install --frozen-lockfile; bun run payload), with app/package.json naming the version of the skathi crate');
  process.exit(1);
}
console.log(`check-payload: runtime ${version} (protocol ${protocol}) = skathi ${crate}`);
