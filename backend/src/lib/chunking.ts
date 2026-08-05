// How a file is split into pieces before it is written to Drive (ARCHITECTURE.md §4, §6 "Storing files
// directly").
//
// PineVault used to encrypt every chunk under a per-member data key before writing it to a pooled Drive
// (envelope encryption, AES-256-GCM, HKDF-derived per chunk). That layer was removed (decided with the
// user, 2026-08-05): chunks are now written to Drive exactly as received. This module keeps only what
// every caller still needs to agree on — the chunk size, and the plaintext integrity check — the
// encryption math (`sealChunk`/`openChunk`, the per-chunk HKDF derivation, the GCM auth tag) is gone,
// not hidden.
import { createHash } from 'node:crypto';

export const CHUNK_SIZE_BYTES = 8 * 1024 * 1024;

/** SHA-256 of a chunk's bytes, hex — what `chunks.checksum` stores. */
export function checksumOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Proves a chunk read back off Drive is still the bytes that were written, independent of anything
 * Drive itself reports. A download, a copy or the integrity scan that can't prove it has the original
 * must fail (AGENTS.md §12 "fail safe") — serving a truncated or corrupted chunk silently is worse than
 * an error.
 */
export function verifyChunkChecksum(bytes: Buffer, expectedChecksum: string): void {
  if (checksumOf(bytes) !== expectedChecksum) {
    throw new Error('Chunk failed its integrity check.');
  }
}
