// The update feed's signature (src/update.rs is the side that checks it).
//
//   node src-skathi/scripts/feed-sign.mjs sign   FEED_DIR CHANNEL     # writes releases.CHANNEL.json.sig
//   node src-skathi/scripts/feed-sign.mjs verify FEED_DIR CHANNEL     # exit 1 unless it verifies
//   node src-skathi/scripts/feed-sign.mjs trim   FEED_DIR CHANNEL N   # keep the newest N versions in the feed
//   node src-skathi/scripts/feed-sign.mjs files  FEED_DIR CHANNEL     # the file names the feed lists, one a line
//   node src-skathi/scripts/feed-sign.mjs keygen DIR                  # a new key pair (the private key never printed)
//   node src-skathi/scripts/feed-sign.mjs match  DIR FEED.json        # every .nupkg in DIR is in FEED with its SHA-256
//   node src-skathi/scripts/feed-sign.mjs stale  FEED_DIR CHANNEL PREV.json LISTING
//        # of the object names in LISTING (one a line), the packages neither feed lists: what to prune
//
// The signature is ed25519 over "FramePlayer2 feed v1\n" + CHANNEL + "\n" + the feed's bytes exactly as
// they will be served, written as 128 hex digits. The private key is a PKCS#8 PEM, from the environment
// (FEED_SIGNING_KEY, the V2_FEED_SIGNING_KEY secret in CI) or a file (FEED_SIGNING_KEY_FILE). `sign`
// checks what it wrote against the public keys of src-skathi/update-keys.txt, the same list the players
// are built with, so a secret that does not match them stops the release before anything is uploaded.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOMAIN = 'FramePlayer2 feed v1\n';

export function message(channel, feed) {
  return Buffer.concat([Buffer.from(DOMAIN + channel + '\n', 'utf8'), feed]);
}

/** The keys of update-keys.txt's format, as node KeyObjects. */
export function parseKeys(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((hex) => {
      if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`not a 32-byte key in hex: ${hex}`);
      // An ed25519 SubjectPublicKeyInfo is this 12-byte prefix and the raw key.
      const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]);
      return createPublicKey({ key: der, format: 'der', type: 'spki' });
    });
}

export function verifyFeed(channel, feed, sigText, keys) {
  const hex = sigText.trim();
  if (!/^[0-9a-fA-F]{128}$/.test(hex)) return false;
  const sig = Buffer.from(hex, 'hex');
  return keys.some((k) => verify(null, message(channel, feed), k, sig));
}

const feedPath = (dir, channel) => join(dir, `releases.${channel}.json`);

function privateKey() {
  const pem = process.env.FEED_SIGNING_KEY || (process.env.FEED_SIGNING_KEY_FILE && readFileSync(process.env.FEED_SIGNING_KEY_FILE, 'utf8'));
  if (!pem) throw new Error('no key: set FEED_SIGNING_KEY (PEM) or FEED_SIGNING_KEY_FILE');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`the key is ${key.asymmetricKeyType}, not ed25519`);
  return key;
}

/** SemVer 2 precedence, enough for MAJOR.MINOR.PATCH[-pre]. */
export function compareVersions(a, b) {
  const [ma, pa] = a.split('-', 2);
  const [mb, pb] = b.split('-', 2);
  const na = ma.split('.').map(Number);
  const nb = mb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (na[i] !== nb[i]) return na[i] - nb[i];
  if (!pa || !pb) return pa ? -1 : pb ? 1 : 0;
  const xa = pa.split('.');
  const xb = pb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    if (xa[i] === undefined) return -1;
    if (xb[i] === undefined) return 1;
    const da = /^\d+$/.test(xa[i]);
    const db = /^\d+$/.test(xb[i]);
    if (da && db && Number(xa[i]) !== Number(xb[i])) return Number(xa[i]) - Number(xb[i]);
    if (da !== db) return da ? -1 : 1;
    if (xa[i] !== xb[i]) return xa[i] < xb[i] ? -1 : 1;
  }
  return 0;
}

