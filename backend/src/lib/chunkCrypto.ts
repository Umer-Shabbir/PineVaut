// Envelope encryption for file content before it ever reaches Google Drive — ARCHITECTURE.md §6
// Model 2, the shipped default. Distinct from src/lib/crypto.ts, which seals the stored Google
// tokens: that one uses the master key directly on short strings, this one derives a fresh key per
// chunk and streams megabytes.
//
// Where the key comes from (AGENTS.md §2 #6, #9):
//   - The master key is read from the environment, never from a column (src/lib/config.ts).
//   - Each chunk's key is derived from it with HKDF-SHA256, salted with that chunk's own id. No
//     per-chunk key is ever written down, so there is nothing sitting beside the ciphertext to
//     steal — losing the database still leaves every chunk on Drive unreadable, and two chunks
//     never share a key even though they share one master.
//   - HKDF and AES-256-GCM are both stock Node `crypto`. Nothing here is homemade.
//
// What lands on Drive is `authTag(16) || ciphertext`. The IV is not in the blob: it lives in
// `chunks.nonce`, which ARCHITECTURE.md §4 already reserves for it. A blob is therefore useless on
// its own — reading a chunk back needs the master key *and* the row, which is the property that
// makes a leaked Drive token (or Google itself) a non-event.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { config } from '@/lib/config';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12; // 96-bit nonce — the size GCM is specified for.
const TAG_BYTES = 16;

// Bumping this label re-keys every future chunk without touching any existing one, since the label
// is an input to the derivation rather than something stored.
const HKDF_INFO = 'pinevault:chunk:v1';

/**
 * How much plaintext goes into one chunk. Not specified in the docs beyond "fixed-size"
 * (ARCHITECTURE.md §4), so this is a chosen default: big enough that a large file doesn't turn into
 * thousands of Drive round-trips, small enough that a handful in flight still fits the 512 MB the
 * free web tier gives us (ARCHITECTURE.md §9).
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

function masterKey(): Buffer {
  const key = Buffer.from(config.masterEncryptionKey, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      'MASTER_ENCRYPTION_KEY must be a base64-encoded 32-byte key. Generate one with: ' +
        'node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64\'))"',
    );
  }
  return key;
}

// Parsed once at module load so a misconfigured deployment fails at boot rather than halfway
// through someone's upload. No error here ever echoes key material (AGENTS.md §2 #5).
const master = masterKey();

function deriveChunkKey(chunkId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.from(chunkId, 'utf8'), HKDF_INFO, KEY_BYTES));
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

export function sealChunk(chunkId: string, plaintext: Buffer): SealedChunk {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, deriveChunkKey(chunkId), iv);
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
 */
export function openChunk(
  chunkId: string,
  blob: Buffer,
  nonce: string,
  expectedChecksum: string,
): Buffer {
  if (blob.length < TAG_BYTES) throw new Error('Chunk blob is malformed.');

  const authTag = blob.subarray(0, TAG_BYTES);
  const ciphertext = blob.subarray(TAG_BYTES);

  const decipher = createDecipheriv(ALGORITHM, deriveChunkKey(chunkId), Buffer.from(nonce, 'base64'));
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  const checksum = createHash('sha256').update(plaintext).digest('hex');
  if (checksum !== expectedChecksum) throw new Error('Chunk failed its integrity check.');

  return plaintext;
}
