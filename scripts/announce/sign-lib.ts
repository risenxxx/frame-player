/**
 * Ed25519 for the announcement feed, in the shape every tool here shares:
 * the signature is over the exact bytes of `feed.json`, written as one line
 * of standard base64; a public key is the raw 32 bytes, base64.
 *
 * Node's own crypto, so nothing is installed for it — the private workflow
 * runs these scripts with the key in an environment variable and nowhere else.
 */
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/** A PKCS#8 PEM private key (what `keygen` writes) as a key object. */
export function privateKeyFrom(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');
  return key;
}

/** The raw public key, base64 — the form `shared/announce/keys.json` holds. */
export function publicKeyB64(key: KeyObject): string {
  const pub = key.type === 'private' ? createPublicKey(key) : key;
  return (pub.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');
}

export function signFeed(body: Uint8Array, key: KeyObject): string {
  return sign(null, body, key).toString('base64');
}

/** True when any of the raw base64 keys signed these bytes. */
export function verifyFeed(body: Uint8Array, sigB64: string, keysB64: string[]): boolean {
  const sig = Buffer.from(sigB64.trim(), 'base64');
  if (sig.length !== 64) return false;
  return keysB64.some((k) => {
    const raw = Buffer.from(k, 'base64');
    if (raw.length !== 32) return false;
    // SPKI prefix for an Ed25519 public key, then the 32 raw bytes.
    const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
    const pub = createPublicKey({ key: der, format: 'der', type: 'spki' });
    return verify(null, body, pub, sig);
  });
}
