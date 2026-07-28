// Sealing for the metadata backup (ARCHITECTURE.md §6 "Backing up the other half of the key", §9
// "Restoring from a metadata backup"). Distinct from the other two sealing layers and deliberately so:
//
//   - src/lib/chunkCrypto.ts seals file content. The IV lives in `chunks.nonce`, **not** in the blob, so
//     a blob on Drive is useless without the database row.
//   - src/lib/crypto.ts seals short secrets that stay in the database (the Google tokens).
//   - this seals one file whose entire purpose is to survive the database being gone.
//
// **The one deliberate difference, stated plainly because it is the interesting part.** This envelope
// carries its own IV. It has to: the thing it protects is the recovery file for the database, so an IV
// stored in the database would make the backup unopenable in exactly the situation it exists for.
//
// That is *not* the shortcut ARCHITECTURE.md §6 refuses. The refused shortcut is putting each chunk's IV
// in its blob on Drive, which would give up the property that a leaked Drive token, or Google itself, is
// a non-event — for every file, permanently, for a convenience. Here the trade is narrow, explicit and
// the admin's to make: nothing is written into the pool unless `settings.metadataBackupCopies` is set
// above zero (default zero), and the file is otherwise only ever handed to a signed-in admin over HTTPS.
// A dump that never reaches the pool changes no threat model at all; one that does makes "master key
// plus access to a pooled Drive" sufficient to reconstruct the vault, which is why that is a setting and
// not a default (decided with the user, 2026-07-28).
//
// What is unchanged either way: the key comes from the environment keyring, never from a column beside
// the ciphertext (AGENTS.md §2 #6), and the primitives are stock Node — AES-256-GCM and HKDF-SHA256,
// nothing homemade (§2 #9).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ACTIVE_KEY_ID, deriveKey } from '@/lib/keyring';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit nonce — the size GCM is specified for.
const TAG_BYTES = 16;

/** Its own HKDF label, so a backup key is never the same bytes as a chunk key or a token key. */
const HKDF_INFO = 'pinevault:metadata-backup:v1';
const HKDF_SALT = Buffer.from('pinevault:metadata-backup', 'utf8');

/**
 * The first bytes of every dump. Two jobs: a restore can refuse a file that is not one of ours before
 * trying to decrypt it (a GCM authentication failure is an awful way to learn you picked the wrong
 * file), and the version number means a later format change can be recognised rather than guessed at.
 */
const MAGIC = Buffer.from('PVBAK1\n', 'utf8');

/** File extension used for the pool copies and the download. Recognisable, and not a Drive-native type. */
export const BACKUP_FILE_EXTENSION = 'pvbak';

/**
 * Layout: `PVBAK1\n` | keyIdLength(1) | keyId | iv(12) | authTag(16) | gzip(ciphertext).
 *
 * The key **label** is in the clear, and that is intentional: it is not key material (src/lib/keyring.ts)
 * and a restore has to know which key to ask for, especially part-way through a rotation when a
 * household legitimately has two. Naming it is how a wrong-key restore fails with "no key labelled k2 is
 * configured" instead of as unexplained corruption.
 */
export function sealBackup(payload: unknown): Buffer {
  const keyId = ACTIVE_KEY_ID;
  const label = Buffer.from(keyId, 'utf8');
  const iv = randomBytes(IV_BYTES);
  // Gzipped before encryption, not after: ciphertext does not compress, and a household's metadata is
  // repetitive JSON that shrinks by an order of magnitude. Nothing about the plaintext leaks from the
  // compressed length that its uncompressed length would not have said louder.
  const compressed = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));

  const cipher = createCipheriv(ALGORITHM, backupKey(keyId), iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);

  return Buffer.concat([MAGIC, Buffer.from([label.length]), label, iv, cipher.getAuthTag(), ciphertext]);
}

/**
 * Reverses {@link sealBackup}, throwing on anything it cannot prove is intact — a restore must never
 * proceed from a half-readable index. Every failure names what to check rather than what went wrong
 * internally, because the person reading it is recovering a household's files at the time.
 */
export function openBackup(sealed: Buffer): unknown {
  if (sealed.length < MAGIC.length || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('That is not a PineVault metadata backup (it does not start with PVBAK1).');
  }

  let offset = MAGIC.length;
  const labelLength = sealed[offset];
  offset += 1;
  if (!labelLength || sealed.length < offset + labelLength + IV_BYTES + TAG_BYTES) {
    throw new Error('This metadata backup is truncated.');
  }

  const keyId = sealed.subarray(offset, offset + labelLength).toString('utf8');
  offset += labelLength;
  const iv = sealed.subarray(offset, offset + IV_BYTES);
  offset += IV_BYTES;
  const authTag = sealed.subarray(offset, offset + TAG_BYTES);
  offset += TAG_BYTES;
  const ciphertext = sealed.subarray(offset);

  // `backupKey` throws with the label and the variable to set when the keyring has no such entry, which
  // is the likeliest failure on a fresh host: the dump was sealed under a key the new environment has
  // not been given yet.
  const decipher = createDecipheriv(ALGORITHM, backupKey(keyId), iv);
  decipher.setAuthTag(authTag);

  let compressed: Buffer;
  try {
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error(
      `This metadata backup would not open with the key labelled "${keyId}". Either the file is damaged ` +
        'or that key is not the one it was sealed with.',
    );
  }

  return JSON.parse(gunzipSync(compressed).toString('utf8'));
}

/** Which keyring entry a dump was sealed under, without decrypting it. Used by the restore command's
 * pre-flight so it can say which key is needed before doing anything. */
export function backupKeyIdOf(sealed: Buffer): string {
  if (sealed.length < MAGIC.length + 1 || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('That is not a PineVault metadata backup (it does not start with PVBAK1).');
  }
  const labelLength = sealed[MAGIC.length];
  return sealed.subarray(MAGIC.length + 1, MAGIC.length + 1 + labelLength).toString('utf8');
}

function backupKey(keyId: string): Buffer {
  return deriveKey(keyId, HKDF_SALT, HKDF_INFO);
}
