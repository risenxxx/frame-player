// Lays out what the payload and the host read from one folder each:
//   static/ (the repository's, common to both versions)   → src-skathi/app/public/   (the payload's public dir)
//   src-skathi/fonts/                                      → src-skathi/app/public/fonts (version 1's face is left out)
//   src-skathi/{lua,shaders}, LICENSE (the repository's), src-skathi/THIRD-PARTY-NOTICES.md
//                                                          → src-skathi/resources/    (the host's resource dir)
// Nothing comes from version 1's folders: the mpv scripts and the upscaler shaders are this folder's own copies.
// Both targets are ignored by git and rebuilt whole on every run. Skathi wants the public dir inside
// the app root, and the host reads its resources from one folder, as an installed app would.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skathi = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(skathi, '..');

const copy = (from, to) => cpSync(join(repo, from), to, { recursive: true });

const pub = join(skathi, 'app', 'public');
rmSync(pub, { recursive: true, force: true });
copy('static', pub);
rmSync(join(pub, 'fonts'), { recursive: true, force: true });
cpSync(join(skathi, 'fonts'), join(pub, 'fonts'), { recursive: true });
rmSync(join(pub, 'favicon.png'), { force: true });

const res = join(skathi, 'resources');
rmSync(res, { recursive: true, force: true });
mkdirSync(res, { recursive: true });
cpSync(join(skathi, 'lua'), join(res, 'lua'), { recursive: true });
// The upscaler shaders, the onboarding backdrop's shaders and, with them, the backdrop's music:
// one folder, so every packaging that takes `shaders/` takes it too.
cpSync(join(skathi, 'shaders'), join(res, 'shaders'), { recursive: true });
copy('LICENSE', join(res, 'LICENSE'));
// Version 2's own notices (scripts/gen-notices.mjs writes them), not the root file, which is version 1's.
cpSync(join(skathi, 'THIRD-PARTY-NOTICES.md'), join(res, 'THIRD-PARTY-NOTICES.md'));
console.log('staged: app/public, resources');
