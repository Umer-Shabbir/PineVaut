// Covers the sealing used for Google refresh tokens at rest (AGENTS.md §12 — "auth, ... and
// token handling are where bugs are dangerous"). The important property is not just that a
// round-trip works, but that a tampered ciphertext fails loudly instead of decrypting to
// something plausible.
import { describe, expect, it } from 'vitest';
import { SealedSecretUnreadableError, openSecret, sealSecret, secretsMatch } from '@/lib/crypto';
import { ACTIVE_KEY_ID } from '@/lib/keyring';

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

  /**
   * ARCHITECTURE.md §6 promises a key-configuration mistake "fails with a message naming the label and the
   * variable, rather than as a GCM authentication failure that reads like data corruption" — and that only
   * held for an *unknown* label. A label that is configured but whose bytes have been replaced is the shape a
   * swapped `MASTER_ENCRYPTION_KEY` actually takes, and it used to arrive as Node's own
   * `Unsupported state or unable to authenticate data` from inside `Decipheriv.final`, which named nothing.
   */
  it('names the key and the variables when the label is right and the key is not', () => {
    // A well-formed envelope under the active label that this key did not seal: right length, wrong bytes.
    const forged = `${ACTIVE_KEY_ID}.${Buffer.alloc(64, 7).toString('base64')}`;

    let thrown: unknown;
    try {
      openSecret(forged);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(SealedSecretUnreadableError);
    const error = thrown as SealedSecretUnreadableError;
    expect(error.reason).toBe('key-mismatch');
    expect(error.keyId).toBe(ACTIVE_KEY_ID);
    expect(error.message).toContain('MASTER_ENCRYPTION_KEYS_RETIRED');
    expect(error.message).not.toContain('Unsupported state');
  });

  it('says nothing a key could be rebuilt from, in either message', () => {
    // Golden rule §2 #5: these messages are logged in full and reach an operator's console. A label is not
    // key material; the key is.
    const key = process.env.MASTER_ENCRYPTION_KEY ?? '';
    const malformed = new SealedSecretUnreadableError('k1', 'malformed').message;
    const mismatch = new SealedSecretUnreadableError('k1').message;

    expect(key.length).toBeGreaterThan(0);
    expect(malformed).not.toContain(key);
    expect(mismatch).not.toContain(key);
  });
});

describe('secretsMatch', () => {
  it('matches identical secrets and rejects differing ones', () => {
    expect(secretsMatch('abc', 'abc')).toBe(true);
    expect(secretsMatch('abc', 'abd')).toBe(false);
    expect(secretsMatch('abc', 'abcd')).toBe(false);
  });
});
