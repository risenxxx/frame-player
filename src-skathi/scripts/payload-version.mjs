// One version for a build: the number the settings show is the payload's (`app.getVersion()`, the
// `"version"` of the config the payload was built from), and the number a package carries is given
// later, to bundle-macos.sh and to `vpk pack -v`. Only the second used to be a beta's, so every
// beta said "Version 2.0.0". FP_VERSION, set for the payload's build, is now written into the payload,
// and the packaging steps refuse a payload that carries another number.
//
//   node src-skathi/scripts/payload-version.mjs publish            # what `bun run payload` runs after stage.mjs
//   node src-skathi/scripts/payload-version.mjs read [file.skpk]   # prints the payload's version
//   node src-skathi/scripts/payload-version.mjs check VERSION [file.skpk]   # exit 1 unless they are equal
//
// `publish` is `sk publish --payload-only`. With FP_VERSION set it hands sk a copy of sk.config.json
// that differs in `"version"` alone (`--config`, a file under app/.skathi, which git ignores): the
// tracked sk.config.json is read and never written. Unset, the build is the one it always was, and
// the payload carries the config's own version.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'app');
const defaultPayload = join(app, 'dist', 'release', '.sk', 'app.skpk');
/** Relative to `app/`, where sk runs: no drive letter and no space for a Windows shell to split. */
const BUILD_CONFIG = '.skathi/sk.config.build.json';

/**
 * Why `version` cannot be a build's, or null when it can: three numbers, each at most 65535 (sk writes
 * them into a Windows version resource), and an optional prerelease of dot-separated identifiers
 * (`2.0.0-beta.32`). No `v`, no build metadata, no spaces: the same string goes to `vpk pack -v` and
 * into Info.plist, and is compared with what the payload carries character for character.
 */
export function versionProblem(version) {
  if (typeof version !== 'string') return 'not a string';
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(version);
  if (!m) return 'expected MAJOR.MINOR.PATCH with an optional prerelease, as 2.0.0 or 2.0.0-beta.32';
  if ([m[1], m[2], m[3]].some((n) => Number(n) > 0xffff)) return 'each number must be at most 65535';
  if ((m[4] ?? '').split('.').some((id) => /^0\d+$/.test(id))) return 'a numeric prerelease identifier has no leading zero';
  return null;
}

/** sk.config.json's text with another `"version"`, everything else as it was. */
export function configWithVersion(text, version) {
  const config = JSON.parse(text);
  if (typeof config.version !== 'string') throw new Error('sk.config.json has no "version"');
  return `${JSON.stringify({ ...config, version }, null, 2)}\n`;
}

/**
 * The app's version as a payload carries it: `"version"` of `sk/app.json`, which the pack stores
 * uncompressed and which is the one manifest with `"skathi"` right after it. Undefined when the
 * bytes are not a payload's.
 */
export function payloadVersion(bytes) {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('latin1');
  return /"version":"([^"]*)","skathi":"/.exec(text)?.[1];
}

function readPayload(file) {
  if (!existsSync(file)) fail(`no payload at ${file}`);
  const version = payloadVersion(readFileSync(file));
  if (version === undefined) fail(`${file} records no app version`);
  return version;
}

function fail(message) {
  console.error(`payload-version: ${message}`);
  process.exit(1);
}

function publish() {
  const own = JSON.parse(readFileSync(join(app, 'sk.config.json'), 'utf8')).version;
  const asked = (process.env.FP_VERSION ?? '').trim();
  const args = ['run', 'sk', 'publish', '--payload-only'];
  const built = join(app, BUILD_CONFIG);
  if (asked) {
    const problem = versionProblem(asked);
    if (problem) fail(`FP_VERSION=${JSON.stringify(process.env.FP_VERSION)} is not a version: ${problem}`);
    mkdirSync(dirname(built), { recursive: true });
    writeFileSync(built, configWithVersion(readFileSync(join(app, 'sk.config.json'), 'utf8'), asked));
    args.push('--config', BUILD_CONFIG);
  }
  const want = asked || own;
  let status;
  try {
    // bun is a .cmd shim on some Windows installs, which only a shell starts.
    status = spawnSync('bun', args, { cwd: app, stdio: 'inherit', shell: process.platform === 'win32' }).status;
  } finally {
    rmSync(built, { force: true });
  }
  if (status !== 0) process.exit(status ?? 1);
  const have = readPayload(defaultPayload);
  if (have !== want) fail(`the payload carries version ${have}, the build asked for ${want}`);
  console.log(`payload-version: the payload is version ${have}${asked ? ' (FP_VERSION)' : ' (sk.config.json; set FP_VERSION for a beta)'}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'publish') {
    publish();
  } else if (cmd === 'read') {
    console.log(readPayload(a ?? defaultPayload));
  } else if (cmd === 'check' && a) {
    const problem = versionProblem(a);
    if (problem) fail(`${JSON.stringify(a)} is not a version: ${problem}`);
    const file = b ?? defaultPayload;
    const have = readPayload(file);
    if (have !== a) {
      console.error(`payload-version: ${file} carries version ${have}, and this package is to be ${a}.`);
      console.error(`  The settings would show ${have}. Rebuild the payload with the package's number, then package again:`);
      console.error(`    FP_VERSION=${a} src-skathi/scripts/build-macos.sh payload     (Windows: build-windows.sh payload)`);
      process.exit(1);
    }
    console.log(`payload-version: payload ${have}, as the package`);
  } else {
    console.error('usage: payload-version.mjs publish | read [file.skpk] | check VERSION [file.skpk]');
    process.exit(2);
  }
}
