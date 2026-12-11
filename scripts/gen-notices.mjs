#!/usr/bin/env node
// Renders THIRD-PARTY-NOTICES.md — the attribution and license texts that ship
// inside the application.
//
//   node scripts/gen-notices.mjs            # write the file
//   node scripts/gen-notices.mjs --check    # fail if the committed file is stale
//   node scripts/gen-notices.mjs --refresh  # re-read cargo/npm first, then write
//
// **This is not paperwork.** The player links libmpv, FFmpeg, libplacebo and
// friends dynamically, all of them LGPL-2.1, and every one of those wants a
// prominent notice naming it, a copy of its license and a route to its source.
// Until this file existed the bundle carried none of the three. Frame Player's
// own GPL-3.0 asks for the same of itself, which is why its LICENSE is embedded
// here as well rather than only sitting beside the executable: the dialog that
// shows this file is then the one place that answers every license question.
//
// Rendering reads only committed inputs — the manifest, the texts, the two
// dependency snapshots and the patches — so `--check` runs anywhere, including
// the Node-only CI job. Talking to cargo and npm is `--refresh`, which a human
// runs.
//
// The one thing rendering *does* look at, when it happens to be present, is the
// macOS library set on disk: every dylib there must be covered by the manifest.
// That is the check that makes this file follow the build instead of drifting
// away from it, and it is why `libs` exists in the manifest at all.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'licenses');
const OUT = join(root, 'THIRD-PARTY-NOTICES.md');

/**
 * Every read is normalised to LF, and that is load-bearing rather than tidy.
 *
 * This file is rendered and then compared against the committed copy, so the
 * render has to be byte-identical on every machine — and without this it is not.
 * One upstream text (libopenmpt's) ships with CRLF; git normalised it to LF in
 * the blob while leaving the working copy alone, so the generator embedded CRLF
 * on the machine that fetched it. The Windows runner then checked *everything*
 * out as CRLF, the joins below stayed LF, and `--check` failed there and only
 * there. Normalising on read makes the output depend on the content and not on
 * anybody's `core.autocrlf`; `.gitattributes` keeps the working copies honest.
 */
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const readJson = (p) => JSON.parse(read(p));

/**
 * Whether a shipped file is the library the manifest calls `name`.
 *
 * Matching is by declared name plus a version suffix, never by stripping digits
 * off the file: the digits in `libX11`, `liblcms2`, `libpng16` and `libpcre2-8`
 * belong to the name, and no regular expression can tell them from the `.6` in
 * `libX11.6.dylib`. Guessing the stem reported three covered libraries as
 * missing on the first run — a gate crying wolf is worse than none, because the
 * fix is to weaken it.
 */
function matches(file, name) {
  const rest = file.slice(name.length);
  return file.startsWith(name) && /^(\.\d+(\.\d+)*)?\.(dylib|dll)$/i.test(rest);
}

/**
 * Every dylib we ship must be named by the manifest. A dependency that appears
 * in the build and not here is the failure this whole file exists to prevent,
 * and it is silent by nature: nothing about an extra dylib announces that it
 * arrived with a license attached.
 */
function verifyClosure(projects) {
  // Version 1's set, and version 2's (`build-macos-libs.sh --v2`), whichever
  // are on disk: both ship under these notices.
  const libDirs = [join(root, 'src-tauri', 'lib'), join(root, 'src-skathi', 'lib')].filter((d) =>
    existsSync(d),
  );
  if (!libDirs.length) return null;

  const names = projects.flatMap((p) => p.libs);

  const files = [
    ...new Set(libDirs.flatMap((d) => readdirSync(d).filter((f) => /\.(dylib|dll)$/i.test(f)))),
  ];
  const missing = files.filter((f) => !names.some((n) => matches(f, n)));
  if (missing.length) {
    console.error(`\nlicenses/manifest.json does not cover ${missing.length} shipped librar${
      missing.length === 1 ? 'y' : 'ies'
    }:\n`);
    for (const f of missing) console.error(`  ${f}`);
    console.error(
      '\nAdd an entry for each, with the license of the artifact as built — not\n' +
        "necessarily the project's headline license. See the manifest's own comment.\n",
    );
    process.exit(1);
  }
  return files.length;
}

