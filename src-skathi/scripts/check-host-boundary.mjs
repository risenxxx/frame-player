// Holds version 2's page to its boundary with the host (`app/src/host`), by reading imports:
//
//   node src-skathi/scripts/check-host-boundary.mjs        (from anywhere; `bun run check-host` in app/)
//
// 1. `native:*` and `@skathi-native/runtime` are imported in `src/host/` only. (`main.ts` mounts
//    the page with `@skathi-native/runtime/svelte`, which is the renderer, not the host's API.)
// 2. The page (`src/lib`, `src/routes`) reaches the host through the typed modules: never
//    `host/native` (the raw modules), `host/connect`, `host/calls` or the fake.
// 3. `src/host/` imports nothing of the page, the shell or the developer drivers.
// 4. Nothing imports a Tauri package.
// 5. Skathi's own modules (`skathi:os`, `skathi:app`, …) are imported in `src/host/` only, as the
//    raw modules are.
// 6. Nobody reads the user agent: the platform is `host/platform` (from `skathi:os`). A line that
//    reads `navigator.userAgent`, `navigator.platform` or `navigator.userAgentData` fails.
//
// Exits 1 with every offending line.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'src');

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|svelte)$/.test(e.name)) out.push(p);
  }
  return out;
}

const RAW = /^(native:|skathi:|@skathi-native\/runtime$)/;
const USER_AGENT = /\bnavigator\s*\??\.\s*(userAgent|platform|userAgentData)\b/;
const HOST_INTERNAL = /(^\$host\/|\/host\/)(native|native-absent|connect|calls|mpv-fake)$/;
const PAGE_SIDE = /^(\$lib(\/|$)|(\.\.\/)+(lib|routes|shell|dev)(\/|$))/;
const TAURI = /^(@tauri-apps\/|tauri-plugin-)/;

const found = [];
for (const file of walk(src)) {
  const rel = relative(src, file).replaceAll('\\', '/');
  const area = rel.split('/')[0];
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (USER_AGENT.test(line)) found.push(`${rel}:${i + 1}  ${line.trim().slice(0, 80)}  — the platform comes from host/platform, never from the user agent`);
    // Static and dynamic imports.
    for (const [, spec] of line.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
      const say = (why) => found.push(`${rel}:${i + 1}  ${spec}  — ${why}`);
      if (TAURI.test(spec)) say('a Tauri package');
      if (RAW.test(spec) && area !== 'host') say('the host\'s raw modules are imported in src/host only');
      if ((area === 'lib' || area === 'routes') && HOST_INTERNAL.test(spec)) say('the page uses the typed modules of src/host, not its internals');
      if (area === 'host' && PAGE_SIDE.test(spec)) say('src/host imports nothing of the page, the shell or the drivers');
    }
  });
}

if (found.length) {
  console.error(found.join('\n'));
  console.error(`\n${found.length} line(s) across the host boundary.`);
  process.exit(1);
}
console.log('host boundary: held.');
