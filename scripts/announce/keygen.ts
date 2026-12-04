/**
 * Make the announcement feed's signing key — the owner's step, once (and once
 * more for a rotation).
 *
 *   bun scripts/announce/keygen.ts --repo <owner>/<private repo> --offline <file.enc>
 *
 * The private half never touches the terminal, the disk in the clear or a
 * command line: it goes from this process's memory into two pipes —
 *
 *   1. `openssl enc -aes-256-cbc -pbkdf2` → `<file.enc>`, the offline copy;
 *      openssl asks for its passphrase on the terminal itself;
 *   2. `gh secret set ANNOUNCE_SIGNING_KEY --repo <repo>` → the Actions secret
 *      the publishing workflow signs with.
 *
 * Only the public half is printed. Put it into `live` in
 * shared/announce/keys.json (a second one during a rotation; drop the old one
 * a release later) and release the player with it — a feed signed with a key
 * no released player knows is a feed nobody draws.
 *
 * To restore the key from the offline copy into a secret again:
 *   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in <file.enc> | gh secret set ANNOUNCE_SIGNING_KEY --repo <repo>
 */
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { publicKeyB64 } from './sign-lib';

const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    offline: { type: 'string' },
    secret: { type: 'string', default: 'ANNOUNCE_SIGNING_KEY' },
  },
});
if (!values.repo || !values.offline) {
  console.error('usage: keygen.ts --repo <owner>/<private repo> --offline <file.enc>');
  process.exit(2);
}
if (existsSync(values.offline)) {
  console.error(`${values.offline} exists; refusing to overwrite an offline key.`);
  process.exit(1);
}

const { privateKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;

const enc = spawnSync('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-iter', '600000', '-salt', '-out', values.offline], {
  input: pem,
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (enc.status !== 0) {
  console.error('openssl failed; nothing was stored anywhere.');
  process.exit(1);
}

const gh = spawnSync('gh', ['secret', 'set', values.secret!, '--repo', values.repo], {
  input: pem,
  stdio: ['pipe', 'inherit', 'inherit'],
});
if (gh.status !== 0) {
  console.error(`gh secret set failed. The offline copy is in ${values.offline}; restore from it (see the header of this file).`);
  process.exit(1);
}

console.log('\nPublic key — add it to "live" in shared/announce/keys.json:');
console.log(publicKeyB64(privateKey));