/**
 * Every patch in `patches/` must be described by the manifest, and every patch
 * the manifest describes must be there.
 *
 * The notices said that every component is unmodified upstream code, and that
 * stopped being true the day libmpv was first built with a patch of our own.
 * Nothing noticed, because the sentence was a string in this file and the patch
 * was a file in another directory. The LGPL lets a library be modified and asks
 * that the modification be stated, so the statement is rendered from the
 * directory: a patch added without a description fails the gate rather than
 * shipping under a sentence that denies it.
 *
 * Unlike the closure check this one always runs — the patches are committed,
 * so there is no machine on which they are absent.
 */
function verifyPatches(projects) {
  const patchDir = join(root, 'patches');
  const onDisk = existsSync(patchDir)
    ? readdirSync(patchDir).filter((f) => f.endsWith('.patch'))
    : [];
  const described = projects.flatMap((p) => (p.patches?.list ?? []).map((x) => x.file));

  const undescribed = onDisk.filter((f) => !described.includes(f));
  const absent = described.filter((f) => !onDisk.includes(f));
  const twice = described.filter((f, i) => described.indexOf(f) !== i);
  if (undescribed.length || absent.length || twice.length) {
    console.error('\nlicenses/manifest.json and patches/ disagree:\n');
    for (const f of undescribed) console.error(`  ${f} — in patches/, described nowhere`);
    for (const f of absent) console.error(`  ${f} — described, not in patches/`);
    for (const f of twice) console.error(`  ${f} — described more than once`);
    console.error(
      '\nA patch is a change to somebody else\'s code, and the notices have to say so.\n' +
        'Describe each one under `patches.list` of the project it changes, and take\n' +
        'the entry out again when the patch goes.\n',
    );
    process.exit(1);
  }
  return onDisk.length;
}

/**
 * The application's own license, as its two manifests declare it.
 *
 * The notices state it in prose and embed LICENSE, but the declared field is
 * what tools read — and package.json said MIT while Cargo.toml, LICENSE and
 * the README said GPL-3.0, because nothing compared them. The two are the same
 * claim made twice, so they are held to each other here.
 */
function verifyOwnLicense() {
  const npm = readJson(join(root, 'package.json')).license;
  const cargo = read(join(root, 'src-tauri', 'Cargo.toml')).match(/^license = "([^"]+)"/m)?.[1];
  if (!npm || npm !== cargo) {
    console.error(
      `\npackage.json declares license ${JSON.stringify(npm)}, ` +
        `src-tauri/Cargo.toml declares ${JSON.stringify(cargo)}.\n` +
        'They are the same application; make them say the same thing.\n',
    );
    process.exit(1);
  }
  return npm;
}

/** The files a patch changes, in the order it changes them. */
function patchedFiles(file) {
  const files = [];
  for (const line of read(join(root, 'patches', file)).split('\n')) {
    const m = /^\+\+\+ b\/(\S+)/.exec(line);
    if (m && !files.includes(m[1])) files.push(m[1]);
  }
  if (!files.length) {
    console.error(`patches/${file} names no file it changes — is it a patch?`);
    process.exit(1);
  }
  return files;
}

