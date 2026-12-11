// Version 2's native library sets, published once and fetched by the hash of what decides them: the
// shape of version 1's macos-libs.yml (scripts/macos-libs-key.sh, fetch-macos-libs.sh), for the two
// sets version 2 needs, in one script that runs on both systems.
//
//   node src-skathi/scripts/libs-v2.mjs key   macos|windows        # the set's name
//   node src-skathi/scripts/libs-v2.mjs fetch macos|windows        # download, check, unpack into src-skathi/
//   node src-skathi/scripts/libs-v2.mjs pack  macos|windows DIR    # DIR/<name>.tar.gz and .sha256, to publish
//   node src-skathi/scripts/libs-v2.mjs exists macos|windows       # exit 0 when the set is published,
//                                                                  # 1 when the bucket says it is not (404),
//                                                                  # 2 when nobody could ask (network, 5xx)
//
// macOS: src-skathi/lib and src-skathi/ffmpeg-macos, built by `scripts/build-macos-libs.sh --v2`. The
//   name hashes scripts/build-macos-libs-v2.sh (whole-line comments and blank lines taken out, as
//   version 1's key does: a reworded note must not ask for a forty-minute rebuild) and the patches it
//   applies, mpv's and libplacebo's (verbatim).
// Windows: src-skathi/lib-win (libmpv-2.dll, the FFmpeg DLLs, ffmpeg.exe and the MSVC runtime: what
//   ships beside the executable) and src-skathi/ffmpeg (the FFmpeg SDK the thumbnail decoder is built
//   against), built by scripts/build-windows-libs.ps1 in .github/workflows/windows-libs-v2.yml. The name
//   hashes every input of that build: patches/windows-libmpv.txt (the recipe and its pins), the script,
//   patches/windows/ (the lock and the two meson files the build lays over other sources), and the four
//   patches it applies, each with whole-line comments taken out except the patches.
//
// The sets live beside version 1's in the libs bucket (FP_LIBS_URL, default its public address), under
// names version 1's never take (`v2-…`), so neither version's pruning reaches the other's.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skathi = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(skathi, '..');
const base = (process.env.FP_LIBS_URL || 'https://libs.frameplayer.app').replace(/\/+$/, '');

const stripComments = (text) =>
  text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^\s*#.*$/, ''))
    .filter((l) => l.trim() !== '')
    .join('\n') + '\n';

const SETS = {
  macos: {
    prefix: 'v2-macos-arm64',
    inputs: () => [
      stripComments(readFileSync(join(repo, 'scripts/build-macos-libs-v2.sh'), 'utf8')),
      readFileSync(join(skathi, 'patches/mpv-vulkan-render-api.diff')),
      readFileSync(join(skathi, 'patches/mpv-vtsuperres.diff')),
      readFileSync(join(skathi, 'patches/libplacebo-import-driver-props.diff')),
    ],
    dirs: ['lib', 'ffmpeg-macos'],
    marker: 'lib/libmpv.dylib',
  },
  windows: {
    prefix: 'v2-win-x64',
    inputs: () => [
      stripComments(readFileSync(join(skathi, 'patches/windows-libmpv.txt'), 'utf8')),
      stripComments(readFileSync(join(skathi, 'scripts/build-windows-libs.ps1'), 'utf8')),
      ...['windows/libs.lock', 'windows/ffnvcodec/meson.build', 'windows/vpl/meson.build'].map(
        (f) => `${f}\n${stripComments(readFileSync(join(skathi, 'patches', f), 'utf8'))}`,
      ),
      // Verbatim, as a diff's lines are content; line ends normalised, so a checkout with CRLF
      // computes the same name.
      ...['mpv-d3d11-overlay.diff', 'ffmpeg-meson-amf.diff', 'ffmpeg-meson-libvpl.diff', 'ffmpeg-meson-static-deps.diff'].map((f) =>
        readFileSync(join(skathi, 'patches', f), 'utf8').replace(/\r\n/g, '\n'),
      ),
    ],
    dirs: ['lib-win', 'ffmpeg'],
    marker: 'lib-win/libmpv-2.dll',
  },
};

