// Covers the encryption that stands between a member's files and Google (ARCHITECTURE.md §6
// Model 2). This is squarely in AGENTS.md §12's "test the risky parts": a silent failure here
// means either unreadable files or files that were never really protected.
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE_BYTES, openChunk, resealChunk, sealChunk } from '@/lib/chunkCrypto';
import { ACTIVE_KEY_ID, knownKeyIds } from '@/lib/keyring';

describe('chunk crypto — round trip', () => {
  it('returns exactly the bytes that went in', () => {
    const chunkId = randomUUID();
    const plaintext = randomBytes(64 * 1024);
    const sealed = sealChunk(chunkId, plaintext);
    expect(openChunk(chunkId, sealed.keyId, sealed.blob, sealed.nonce, sealed.checksum).equals(plaintext)).toBe(true);
  });

  it('handles an empty chunk, which a zero-byte file still produces', () => {
    const chunkId = randomUUID();
    const sealed = sealChunk(chunkId, Buffer.alloc(0));
    expect(sealed.sizeBytes).toBe(0);
    expect(openChunk(chunkId, sealed.keyId, sealed.blob, sealed.nonce, sealed.checksum).length).toBe(0);
  });

  it('reports the plaintext length, so the chunk sizes add back up to the file size', () => {
    const sealed = sealChunk(randomUUID(), randomBytes(1234));
    expect(sealed.sizeBytes).toBe(1234);
  });
});

describe('chunk crypto — what the ciphertext gives away', () => {
  it('never contains the plaintext', () => {
    const plaintext = Buffer.from('the family tax return, in plain sight'.repeat(20));
    const sealed = sealChunk(randomUUID(), plaintext);
    expect(sealed.blob.includes(plaintext)).toBe(false);
  });

  it('produces different ciphertext for the same bytes under different chunk ids', () => {
    const plaintext = randomBytes(4096);
    const a = sealChunk(randomUUID(), plaintext);
    const b = sealChunk(randomUUID(), plaintext);
    expect(a.blob.equals(b.blob)).toBe(false);
  });

  it('produces different ciphertext for the same bytes under the same id, thanks to the nonce', () => {
    const chunkId = randomUUID();
    const plaintext = randomBytes(4096);
    expect(sealChunk(chunkId, plaintext).blob.equals(sealChunk(chunkId, plaintext).blob)).toBe(false);
  });
});

describe('chunk crypto — refuses anything it cannot prove is intact', () => {
  const chunkId = randomUUID();
  const plaintext = randomBytes(8192);
  const sealed = sealChunk(chunkId, plaintext);

  it("won't decrypt a chunk with someone else's id — the key is derived from it", () => {
    expect(() => openChunk(randomUUID(), sealed.keyId, sealed.blob, sealed.nonce, sealed.checksum)).toThrow();
  });

  it('rejects a tampered ciphertext byte', () => {
    const tampered = Buffer.from(sealed.blob);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => openChunk(chunkId, sealed.keyId, tampered, sealed.nonce, sealed.checksum)).toThrow();
  });

  it('rejects a tampered auth tag', () => {
    const tampered = Buffer.from(sealed.blob);
    tampered[0] ^= 0xff;
    expect(() => openChunk(chunkId, sealed.keyId, tampered, sealed.nonce, sealed.checksum)).toThrow();
  });

  it('rejects the wrong nonce', () => {
    const otherNonce = sealChunk(chunkId, plaintext).nonce;
    expect(() => openChunk(chunkId, sealed.keyId, sealed.blob, otherNonce, sealed.checksum)).toThrow();
  });

  it('rejects a truncated blob rather than returning a short read', () => {
    expect(() => openChunk(chunkId, sealed.keyId, sealed.blob.subarray(0, 8), sealed.nonce, sealed.checksum)).toThrow();
  });

  it('rejects a checksum that belongs to different content', () => {
    const otherChecksum = sealChunk(chunkId, randomBytes(8192)).checksum;
    expect(() => openChunk(chunkId, sealed.keyId, sealed.blob, sealed.nonce, otherChecksum)).toThrow();
  });
});

describe('chunk crypto — chunk size', () => {
  it('is a whole number of bytes the job runner can allocate a buffer for', () => {
    expect(Number.isInteger(CHUNK_SIZE_BYTES)).toBe(true);
    expect(CHUNK_SIZE_BYTES).toBeGreaterThan(0);
  });
});

/**
 * The keyring is what makes ARCHITECTURE.md §6 "Rotating the master key" possible at all, so the
 * properties it rests on are asserted rather than assumed. The one that matters most is the last:
 * re-keying must not change what comes back out.
 */
describe('chunk crypto — key labelling and re-keying', () => {
  it('labels every new chunk with the active key', () => {
    expect(sealChunk(randomUUID(), randomBytes(128)).keyId).toBe(ACTIVE_KEY_ID);
    expect(knownKeyIds()).toContain(ACTIVE_KEY_ID);
  });

  it('refuses a key label nothing is configured under, rather than failing as corruption', () => {
    const chunkId = randomUUID();
    const sealed = sealChunk(chunkId, randomBytes(128));
    // Names the missing label and the variable to put it back in — the failure an operator gets when
    // they drop a retired key too early has to be diagnosable, not "chunk failed its integrity check".
    expect(() => openChunk(chunkId, 'no-such-key', sealed.blob, sealed.nonce, sealed.checksum)).toThrow(
      /MASTER_ENCRYPTION_KEYS_RETIRED/,
    );
  });

  it('re-keys a chunk to the same plaintext, with a fresh nonce and different ciphertext', () => {
    const chunkId = randomUUID();
    const plaintext = randomBytes(4096);
    const sealed = sealChunk(chunkId, plaintext);

    const resealed = resealChunk(chunkId, sealed.keyId, sealed.blob, sealed.nonce, sealed.checksum);

    // Same content, same integrity marker — the checksum is over plaintext, so it must survive.
    expect(resealed.checksum).toBe(sealed.checksum);
    expect(resealed.sizeBytes).toBe(sealed.sizeBytes);
    // A new IV every time, so "never reuse a nonce" holds across a rotation as well as within one.
    expect(resealed.nonce).not.toBe(sealed.nonce);
    expect(resealed.blob.equals(sealed.blob)).toBe(false);
    // And the whole point: it still opens, to exactly the bytes that went in.
    expect(
      openChunk(chunkId, resealed.keyId, resealed.blob, resealed.nonce, resealed.checksum).equals(plaintext),
    ).toBe(true);
  });
});
