// AES-256-GCM sealing for secrets the backend must persist — today that is the Google refresh
// and access tokens in `google_accounts` (ARCHITECTURE.md §4, §6). Vetted primitives only, no
// custom cipher or KDF (AGENTS.md §2 #9), and the key comes from the environment, never from a
// column beside the ciphertext (AGENTS.md §2 #6).
//
// The keys are parsed at module load (src/lib/keyring.ts) so a misconfigured deployment fails fast at
// boot rather than halfway through an account link. No error message here ever echoes key material
// (§2 #5).
//
// *Keys, plural, since rotation.* Each sealed value carries the label of the key that sealed it, so a
// retired key can still open what it wrote while everything new is sealed under the active one
// (ARCHITECTURE.md §6 "Rotating the master key"). Tokens are the cheap half of a rotation — a few short
// strings in the database, re-sealed in one pass with no Drive traffic at all.
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { ACTIVE_KEY_ID, deriveKey, isSealedWithActiveKey, labelSealed, splitSealed } from '@/lib/keyring';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit nonce — the size GCM is specified for.
const TAG_BYTES = 16;

/**
 * Separates this layer's keys from the chunk layer's, even where both derive from the same master.
 *
 * Before the keyring, tokens were sealed with the master key applied directly while chunks went
 * through HKDF. Both go through HKDF now, under distinct labels, so a token key and a chunk key are
 * never the same bytes — which is what stops a blob from one layer ever being decryptable against the
 * other's key material.
 */
const HKDF_INFO = 'pinevault:secret:v1';

// No per-secret salt: unlike a chunk there is no stable public identifier to bind one to, and GCM's
// per-message IV already provides the uniqueness that matters. Fixed and non-secret, as HKDF permits.
const HKDF_SALT = Buffer.from('pinevault:secret', 'utf8');

function secretKey(keyId: string): Buffer {
  return deriveKey(keyId, HKDF_SALT, HKDF_INFO);
}

/**
 * Encrypts a secret for storage. Output layout: `keyId.base64( iv | authTag | ciphertext )`.
 *
 * The label prefix is new; a stored value without one predates rotation and is read as the legacy key
 * (src/lib/keyring.ts `LEGACY_KEY_ID`), so no migration had to decrypt anything.
 */
export function sealSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, secretKey(ACTIVE_KEY_ID), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return labelSealed(Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64'));
}

/**
 * Reverses {@link sealSecret}. Throws on any tampering — GCM's auth tag makes a modified
 * ciphertext unrecoverable rather than silently wrong.
 */
export function openSecret(sealed: string): string {
  const { keyId, payload } = splitSealed(sealed);
  const raw = Buffer.from(payload, 'base64');
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error('Sealed secret is malformed.');

  const iv = raw.subarray(0, IV_BYTES);
  const authTag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);

  const decipher = createDecipheriv(ALGORITHM, secretKey(keyId), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * Re-seals a stored secret under the active key, or returns it unchanged when it is already there.
 *
 * Returning the original rather than re-encrypting is what makes `key-rewrap` cheap to re-run and safe
 * to interrupt: a second pass over already-rotated rows writes nothing.
 */
export function resealSecret(sealed: string): string {
  if (isSealedWithActiveKey(sealed)) return sealed;
  return sealSecret(openSecret(sealed));
}

/** Constant-time comparison for secrets arriving from outside (e.g. signatures, shared secrets). */
export function secretsMatch(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
