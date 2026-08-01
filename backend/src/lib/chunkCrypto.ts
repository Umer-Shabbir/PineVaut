// Envelope encryption for file content before it ever reaches Google Drive — ARCHITECTURE.md §6
// Model 2, the shipped default. Distinct from src/lib/crypto.ts, which seals the stored Google
// tokens: that one uses the master key directly on short strings, this one derives a fresh key per
// chunk and streams megabytes.
//
// Where the key comes from (ARCHITECTURE.md §6 "Per-user data keys", AGENTS.md §2 #6, #9):
//   - Each member has their own data key, generated once at signup and sealed under the master key in
//     `users.data_key_sealed` (src/lib/crypto.ts, src/auth/index.ts). It is unsealed here only, in
//     memory, for the duration of one operation — callers pass the raw key in, never the sealed form.
//   - Each chunk's key is derived from its owner's data key with HKDF-SHA256, salted with that chunk's
//     own id. No per-chunk key is ever written down, so two chunks never share a key even though they
//     share one member's key, and a chunk cannot be opened by naming the wrong owner's key.
//   - HKDF and AES-256-GCM are both stock Node `crypto`. Nothing here is homemade.
//
// What lands on Drive is `authTag(16) || ciphertext`. The IV is not in the blob: it lives in
// `chunks.nonce`, which ARCHITECTURE.md §4 already reserves for it. A blob is therefore useless on
// its own — reading a chunk back needs its owner's data key *and* the row.
//
// Keys do not rotate (decided with the user, 2026-08-01): a member's data key is generated once and
// used for the rest of that member's time in the household. There is deliberately no per-chunk key
// label any more — see the note on `MASTER_ENCRYPTION_KEYS_RETIRED` in src/lib/keyring.ts, which still
// exists for the Google-token layer but has no equivalent here.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // 96-bit nonce — the size GCM is specified for.
const TAG_BYTES = 16;
const KEY_BYTES = 32;

const HKDF_INFO = 'pinevault:chunk:v1';

/**
 * How much plaintext goes into one chunk. Not specified in the docs beyond "fixed-size"
 * (ARCHITECTURE.md §4), so this is a chosen default: big enough that a large file doesn't turn into
 * thousands of Drive round-trips, small enough that a handful in flight still fits the 512 MB the
 * free web tier gives us (ARCHITECTURE.md §9).
 *
 * **The default, not the setting.** It became admin-tunable with the settings surface
 * (`src/services/settings.ts` `chunkSizeBytes`), which the upload processor reads per job; this is the
 * value the registry defaults to and the bound the tests assert against. Existing chunks are
 * unaffected either way — `chunks.size_bytes` is per row, so a file keeps the size it was split at.
 */
export const CHUNK_SIZE_BYTES = 8 * 1024 * 1024;

/**
 * What one stored copy costs on a Drive beyond its plaintext: the auth tag {@link sealChunk}
 * prepends. GCM's ciphertext is the same length as its plaintext, so this is the whole difference.
 */
export const CHUNK_OVERHEAD_BYTES = TAG_BYTES;

/**
 * Converts a plaintext chunk length into what a copy of it actually occupies on a Drive.
 * `chunks.size_bytes` stores the plaintext length while the pool is charged the ciphertext length
 * (ARCHITECTURE.md §4 `chunk_locations`), so this is how a stored row is turned back into the figure
 * the pool's books are kept in.
 */
export function sealedSizeOf(plaintextBytes: number): number {
  return plaintextBytes + CHUNK_OVERHEAD_BYTES;
}

/**
 * This chunk's key: HKDF from the owning member's own data key, salted with the chunk's own id.
 *
 * The salt is why two chunks never share a key despite sharing one member's key, and why the key can
 * be re-derived from nothing but the row and the caller-supplied member key — there is no per-chunk
 * key column to lose.
 */
function deriveChunkKey(userKey: Buffer, chunkId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', userKey, Buffer.from(chunkId, 'utf8'), HKDF_INFO, KEY_BYTES));
}

export interface SealedChunk {
  /** Exactly what gets written to Drive: `authTag || ciphertext`. */
  blob: Buffer;
  /** base64 IV — belongs in `chunks.nonce`. */
  nonce: string;
  /** SHA-256 of the *plaintext*, hex — belongs in `chunks.checksum`. */
  checksum: string;
  /** Plaintext length — belongs in `chunks.size_bytes`. */
  sizeBytes: number;
}

/** Seals a chunk under its owner's data key. `userKey` is the raw, unsealed 32-byte key. */
export function sealChunk(userKey: Buffer, chunkId: string, plaintext: Buffer): SealedChunk {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, deriveChunkKey(userKey, chunkId), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  return {
    blob: Buffer.concat([cipher.getAuthTag(), ciphertext]),
    nonce: iv.toString('base64'),
    checksum: createHash('sha256').update(plaintext).digest('hex'),
    sizeBytes: plaintext.length,
  };
}

/**
 * Reverses {@link sealChunk}. Throws rather than returning damaged bytes: GCM's tag catches a
 * modified or truncated blob, and the checksum catches the case where the right blob was decrypted
 * against the wrong row. A download that can't prove it has the original must fail (AGENTS.md §12
 * "fail safe") — half a file, silently, is worse than an error.
 *
 * `userKey` must be the same owning member's data key `sealChunk` was called with — there is nothing
 * in the row itself that says whose key opens it, because a chunk only ever belongs to one node and a
 * node only ever belongs to one member (enforced by every caller resolving the key via the node's
 * owner, never taking one on trust from elsewhere).
 */
export function openChunk(
  userKey: Buffer,
  chunkId: string,
  blob: Buffer,
  nonce: string,
  expectedChecksum: string,
): Buffer {
  if (blob.length < TAG_BYTES) throw new Error('Chunk blob is malformed.');

  const authTag = blob.subarray(0, TAG_BYTES);
  const ciphertext = blob.subarray(TAG_BYTES);

  const decipher = createDecipheriv(ALGORITHM, deriveChunkKey(userKey, chunkId), Buffer.from(nonce, 'base64'));
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  const checksum = createHash('sha256').update(plaintext).digest('hex');
  if (checksum !== expectedChecksum) throw new Error('Chunk failed its integrity check.');

  return plaintext;
}
