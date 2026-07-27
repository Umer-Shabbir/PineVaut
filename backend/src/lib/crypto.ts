// AES-256-GCM sealing for secrets the backend must persist — today that is the Google refresh
// and access tokens in `google_accounts` (ARCHITECTURE.md §4, §6). Vetted primitives only, no
// custom cipher or KDF (AGENTS.md §2 #9), and the key comes from the environment, never from a
// column beside the ciphertext (AGENTS.md §2 #6).
//
// The key is parsed at module load so a misconfigured deployment fails fast at boot rather than
// halfway through an account link. No error message here ever echoes key material (§2 #5).
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '@/lib/config';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12; // 96-bit nonce — the size GCM is specified for.
const TAG_BYTES = 16;

function loadMasterKey(): Buffer {
  const key = Buffer.from(config.masterEncryptionKey, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      'MASTER_ENCRYPTION_KEY must be a base64-encoded 32-byte key. Generate one with: ' +
        'node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64\'))"',
    );
  }
  return key;
}

const masterKey = loadMasterKey();

/** Encrypts a secret for storage. Output layout: base64( iv | authTag | ciphertext ). */
export function sealSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, masterKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

/**
 * Reverses {@link sealSecret}. Throws on any tampering — GCM's auth tag makes a modified
 * ciphertext unrecoverable rather than silently wrong.
 */
export function openSecret(sealed: string): string {
  const raw = Buffer.from(sealed, 'base64');
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error('Sealed secret is malformed.');

  const iv = raw.subarray(0, IV_BYTES);
  const authTag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);

  const decipher = createDecipheriv(ALGORITHM, masterKey, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Constant-time comparison for secrets arriving from outside (e.g. signatures, shared secrets). */
export function secretsMatch(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