export function setName(which) {
  const set = SETS[which];
  if (!set) throw new Error(`no set ${which}: macos or windows`);
  const h = createHash('sha256');
  for (const part of set.inputs()) h.update(part);
  return `${set.prefix}-${h.digest('hex').slice(0, 12)}`;
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function tar(args) {
  // Windows' own tar.exe (bsdtar) first: Git Bash's GNU tar reads `C:\…` as a remote host.
  const exe = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(exe, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`tar ${args.join(' ')} failed`);
}

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (attempt >= 3) throw new Error(`${url}: ${e.message}`);
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  }
}

async function fetchSet(which) {
  const set = SETS[which];
  const name = setName(which);
  const stamp = join(skathi, set.dirs[0], '.libs-key');
  // Every directory of the set, not only the one holding the stamp: a checkout whose SDK was deleted
  // would otherwise be told the set is here by the command the build sends it back to.
  const here = existsSync(join(skathi, set.marker)) && set.dirs.every((d) => existsSync(join(skathi, d)));
  if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === name && here) {
    console.log(`libs: ${name} already here`);
    return;
  }
  const archive = await get(`${base}/${name}.tar.gz`);
  if (!archive) {
    throw new Error(
      `${base}/${name}.tar.gz is not published. The name hashes this checkout's recipe, so this checkout ` +
        `changed how the set is built: ${which === 'macos' ? 'release-v2.yml builds and publishes it' : 'windows-libs-v2.yml builds and publishes it once its run for this change is green (docs/v2-beta-release.md, "The libraries")'}.`,
    );
  }
  const sum = await get(`${base}/${name}.tar.gz.sha256`);
  if (!sum) throw new Error(`no ${name}.tar.gz.sha256 beside the archive: refusing to use it`);
  const want = sum.toString('utf8').trim().split(/\s+/)[0].toLowerCase();
  const got = sha256(archive);
  if (want !== got) throw new Error(`checksum mismatch for ${name}.tar.gz: published ${want}, fetched ${got}`);
  for (const d of set.dirs) rmSync(join(skathi, d), { recursive: true, force: true });
  const tmp = join(skathi, `.${name}.tar.gz`);
  writeFileSync(tmp, archive);
  try {
    tar(['-xzf', tmp, '-C', skathi]);
  } finally {
    rmSync(tmp, { force: true });
  }
  if (!existsSync(join(skathi, set.marker))) throw new Error(`${name} has no ${set.marker}`);
  writeFileSync(stamp, name + '\n');
  console.log(`libs: ${name} fetched (${(archive.length / 1048576).toFixed(1)} MB, checksum ok)`);
}

function packSet(which, out) {
  const set = SETS[which];
  const name = setName(which);
  if (!existsSync(join(skathi, set.marker))) throw new Error(`no ${set.marker} to pack`);
  mkdirSync(out, { recursive: true });
  for (const d of set.dirs) rmSync(join(skathi, d, '.libs-key'), { force: true });
  const file = join(out, `${name}.tar.gz`);
  tar(['-czf', file, '-C', skathi, ...set.dirs]);
  writeFileSync(`${file}.sha256`, `${sha256(readFileSync(file))}  ${name}.tar.gz\n`);
  console.log(file);
}

async function main([cmd, which, dir]) {
  if (!SETS[which]) throw new Error('usage: libs-v2.mjs key|fetch|pack|exists macos|windows [DIR]');
  if (cmd === 'key') console.log(setName(which));
  else if (cmd === 'fetch') await fetchSet(which);
  else if (cmd === 'pack') packSet(which, dir || '.');
  else if (cmd === 'exists') {
    // A lookup that failed is not an answer: a caller that skips work on "not published" must be
    // able to tell the two apart, so only a 404 is 1.
    const url = `${base}/${setName(which)}.tar.gz.sha256`;
    for (let attempt = 1; ; attempt++) {
      const r = await fetch(url, { method: 'HEAD' }).catch((e) => e);
      if (r instanceof Response && r.ok) process.exit(0);
      if (r instanceof Response && r.status === 404) process.exit(1);
      if (attempt >= 3) {
        console.error(`libs-v2: ${url}: ${r instanceof Response ? `HTTP ${r.status}` : r.message}`);
        process.exit(2);
      }
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  } else throw new Error(`unknown command ${cmd}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`libs-v2: ${e.message}`);
    process.exit(1);
  });
}
