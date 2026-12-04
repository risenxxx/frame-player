/**
 * Sign a feed. Used by the private publishing workflow, which holds the key
 * as an Actions secret; nothing else should ever have the key to give it.
 *
 *   ANNOUNCE_SIGNING_KEY="$(…)" bun scripts/announce/sign.ts <feed.json> [--test]
 *
 * The key is a PKCS#8 PEM in the environment variable — never an argument
 * (it would be in the process list) and never printed. The feed is checked
 * first and is not signed when it fails; the signature is verified against
 * shared/announce/keys.json before it is written, so a key that is not one the
 * players trust (a rotation half done, a wrong secret) stops here and not on
 * every viewer's machine. `--test` signs with whatever key is given and
 * verifies against the test key: debug builds only.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import KEYS from '../../shared/announce/keys.json';
import { checkFeed } from './check-lib';
import { privateKeyFrom, publicKeyB64, signFeed, verifyFeed } from './sign-lib';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    test: { type: 'boolean', default: false },
    base: { type: 'string', default: 'https://updates.frameplayer.app/announce/feed.json' },
  },
});
const file = positionals[0];
const pem = process.env.ANNOUNCE_SIGNING_KEY;
if (!file || !pem) {
  console.error('usage: ANNOUNCE_SIGNING_KEY=<pem> sign.ts <feed.json> [--test]');
  process.exit(2);
}

const body = readFileSync(file);
const problems = checkFeed(JSON.parse(body.toString('utf8')), body.length, { base: values.base! });
if (problems.length) {
  for (const p of problems) console.error(`  ${p.path}: ${p.message}`);
  console.error('not signed.');
  process.exit(1);
}

const key = privateKeyFrom(pem);
const trusted = values.test ? [KEYS.test] : KEYS.live;
const pub = publicKeyB64(key);
if (!trusted.includes(pub)) {
  console.error(`the key's public half (${pub}) is not in shared/announce/keys.json ${values.test ? 'as the test key' : '"live"'}; not signed.`);
  process.exit(1);
}
const sig = signFeed(body, key);
if (!verifyFeed(body, sig, trusted)) {
  console.error('the signature does not verify; not written.');
  process.exit(1);
}
writeFileSync(`${file}.sig`, sig + '\n');
console.log(`signed ${file} (serial ${JSON.parse(body.toString('utf8')).serial}) with ${pub}`);