function refresh() {
  console.log('==> cargo metadata');
  const meta = JSON.parse(
    execFileSync(
      'cargo',
      ['metadata', '--format-version', '1', '--filter-platform', process.env.FP_TARGET ?? hostTarget()],
      { cwd: join(root, 'src-tauri'), encoding: 'utf8', maxBuffer: 1 << 28 },
    ),
  );
  const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  // Normal and build dependencies only: a dev-dependency is a test's, and never
  // reaches a user's machine.
  const seen = new Set();
  const stack = [meta.resolve.root];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of nodes.get(id)?.deps ?? []) {
      if (d.dep_kinds.some((k) => k.kind === null || k.kind === 'build')) stack.push(d.pkg);
    }
  }
  seen.delete(meta.resolve.root);

  const crates = [...seen]
    .map((id) => pkgs.get(id))
    .map((p) => ({ name: p.name, version: p.version, license: p.license ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

  const unlicensed = crates.filter((c) => !c.license);
  if (unlicensed.length) {
    console.error(`crates with no license field: ${unlicensed.map((c) => c.name).join(', ')}`);
    process.exit(1);
  }
  writeFileSync(join(dir, 'rust-crates.json'), `${JSON.stringify(crates, null, 2)}\n`);
  console.log(`    ${crates.length} crates`);

  console.log('==> npm');
  // Runtime dependencies only, plus Svelte: everything else in package.json is a
  // build tool, but Svelte's runtime is compiled into the shipped bundle.
  const pkg = readJson(join(root, 'package.json'));
  const wanted = new Set([...Object.keys(pkg.dependencies ?? {}), 'svelte']);
  const js = [...wanted]
    .map((name) => {
      const p = join(root, 'node_modules', name, 'package.json');
      if (!existsSync(p)) {
        console.error(`node_modules/${name} is not installed — run bun install first`);
        process.exit(1);
      }
      const m = readJson(p);
      return { name, version: m.version, license: m.license ?? null };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync(join(dir, 'js-deps.json'), `${JSON.stringify(js, null, 2)}\n`);
  console.log(`    ${js.length} packages`);
}

function hostTarget() {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  return process.platform === 'darwin' ? `${arch}-apple-darwin` : `${arch}-pc-windows-msvc`;
}

/** SPDX ids appearing in an expression like "MIT OR Apache-2.0 WITH LLVM-exception". */
function spdxIds(expr) {
  return expr
    .split(/\s+(?:OR|AND|WITH)\s+|\//)
    .map((t) => t.trim().replace(/^\(|\)$/g, ''))
    .filter(Boolean);
}

function render() {
  const manifest = readJson(join(dir, 'manifest.json'));
  const projects = manifest.projects;
  const crates = readJson(join(dir, 'rust-crates.json'));
  const js = readJson(join(dir, 'js-deps.json'));

  const count = verifyClosure(projects);
  if (count !== null) console.log(`closure: ${count} shipped libraries, all covered`);
  const patchCount = verifyPatches(projects);
  console.log(`patches: ${patchCount}, all described`);
  console.log(`own license: ${verifyOwnLicense()}`);
  const patched = projects.filter((p) => p.patches?.list?.length);

  const text = (name) => {
    const p = join(dir, 'text', `${name}.txt`);
    if (!existsSync(p)) {
      console.error(`licenses/text/${name}.txt is missing`);
      process.exit(1);
    }
    return read(p).replace(/\s+$/, '');
  };

  const out = [];
  const w = (s = '') => out.push(s);

  w('# Third-party notices');
  w();
  w('Frame Player is free software under the GNU General Public License, version');
  w('3 or later — its own license text is at the end of this file. What follows');
  w('first is every third-party component the application ships, the license each');
  w('is used under, and those licenses in full.');
  w();
  w('Several of these libraries — mpv, FFmpeg, libplacebo, GLib, FriBidi, Graphite2,');
  w('libbluray, VapourSynth and the gettext runtime — are covered by the GNU Lesser');
  w('General Public License, which is compatible with the GPL this application uses.');
  w('They are **separate shared libraries**, loaded at run time rather than linked');
  w('into the executable, so you may replace any of them with your own build: they');
  w('live in `lib/` beside the application (inside `Contents/Resources/lib` on');
  w('macOS), and the application loads whatever is there.');
  w();
  // The first sentence is conditional rather than reworded once, so that it goes
  // back to the unqualified claim by itself the day the last patch is deleted.
  w(
    patched.length
      ? `**Source code.** Every component below is unmodified upstream code except ${patched
          .map((p) => p.name)
          .join(', ')}, and the`
      : '**Source code.** Every component below is unmodified upstream code, and the',
  );
  w('"Source" link for each goes to the project that publishes it. The scripts that');
  w('fetch and build them are part of Frame Player\'s own repository —');
  w('`scripts/build-macos-libs.sh` and `scripts/fetch-libs.ps1` — and record the exact');
  w('versions and configure flags used.');
  w();
  for (const p of patched) {
    w(`**Modifications to ${p.name}.** ${p.name} is built from its upstream release with the`);
    w('changes below applied, in this order. They are published as patches in the');
    w('`patches/` directory of Frame Player\'s repository,');
    w('<https://github.com/frameplayer/frame-player>, and the build script applies every');
    w(`patch found there. ${p.patches.applies}`);
    w();
    // In the order the build applies them: the shell's sort of the same names.
    const list = [...p.patches.list].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    for (const x of list) {
      w(`- \`${x.file}\`, changed ${x.date}. ${x.summary} Files changed: ${patchedFiles(x.file)
        .map((f) => `\`${f}\``)
        .join(', ')}.`);
    }
    w();
  }
  w('No component is licensed under the GNU General Public License. FFmpeg and mpv');
  w('are built with `--disable-gpl` and `-Dgpl=false` respectively, and');
  w('`scripts/check-macos-licenses.sh` refuses to publish a library set in which a');
  w('GPL-only component appears.');
  w();
  w('---');
  w();
  w('## Contents');
  w();
  w(`- [Native libraries](#native-libraries) (${projects.length})`);
  w(`- [Rust crates](#rust-crates) (${crates.length})`);
  w(`- [JavaScript packages](#javascript-packages) (${js.length})`);
  w('- [Online services](#online-services)');
  w('- [License texts](#license-texts)');
  w("- [Frame Player's own license](#frame-players-own-license)");
  w();
  w('---');
  w();
  w('## Native libraries');
  w();
  w('| Component | License | Source |');
  w('|---|---|---|');
  for (const p of projects) {
    const plat = p.platforms?.length === 1 ? ` (${p.platforms[0]} only)` : '';
    w(`| ${p.name}${plat} | ${p.license} | [${p.source.replace(/^https?:\/\//, '')}](${p.source}) |`);
  }
  w();
  const noted = projects.filter((p) => p.note);
  if (noted.length) {
    w('Notes on individual components:');
    w();
    for (const p of noted) w(`- **${p.name}** — ${p.note}`);
    w();
  }
  w('---');
  w();
  w('## Rust crates');
  w();
  w('Compiled into the application executable. Development and test dependencies are');
  w('not listed: they do not reach a user\'s machine.');
  w();
  w('| Crate | Version | License |');
  w('|---|---|---|');
  for (const c of crates) w(`| ${c.name} | ${c.version} | ${c.license} |`);
  w();
  w('---');
  w();
  w('## JavaScript packages');
  w();
  w('| Package | Version | License |');
  w('|---|---|---|');
  for (const p of js) w(`| ${p.name} | ${p.version} | ${p.license} |`);
  w();
  w('---');
  w();
  // Not a bundled component, and here for a different reason from everything
  // above: these are services the player *talks to*, and one of them requires
  // this notice by contract. The TMDB API terms (§3) ask for the sentence
  // verbatim and specifically "within your application's About or Credits
  // type section" — this document, reachable from the settings footer, is that
  // section. It is also shown in the catalog panel itself, where the data
  // appears; the terms want it in the credits regardless.
  //
  // **The sentence is reproduced exactly and never translated.** A translation
  // is a different sentence, and this one is quoted rather than described.
  w('## Online services');
  w();
  w('These are not bundled with the player. They are services it can be asked to');
  w('contact, listed here because their terms ask for it or because knowing what');
  w('the player can talk to belongs in the same place as what it is built from.');
  w();
  w('### The Movie Database (TMDB)');
  w();
  w('Film and series metadata for the catalog, reached through a caching proxy so');
  w('the player itself carries no API key.');
  w();
  w('> This product uses TMDB and the TMDB APIs but is not endorsed, certified, or');
  w('> otherwise approved by TMDB.');
  w();
  w('### OpenSubtitles');
  w();
  w('Subtitle search and download, when asked for.');
  w();
  w('### Torrent indexers');
  w();
  w('A JacRed/Torznab-compatible service supplies the catalog\'s release lists. Its');
  w('address is a setting and no particular operator is endorsed.');
  w();
  w('---');
  w();
  w('## License texts');
  w();
  w('Each native component below is followed by the license text as that project');
  w('publishes it, including its own copyright notices.');
  w();
  for (const p of projects) {
    w(`### ${p.name}`);
    w();
    w(`${p.license} — <${p.url}>`);
    w();
    w('```');
    w(text(p.text));
    w('```');
    w();
  }

  // One canonical text per SPDX id used by the Rust and JavaScript dependencies.
  // Those ecosystems declare a license rather than carrying a distinct text per
  // package, and reproducing four hundred near-identical MIT files would bury the
  // parts of this document a reader might actually need.
  const ids = new Set();
  for (const c of [...crates, ...js]) for (const id of spdxIds(c.license)) ids.add(id);
  w('### Rust and JavaScript dependencies');
  w();
  w('The packages listed above declare the licenses below. Texts are the canonical');
  w('SPDX ones; copyright is held by each package\'s own authors, as recorded in that');
  w('package\'s repository.');
  w();
  for (const id of [...ids].sort()) {
    const p = join(dir, 'spdx', `${id}.txt`);
    if (!existsSync(p)) {
      console.error(`licenses/spdx/${id}.txt is missing — a dependency declares it`);
      process.exit(1);
    }
    w(`#### ${id}`);
    w();
    w('```');
    w(read(p).replace(/\s+$/, ''));
    w('```');
    w();
  }

  w('---');
  w();
  const ownStart = out.length;
  w("## Frame Player's own license");
  w();
  w('Copyright (C) 2026 Evgenii Zakharov');
  w();
  w('This program is free software: you can redistribute it and/or modify it under');
  w('the terms of the GNU General Public License as published by the Free Software');
  w('Foundation, either version 3 of the License, or (at your option) any later');
  w('version. It is distributed in the hope that it will be useful, but WITHOUT ANY');
  w('WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A');
  w('PARTICULAR PURPOSE. See the license below for details.');
  w();
  w('Source code: <https://github.com/frameplayer/frame-player>');
  w();
  w('```');
  // Read from LICENSE rather than restated, so the two cannot disagree: editing
  // one without the other leaves the committed notices stale and the gate fires.
  w(read(join(root, 'LICENSE')).replace(/\s+$/, ''));
  w('```');
  w();
  render.ownSection = out.slice(ownStart).join('\n');

  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// ---------------------------------------------------------------------------
// Version 2 (src-skathi/): its own notices, src-skathi/THIRD-PARTY-NOTICES.md,
// which src-skathi/scripts/stage.mjs ships in place of the file above. Version
// 2 is a different program to license: other crates (Skathi, Velopack, the
// Metal and Vulkan bindings), its own JavaScript bundle, a libmpv built from a
// pull request with patches of ours, glslang, and on Windows one statically
// linked libmpv-2.dll. Version 1's notices are untouched by any of it.
//
// The inputs are licenses/v2.json (what ships besides crates and packages,
// and the modifications), licenses/v2-rust-crates.json and
// licenses/v2-js-deps.json (snapshots, `--refresh-v2`), and the texts in
// licenses/. When src-skathi/lib is present its dylibs must all be covered, as
// version 1's are.

const OUT_V2 = join(root, 'src-skathi', 'THIRD-PARTY-NOTICES.md');

function refreshV2() {
  console.log('==> cargo metadata (src-skathi, macOS and Windows)');
  const byKey = new Map();
  for (const target of ['aarch64-apple-darwin', 'x86_64-pc-windows-msvc']) {
    const meta = JSON.parse(
      execFileSync('cargo', ['metadata', '--format-version', '1', '--filter-platform', target], {
        cwd: join(root, 'src-skathi'),
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      }),
    );
    const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
    const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
    const seen = new Set();
    const stack = [meta.resolve.root];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const d of nodes.get(id)?.deps ?? []) {
        // `--filter-platform` drops a dependency that is not this platform's, but not one that is
        // also a test dependency everywhere: that one stays listed, with the other platform's
        // `target` on its runtime kind. The simple forms are read here; anything else counts.
        const here = (t) =>
          t === null ||
          (/^cfg\((windows|target_os = "windows")\)$/.test(t)
            ? !target.includes('apple')
            : /^cfg\((unix|target_os = "macos")\)$/.test(t)
              ? target.includes('apple')
              : true);
        if (d.dep_kinds.some((k) => (k.kind === null || k.kind === 'build') && here(k.target))) stack.push(d.pkg);
      }
    }
    seen.delete(meta.resolve.root);
    for (const id of seen) {
      const p = pkgs.get(id);
      // A path crate is this repository's own code, except the ones under
      // `vendor/`: those are upstream's (librqbit), patched, and listed as such.
      const vendored = p.source === null && p.manifest_path.startsWith(join(root, 'vendor') + sep);
      if (p.source === null && !vendored) continue;
      const key = `${p.name}@${p.version}`;
      const plat = target.includes('apple') ? 'macOS' : 'Windows';
      const prev = byKey.get(key);
      if (prev) {
        if (!prev.platforms.includes(plat)) prev.platforms.push(plat);
        continue;
      }
      byKey.set(key, {
        name: p.name,
        version: p.version,
        license: p.license ?? null,
        repository: p.repository ?? null,
        platforms: [plat],
        ...(vendored ? { modified: `vendor/${p.name}` } : {}),
      });
    }
  }
  const crates = [...byKey.values()]
    .map((c) => ({ ...c, platforms: c.platforms.length === 2 ? undefined : c.platforms[0] }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const unlicensed = crates.filter((c) => !c.license);
  if (unlicensed.length) {
    console.error(`crates with no license field: ${unlicensed.map((c) => c.name).join(', ')}`);
    process.exit(1);
  }
  writeFileSync(join(dir, 'v2-rust-crates.json'), `${JSON.stringify(crates, null, 2)}\n`);
  console.log(`    ${crates.length} crates`);

  console.log('==> npm (src-skathi/app)');
  // What the payload bundles: the app's runtime dependencies (Skathi's runtime,
  // Svelte). The CLI is a build tool.
  const app = join(root, 'src-skathi', 'app');
  const pkg = readJson(join(app, 'package.json'));
  const js = Object.keys(pkg.dependencies ?? {})
    .map((name) => {
      const p = join(app, 'node_modules', name, 'package.json');
      if (!existsSync(p)) {
        console.error(`src-skathi/app/node_modules/${name} is not installed — run bun install there first`);
        process.exit(1);
      }
      const m = readJson(p);
      const repo = typeof m.repository === 'string' ? m.repository : (m.repository?.url ?? null);
      return { name, version: m.version, license: m.license ?? null, repository: repo };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync(join(dir, 'v2-js-deps.json'), `${JSON.stringify(js, null, 2)}\n`);
  console.log(`    ${js.length} packages`);
}

function renderV2() {
  const v1 = new Map(readJson(join(dir, 'manifest.json')).projects.map((p) => [p.id, p]));
  const spec = readJson(join(dir, 'v2.json'));
  const projects = spec.projects.map((e) => {
    if (!e.from) return e;
    const base = v1.get(e.from);
    if (!base) {
      console.error(`licenses/v2.json: no project "${e.from}" in manifest.json`);
      process.exit(1);
    }
    const { from, ...over } = e;
    const merged = { ...base, ...over };
    if (!('platforms' in over)) delete merged.platforms;
    if (base.platforms && !('platforms' in over)) merged.platforms = base.platforms;
    return merged;
  });
  const elect = spec.elections ?? {};
  const crates = readJson(join(dir, 'v2-rust-crates.json')).map((c) =>
    elect[c.name] ? { ...c, license: elect[c.name], offered: c.license } : c,
  );
  const js = readJson(join(dir, 'v2-js-deps.json'));

  // The macOS set on disk, when there is one.
  const libDir = join(root, 'src-skathi', 'lib');
  if (existsSync(libDir)) {
    const names = projects.flatMap((p) => p.libs ?? []);
    const files = readdirSync(libDir).filter((f) => /\.(dylib|dll)$/i.test(f));
    const missing = files.filter((f) => !names.some((n) => matches(f, n)));
    if (missing.length) {
      console.error(`\nlicenses/v2.json does not cover ${missing.length} file(s) in src-skathi/lib:\n`);
      for (const f of missing) console.error(`  ${f}`);
      process.exit(1);
    }
    console.log(`v2 closure: ${files.length} shipped libraries, all covered`);
  }
  // Every patch described, every description a patch.
  const patchDir = join(root, 'src-skathi', 'patches');
  const onDisk = readdirSync(patchDir).filter((f) => /\.(diff|patch)$/.test(f));
  const described = spec.patches.map((x) => x.file);
  const off = [
    ...onDisk.filter((f) => !described.includes(f)).map((f) => `${f} — in src-skathi/patches/, described nowhere`),
    ...described.filter((f) => !onDisk.includes(f)).map((f) => `${f} — described, not in src-skathi/patches/`),
  ];
  if (off.length) {
    console.error(`\nlicenses/v2.json and src-skathi/patches/ disagree:\n\n  ${off.join('\n  ')}\n`);
    process.exit(1);
  }
  console.log(`v2 patches: ${onDisk.length}, all described`);
  const filesOf = (file) => {
    const files = [];
    for (const line of read(join(patchDir, file)).split('\n')) {
      const m = /^\+\+\+ b\/(\S+)/.exec(line);
      if (m && !files.includes(m[1])) files.push(m[1]);
    }
    return files;
  };

  const text = (name) => {
    const p = join(dir, 'text', `${name}.txt`);
    if (!existsSync(p)) {
      console.error(`licenses/text/${name}.txt is missing`);
      process.exit(1);
    }
    return read(p).replace(/\s+$/, '');
  };
  const mpl = [...crates, ...js].filter((c) => spdxIds(c.license).some((id) => id.startsWith('MPL-')));

  const out = [];
  const w = (s = '') => out.push(s);
  w('# Third-party notices — Frame Player version 2');
  w();
  w('Frame Player is free software under the GNU General Public License, version');
  w('3 or later — its own license text is at the end of this file. This is the');
  w('notice for version 2 (the interface on Skathi): every third-party component it');
  w('ships, the license each is used under, and those licenses in full.');
  w();
  w('mpv, FFmpeg, libplacebo, GNU FriBidi and the libraries linked into them are');
  w('covered by the GNU Lesser General Public License, which is compatible with the');
  w('GPL this application uses. On macOS they are **separate shared libraries** in');
  w('`Contents/Frameworks`, loaded at run time rather than linked into the');
  w('executable, so you may replace any of them with your own build. On Windows see');
  w('[Windows](#windows) below.');
  w();
  w('**Source code.** Every component below is unmodified upstream code except mpv');
  w('and libplacebo, whose changes are listed next, and the build files of FFmpeg,');
  w('nv-codec-headers, libvpl and shaderc on Windows, also listed. The "Source" link');
  w("for each goes to the project that publishes it. In Frame Player's repository,");
  w('<https://github.com/frameplayer/frame-player>, `scripts/build-macos-libs.sh --v2`');
  w('fetches and builds the macOS set and records the exact versions, checksums and');
  w('configure flags, and `src-skathi/scripts/build-windows-libs.ps1` builds the');
  w('Windows set from the sources `src-skathi/patches/windows-libmpv.txt` and');
  w('`src-skathi/patches/windows/libs.lock` pin.');
  w();
  w('**Modifications to mpv, libplacebo and the build of FFmpeg.** mpv is built from');
  w('the head of its pull request #18845 with patches of ours, and libplacebo on macOS');
  w('with one; on Windows the meson build of FFmpeg is given three changes to its build');
  w('file. All of them are published in `src-skathi/patches/` of the repository:');
  w();
  for (const x of spec.patches) {
    w(`- \`${x.file}\` (${x.platform}), against ${x.base}; ${x.build}. ${x.summary} Files changed: ${filesOf(x.file)
      .map((f) => `\`${f}\``)
      .join(', ')}.`);
  }
  w();
  for (const e of spec.buildEdits) {
    w(`**Modifications to ${e.project}.** \`${e.file}\`, by \`${e.build}\`: ${e.summary}`);
    w();
  }
  w('**Which version of the LGPL.** Version 2.1 or later, on both systems: FFmpeg is');
  w('built without `--enable-version3` on macOS and with its `version3` option');
  w('disabled on Windows. The text is under "License texts".');
  w();
  w('**GPL.** FFmpeg and mpv are built with their GPL parts off (`--disable-gpl`,');
  w('`-Dgpl=false`), and no component is licensed under the GNU General Public');
  w('License alone. One file of glslang (macOS) is: the parser Bison generated, under');
  w('`GPL-3.0-or-later WITH Bison-exception-2.2`. The exception lets that file be');
  w('distributed under any terms as part of a larger work that is not a parser');
  w('generator, so it places no GPL obligation on what links it.');
  w();
  w('**Frame Player\'s own assets.** The backdrop and the music of the first-run setup');
  w('(`shaders/onboarding-sun.glsl`, `shaders/onboarding-ambience.ogg`) are original');
  w('works of the Frame Player project, made for it and carrying nobody else\'s');
  w('material: the picture is drawn by the shader, the music was synthesised by a');
  w('program written for the purpose, from no recording and no sample. Both are');
  w('under the application\'s own license.');
  w();
  w('---');
  w();
  w('## Contents');
  w();
  w(`- [Native components](#native-components) (${projects.length})`);
  w('- [Windows](#windows)');
  w(`- [Rust crates](#rust-crates) (${crates.length})`);
  w(`- [JavaScript packages](#javascript-packages) (${js.length})`);
  w('- [Source of the MPL-2.0 components](#source-of-the-mpl-20-components)');
  w('- [License texts](#license-texts)');
  w("- [Frame Player's own license](#frame-players-own-license)");
  w();
  w('---');
  w();
  w('## Native components');
  w();
  w('| Component | License | Source |');
  w('|---|---|---|');
  for (const p of projects) {
    const plat = p.platforms?.length === 1 ? ` (${p.platforms[0] === 'macos' ? 'macOS' : 'Windows'} only)` : '';
    w(`| ${p.name}${plat} | ${p.license} | [${p.source.replace(/^https?:\/\//, '')}](${p.source}) |`);
  }
  w();
  w('Notes on individual components:');
  w();
  for (const p of projects.filter((p) => p.note)) w(`- **${p.name}** — ${p.note}`);
  w();
  w('---');
  w();
  w('## Windows');
  w();
  for (const para of spec.windows) {
    w(para);
    w();
  }
  w('---');
  w();
  w('## Rust crates');
  w();
  w('Compiled into the application executable, on both systems unless the table says');
  w("otherwise. Development and test dependencies are not listed: they do not reach a");
  w("user's machine.");
  if (crates.some((c) => c.modified)) {
    w('A crate marked "modified" is upstream\'s code with changes of ours, published in');
    w("that folder of Frame Player's repository; its `README.md` (`vendor/README.md`)");
    w('lists every change and why it was made.');
  }
  w();
  w('| Crate | Version | License |');
  w('|---|---|---|');
  for (const c of crates) {
    const lic = c.offered ? `${c.license} (chosen from ${c.offered})` : c.license;
    const changed = c.modified ? `, modified: \`${c.modified}\`` : '';
    w(`| ${c.name}${c.platforms ? ` (${c.platforms} only)` : ''} | ${c.version} | ${lic}${changed} |`);
  }
  w();
  w('---');
  w();
  w('## JavaScript packages');
  w();
  w('Bundled into the interface (`app.skpk`).');
  w();
  w('| Package | Version | License |');
  w('|---|---|---|');
  for (const p of js) w(`| ${p.name} | ${p.version} | ${p.license} |`);
  w();
  w('---');
  w();
  w('## Source of the MPL-2.0 components');
  w();
  w('These components are covered by the Mozilla Public License 2.0 and are used');
  w('unmodified. Their Source Code Form is available from the repositories below, and');
  w('for the crates also from crates.io at the version listed above.');
  w();
  for (const c of mpl) w(`- ${c.name} ${c.version} — ${c.repository ? `<${c.repository.replace(/^git\+/, '').replace(/\.git$/, '')}>` : `<https://crates.io/crates/${c.name}/${c.version}>`}`);
  w();
  w('---');
  w();
  w('## License texts');
  w();
  for (const p of projects) {
    w(`### ${p.name}`);
    w();
    w(`${p.license} — <${p.url}>`);
    w();
    w('```');
    w(text(p.text));
    w('```');
    w();
  }
  const ids = new Set();
  for (const c of [...crates, ...js]) for (const id of spdxIds(c.license)) ids.add(id);
  w('### Rust and JavaScript dependencies');
  w();
  w('The packages listed above declare the licenses below. Texts are the canonical');
  w("SPDX ones; copyright is held by each package's own authors, as recorded in that");
  w("package's repository.");
  w();
  for (const id of [...ids].sort()) {
    const p = join(dir, 'spdx', `${id}.txt`);
    if (!existsSync(p)) {
      console.error(`licenses/spdx/${id}.txt is missing — a version 2 dependency declares it`);
      process.exit(1);
    }
    w(`#### ${id}`);
    w();
    w('```');
    w(read(p).replace(/\s+$/, ''));
    w('```');
    w();
  }
  w('---');
  w();
  // The same section as version 1's, from the same LICENSE.
  const own = render.ownSection;
  w(own);
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

const argv = process.argv.slice(2);
if (argv.includes('--refresh')) refresh();
if (argv.includes('--refresh-v2')) refreshV2();

const rendered = render();
const renderedV2 = renderV2();
const digest = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

if (argv.includes('--check')) {
  let stale = false;
  for (const [file, want, name] of [
    [OUT, rendered, 'THIRD-PARTY-NOTICES.md'],
    [OUT_V2, renderedV2, 'src-skathi/THIRD-PARTY-NOTICES.md'],
  ]) {
    const current = existsSync(file) ? read(file) : '';
    if (current !== want) {
      console.error(`\n${name} is stale (committed ${digest(current)}, rendered ${digest(want)}).\nRun: bun run notices\n`);
      stale = true;
    }
  }
  if (stale) process.exit(1);
  console.log(`notices: up to date (${digest(rendered)}; version 2 ${digest(renderedV2)})`);
} else {
  writeFileSync(OUT, rendered);
  writeFileSync(OUT_V2, renderedV2);
  console.log(`wrote THIRD-PARTY-NOTICES.md (${rendered.length.toLocaleString('en-US')} bytes)`);
  console.log(`wrote src-skathi/THIRD-PARTY-NOTICES.md (${renderedV2.length.toLocaleString('en-US')} bytes)`);
}