/** The feed with only the assets of its newest `keep` versions. */
export function trimFeed(feed, keep) {
  const versions = [...new Set(feed.Assets.map((a) => a.Version))].sort(compareVersions).reverse().slice(0, keep);
  return { ...feed, Assets: feed.Assets.filter((a) => versions.includes(a.Version)) };
}

/** The packages a prune may delete: `.nupkg` names in `listing` that no feed of `feeds` lists. */
export function stale(listing, feeds) {
  const keep = new Set(feeds.flatMap((f) => f.Assets.map((a) => a.FileName.toLowerCase())));
  return listing.filter((name) => name.toLowerCase().endsWith('.nupkg') && !keep.has(name.toLowerCase()));
}

function main([cmd, dir, channel, n, listing]) {
  switch (cmd) {
    case 'keygen': {
      if (!dir) throw new Error('keygen DIR');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const pem = join(dir, 'feed-signing-key.pem');
      if (existsSync(pem)) throw new Error(`${pem} exists; not overwritten`);
      const { privateKey: priv, publicKey: pub } = generateKeyPairSync('ed25519');
      writeFileSync(pem, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      const hex = pub.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
      console.log(`wrote ${pem} (mode 600); its public key, for update-keys.txt:\n${hex}`);
      return;
    }
    case 'sign': {
      const feed = readFileSync(feedPath(dir, channel));
      const sig = sign(null, message(channel, feed), privateKey()).toString('hex');
      const keys = parseKeys(readFileSync(join(root, 'update-keys.txt'), 'utf8'));
      if (!verifyFeed(channel, feed, sig, keys)) {
        throw new Error('the signing key is not one of update-keys.txt: installed players would refuse this feed');
      }
      writeFileSync(feedPath(dir, channel) + '.sig', sig + '\n');
      console.log(`signed releases.${channel}.json (${feed.length} bytes)`);
      return;
    }
    case 'verify': {
      const feed = readFileSync(feedPath(dir, channel));
      const sig = readFileSync(feedPath(dir, channel) + '.sig', 'utf8');
      const keys = parseKeys(readFileSync(join(root, 'update-keys.txt'), 'utf8'));
      if (!verifyFeed(channel, feed, sig, keys)) throw new Error(`releases.${channel}.json does not verify`);
      console.log(`releases.${channel}.json verifies`);
      return;
    }
    case 'trim': {
      const keep = Number(n);
      if (!(keep >= 1)) throw new Error('trim FEED_DIR CHANNEL N, N at least 1');
      const feed = JSON.parse(readFileSync(feedPath(dir, channel), 'utf8'));
      const trimmed = trimFeed(feed, keep);
      writeFileSync(feedPath(dir, channel), JSON.stringify(trimmed));
      console.log(`feed: ${trimmed.Assets.length} of ${feed.Assets.length} assets kept (${keep} versions)`);
      return;
    }
    case 'files': {
      const p = feedPath(dir, channel);
      if (!existsSync(p)) return;
      for (const a of JSON.parse(readFileSync(p, 'utf8')).Assets) console.log(a.FileName);
      return;
    }
    case 'match': {
      // `channel` is the verified feed's path here.
      const feed = JSON.parse(readFileSync(channel, 'utf8'));
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.nupkg'))) {
        const asset = feed.Assets.find((a) => a.FileName.toLowerCase() === f.toLowerCase());
        if (!asset) throw new Error(`${f} is not in the published feed`);
        const got = createHash('sha256').update(readFileSync(join(dir, f))).digest('hex');
        if (got.toLowerCase() !== String(asset.SHA256).toLowerCase()) throw new Error(`${f}: SHA-256 ${got}, the feed says ${asset.SHA256}`);
        console.log(`${f}: as the signed feed says`);
      }
      return;
    }
    case 'stale': {
      const feeds = [JSON.parse(readFileSync(feedPath(dir, channel), 'utf8'))];
      if (n && existsSync(n)) feeds.push(JSON.parse(readFileSync(n, 'utf8')));
      const names = readFileSync(listing, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const name of stale(names, feeds)) console.log(name);
      return;
    }
    default:
      throw new Error('usage: feed-sign.mjs sign|verify|trim|files|match|stale|keygen …');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`feed-sign: ${e.message}`);
    process.exit(1);
  }
}
