// Covers the sealing used for Google refresh tokens at rest (AGENTS.md §12 — "auth, ... and
// token handling are where bugs are dangerous"). The important property is not just that a
// round-trip works, but that a tampered ciphertext fails loudly instead of decrypting to
// something plausible.
import { describe, expect, it } from 'vitest';
import { openSecret, sealSecret, secretsMatch } from '@/lib/crypto';

describe('sealSecret / openSecret', () => {
  it('round-trips a secret', () => {
    const secret = '1//0eXaMpLe-refresh-token-value';
    expect(openSecret(sealSecret(secret))).toBe(secret);
  });

  it('never emits the plaintext in the sealed form', () => {
    const secret = 'refresh-token-abc123';
    expect(sealSecret(secret)).not.toContain(secret);
  });

  it('produces a different ciphertext each time (fresh nonce per seal)', () => {
    expect(sealSecret('same input')).not.toBe(sealSecret('same input'));
  });

  it('rejects a tampered ciphertext rather than returning wrong plaintext', () => {
    const sealed = Buffer.from(sealSecret('refresh-token-abc123'), 'base64');
    sealed[sealed.length - 1] ^= 0xff;
    expect(() => openSecret(sealed.toString('base64'))).toThrow();
  });

  it('rejects a payload too short to hold a nonce and tag', () => {
    expect(() => openSecret(Buffer.alloc(20).toString('base64'))).toThrow('malformed');
  });
});

describe('secretsMatch', () => {
  it('matches identical secrets and rejects differing ones', () => {
    expect(secretsMatch('abc', 'abc')).toBe(true);
    expect(secretsMatch('abc', 'abd')).toBe(false);
    expect(secretsMatch('abc', 'abcd')).toBe(false);
  });
});
