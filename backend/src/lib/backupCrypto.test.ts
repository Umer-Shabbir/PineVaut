// Covers the metadata backup's envelope (src/lib/backupCrypto.ts, ARCHITECTURE.md §6, §9).
//
// This is the one sealing layer whose IV travels with its ciphertext, and the reason is the whole point of
// the feature: the file exists to be readable when the database is gone, so an IV in the database would make
// it useless exactly when it is needed. That makes two properties worth testing rather than assuming —
// **it opens with nothing but the environment's key**, and **it refuses anything it cannot prove is intact**,
// because a restore proceeding from a half-readable index is worse than one that stops.
//
// A pure unit test: no database, no Drive, no server (AGENTS.md §12 — prefer checks that exit on their own).
import { describe, expect, it } from 'vitest';
import { ACTIVE_KEY_ID } from '@/lib/keyring';
import { backupKeyIdOf, openBackup, sealBackup } from '@/lib/backupCrypto';

const DUMP = {
  format: 1,
  createdAt: '2026-07-28T09:00:00.000Z',
  tables: {
    // Deliberately the shape that matters: a chunk's nonce is the thing that cannot be recovered from
    // anywhere else, so a round trip that mangled it would be a silent total loss.
    chunks: [{ id: 'c1', nonce: 'YWJjZGVmZ2hpamts', checksum: 'a'.repeat(64), keyId: ACTIVE_KEY_ID }],
  },
};

describe('sealBackup / openBackup', () => {
  it('round-trips a dump with nothing but the key from the environment', () => {
    expect(openBackup(sealBackup(DUMP))).toEqual(DUMP);
  });

  it('names the key it was sealed with, in the clear, without opening it', () => {
    // The label is not key material (src/lib/keyring.ts) and a restore has to know which key to ask for —
    // especially part-way through a rotation, when a household legitimately has two.
    expect(backupKeyIdOf(sealBackup(DUMP))).toBe(ACTIVE_KEY_ID);
  });

  it('produces something that is not the plaintext', () => {
    const sealed = sealBackup(DUMP);
    // Sanity, and cheap: the nonce a restore depends on must not be sitting in the file in the clear.
    expect(sealed.toString('utf8')).not.toContain('YWJjZGVmZ2hpamts');
    expect(sealed.toString('utf8')).not.toContain('"chunks"');
  });

  it('compresses, so a household-sized index stays small enough to keep anywhere', () => {
    const many = { format: 1, tables: { chunks: Array.from({ length: 500 }, () => DUMP.tables.chunks[0]) } };
    // Repetitive JSON is what this actually is, and gzip before encryption is why the file an admin has to
    // store is kilobytes rather than megabytes.
    expect(sealBackup(many).length).toBeLessThan(JSON.stringify(many).length / 4);
  });
});

describe('openBackup — refusing what it cannot prove', () => {
  it('refuses a file that is not one of ours, by name rather than by decryption failure', () => {
    // A GCM authentication failure is an awful way to learn you picked the wrong file off a USB stick.
    expect(() => openBackup(Buffer.from('just some other file'))).toThrow(/not a PineVault metadata backup/);
  });

  it('refuses a truncated file', () => {
    const sealed = sealBackup(DUMP);
    expect(() => openBackup(sealed.subarray(0, 12))).toThrow(/truncated/);
  });

  it('refuses a modified one, and says which key it tried', () => {
    const sealed = sealBackup(DUMP);
    sealed[sealed.length - 1] ^= 0xff;
    expect(() => openBackup(sealed)).toThrow(new RegExp(`would not open with the key labelled "${ACTIVE_KEY_ID}"`));
  });

  it('refuses one sealed under a key this environment does not have', () => {
    const sealed = sealBackup(DUMP);
    // Rewrite the label in place to name a key the keyring has never heard of — the shape a restore takes
    // on a fresh host whose environment has not been given the old key yet. The message has to name the
    // label and the variable, because that is the fix (src/lib/keyring.ts).
    const forged = Buffer.concat([
      sealed.subarray(0, 7),
      Buffer.from([2]),
      Buffer.from('zz', 'utf8'),
      sealed.subarray(8 + ACTIVE_KEY_ID.length),
    ]);
    expect(() => openBackup(forged)).toThrow(/No encryption key labelled "zz"/);
  });
});
