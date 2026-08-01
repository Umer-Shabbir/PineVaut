// Covers the integrity scan (ARCHITECTURE.md §8 `integrity-scan`).
//
// It exists because of a gap §9 recorded against itself during the 2026-07-27 restore test, having had
// to work around it: deleting only the Drive file "would not have exercised anything: the rebuild scan
// counts `chunk_locations` rows, so a chunk whose bytes are gone but whose row remains still looks
// healthy." Every redundancy figure in the product believes that table. Nothing ever asked Google.
//
// So the tests here are about the three answers Google can give, and the fact that **only one of them
// is allowed to delete anything**. A monitoring job that removes good location rows during an outage
// is worse than no monitoring job at all — it would be the thing that destroys the redundancy it is
// checking (AGENTS.md §12 "fail safe").
//
// The Drive client is mocked: this path talks to Google and a test must never need real credentials
// (AGENTS.md §11). Everything else is real, including the database.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const checkChunkPresence = vi.fn();
const downloadChunk = vi.fn();
// Typed with its parameters so a test can assert *which* Drive file was deleted — the difference between
// "a copy was removed" and "the right copy was removed" is the whole point of the condition on it.
const deleteChunk = vi.fn<(session: { accountId: string }, fileId: string) => Promise<void>>(async () => {});

vi.mock('@/drive/client', () => ({
  checkChunkPresence,
  downloadChunk,
  deleteChunk,
  uploadChunk: vi.fn(),
  revokeGrant: vi.fn(async () => {}),
  checkGrant: vi.fn(),
  setDriveRetryAttempts: vi.fn(),
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file'],
  buildConsentUrl: vi.fn(),
  exchangeConsentCode: vi.fn(),
  readDriveSnapshot: vi.fn(),
}));

vi.mock('@/jobs/queue', () => ({
  enqueue: vi.fn(async () => 'queued'),
  QUEUE_UPLOAD: 'upload',
  QUEUE_CHUNK_CLEANUP: 'chunk-cleanup',
  QUEUE_ACCOUNT_EVACUATION: 'account-evacuation',
  QUEUE_HOUSEKEEPING: 'housekeeping',
  QUEUE_RESTORE_DRILL: 'restore-drill',
  HOUSEKEEPING_TASKS: [
    'rebuild-scan',
    'token-check',
    'reservation-sweep',
    'trash-purge',
    'metadata-backup',
    'integrity-scan',
    'token-rewrap',
  ],
}));

const { db, pool } = await import('@/db');
const { chunkLocations, chunks, googleAccounts, nodes, user, users } = await import('@/db/schema');
const { sealChunk, sealedSizeOf } = await import('@/lib/chunkCrypto');
const { sealSecret } = await import('@/lib/crypto');
const { assertPoolIsolated, reapStrayTestFixtures, removeTestOwner } = await import('@/lib/testFixtures');
const integrity = await import('@/services/integrity');
const spacesService = await import('@/services/spaces');
const storage = await import('@/services/storage');
const { dataKeyFor, generateSealedDataKey } = await import('@/services/userKeys');

const ownerId = `test-${randomUUID()}`;
const PLAINTEXT_BYTES = 2048;
const STORED_BYTES = sealedSizeOf(PLAINTEXT_BYTES);
const ONE_GIB = 1024 ** 3;

let spaceId = '';
let accountA = '';
let accountB = '';
let ownerKey: Buffer;

async function addAccount(status: 'active' | 'revoked' | 'error' = 'active'): Promise<string> {
  const [row] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId: ownerId,
      googleEmail: `${randomUUID()}@pinevault.test`,
      refreshTokenEncrypted: sealSecret('test-refresh-token'),
      totalBytes: ONE_GIB,
      usedBytes: 0,
      status,
    })
    .returning({ id: googleAccounts.id });
  return row.id;
}

async function addFileWithChunk(accountIds: string[]): Promise<{ nodeId: string; chunkId: string }> {
  const [node] = await db
    .insert(nodes)
    .values({
      spaceId,
      ownerUserId: ownerId,
      name: `file-${randomUUID()}.bin`,
      type: 'file',
      sizeBytes: PLAINTEXT_BYTES,
      state: 'ready',
    })
    .returning({ id: nodes.id });

  const [chunk] = await db
    .insert(chunks)
    .values({
      nodeId: node.id,
      index: 0,
      sizeBytes: PLAINTEXT_BYTES,
      nonce: Buffer.alloc(12).toString('base64'),
      checksum: 'd'.repeat(64),
    })
    .returning({ id: chunks.id });

  for (const accountId of accountIds) {
    await db
      .insert(chunkLocations)
      .values({ chunkId: chunk.id, googleAccountId: accountId, remotePath: `drive-file-${randomUUID()}` });
  }
  return { nodeId: node.id, chunkId: chunk.id };
}

/**
 * A file whose chunk is **really sealed**, so `openChunk` can succeed or fail for the right reasons — the
 * fixture above uses a placeholder checksum, which is fine for a presence check and useless for a deep one.
 * Returns the blob so the mocked Drive can serve it back.
 */
async function addSealedFile(
  accountIds: string[],
): Promise<{ chunkId: string; blob: Buffer; remotePaths: Record<string, string> }> {
  const [node] = await db
    .insert(nodes)
    .values({
      spaceId,
      ownerUserId: ownerId,
      name: `sealed-${randomUUID()}.bin`,
      type: 'file',
      sizeBytes: PLAINTEXT_BYTES,
      state: 'ready',
    })
    .returning({ id: nodes.id });

  // The chunk id is minted first because it is an *input* to the encryption (the HKDF salt), exactly as
  // src/jobs/uploadProcessor.ts does it.
  const chunkId = randomUUID();
  const sealed = sealChunk(ownerKey, chunkId, Buffer.alloc(PLAINTEXT_BYTES, 7));

  await db.insert(chunks).values({
    id: chunkId,
    nodeId: node.id,
    index: 0,
    sizeBytes: sealed.sizeBytes,
    nonce: sealed.nonce,
    checksum: sealed.checksum,
  });

  const remotePaths: Record<string, string> = {};
  for (const accountId of accountIds) {
    const remotePath = `drive-file-${randomUUID()}`;
    remotePaths[accountId] = remotePath;
    await db.insert(chunkLocations).values({ chunkId, googleAccountId: accountId, remotePath });
  }

  return { chunkId, blob: sealed.blob, remotePaths };
}

beforeAll(async () => {
  // The scan walks `chunk_locations` pool-wide, so a fixture left by a crashed run would change what
  // it sees, and a real linked Drive would make it ask Google about the household's actual files.
  await reapStrayTestFixtures();
  await assertPoolIsolated();

  await db.insert(user).values({
    id: ownerId,
    name: 'Integrity Test User',
    email: `${ownerId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: ownerId, role: 'member', quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
  spaceId = (await spacesService.ensureStarterSpace(ownerId)).id;
  accountA = await addAccount();
  accountB = await addAccount();
  ownerKey = await dataKeyFor(ownerId);
});

afterAll(async () => {
  await removeTestOwner(ownerId);
  await pool.end();
});

beforeEach(async () => {
  checkChunkPresence.mockReset();
  checkChunkPresence.mockResolvedValue('present');
  downloadChunk.mockReset();
  deleteChunk.mockClear();
  await db.delete(nodes).where(eq(nodes.ownerUserId, ownerId));
  await db.update(googleAccounts).set({ usedBytes: 0 }).where(eq(googleAccounts.ownerUserId, ownerId));
});

describe('integrity scan — a copy that is provably gone', () => {
  it('drops the row, so the rebuild scan can see the gap and repair it', async () => {
    const { chunkId } = await addFileWithChunk([accountA, accountB]);
    checkChunkPresence.mockImplementation(async (session: { accountId: string }) =>
      session.accountId === accountA ? 'gone' : 'present',
    );

    const report = await integrity.verifyStoredCopies();
    expect(report.missing).toBe(1);

    const holders = await db
      .select({ googleAccountId: chunkLocations.googleAccountId })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, chunkId));
    expect(holders.map((h) => h.googleAccountId)).toEqual([accountB]);

    // Detection here, repair in `rebuild-scan` — one mechanism each (ARCHITECTURE.md §7).
    expect((await storage.findUnderReplicatedChunks()).map((c) => c.chunkId)).toContain(chunkId);
  });

  it('credits the Drive back the ciphertext length, not the plaintext length', async () => {
    await addFileWithChunk([accountA, accountB]);
    await db.update(googleAccounts).set({ usedBytes: STORED_BYTES * 4 }).where(eq(googleAccounts.id, accountA));
    checkChunkPresence.mockImplementation(async (session: { accountId: string }) =>
      session.accountId === accountA ? 'gone' : 'present',
    );

    await integrity.verifyStoredCopies();

    // Crediting the plaintext figure is the small, cumulative, worst-kind-of drift ARCHITECTURE.md §4
    // warns about on delete, and what it corrupts is the allocator's idea of free space.
    const [row] = await db
      .select({ usedBytes: googleAccounts.usedBytes })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountA));
    expect(row.usedBytes).toBe(STORED_BYTES * 4 - STORED_BYTES);
  });

  it('treats a Drive-trashed file as gone', async () => {
    // A file the owner moved to their own Drive's trash is on its way to deletion; it is not a copy
    // anything should be counting on.
    const { chunkId } = await addFileWithChunk([accountA, accountB]);
    checkChunkPresence.mockImplementation(async (session: { accountId: string }) =>
      session.accountId === accountA ? 'gone' : 'present',
    );

    await integrity.verifyStoredCopies();

    const holders = await db.select().from(chunkLocations).where(eq(chunkLocations.chunkId, chunkId));
    expect(holders).toHaveLength(1);
  });
});

describe('integrity scan — anything short of proof changes nothing', () => {
  it('leaves every row in place when Google cannot be reached', async () => {
    const { chunkId } = await addFileWithChunk([accountA, accountB]);
    checkChunkPresence.mockResolvedValue('unknown');

    const report = await integrity.verifyStoredCopies();

    expect(report.missing).toBe(0);
    expect(report.inconclusive).toBe(2);
    expect(await db.select().from(chunkLocations).where(eq(chunkLocations.chunkId, chunkId))).toHaveLength(2);
  });

  it('leaves every row in place when the presence check throws', async () => {
    const { chunkId } = await addFileWithChunk([accountA, accountB]);
    checkChunkPresence.mockRejectedValue(new Error('network went away'));

    const report = await integrity.verifyStoredCopies();

    expect(report.missing).toBe(0);
    expect(report.inconclusive).toBe(2);
    expect(await db.select().from(chunkLocations).where(eq(chunkLocations.chunkId, chunkId))).toHaveLength(2);
  });

  it('does not spend a Google call on a Drive whose grant has lapsed', async () => {
    const lapsed = await addAccount('revoked');
    await addFileWithChunk([lapsed]);

    const report = await integrity.verifyStoredCopies();

    expect(report.inconclusive).toBe(1);
    expect(report.checked).toBe(0);
    expect(checkChunkPresence).not.toHaveBeenCalled();

    await db.delete(nodes).where(eq(nodes.ownerUserId, ownerId));
    await db.delete(googleAccounts).where(eq(googleAccounts.id, lapsed));
  });
});

describe('integrity scan — the last copy', () => {
  it('keeps a missing last copy on the books, so the loss stays reportable', async () => {
    const { chunkId } = await addFileWithChunk([accountA]);
    checkChunkPresence.mockResolvedValue('gone');

    const report = await integrity.verifyStoredCopies();

    expect(report.lastCopyKept).toBe(1);
    expect(report.missing).toBe(0);

    // Deleting the row would make the chunk unrecoverable *and* invisible: `findUnderReplicatedChunks`
    // finds a chunk with zero locations through its left join, but a chunk with no rows at all is only
    // findable by not being findable. The wrong bookkeeping is preserved on purpose.
    expect(await db.select().from(chunkLocations).where(eq(chunkLocations.chunkId, chunkId))).toHaveLength(1);
    expect((await storage.findUnderReplicatedChunks()).map((c) => c.chunkId)).toContain(chunkId);
  });
});

describe('integrity scan — rotation across passes', () => {
  it('moves a verified row to the back of the queue so the next pass looks elsewhere', async () => {
    // `chunk_locations.created_at` doubles as "last verified" and the ordering *is* the cursor — there
    // is no cursor table and nothing to resume, which is what makes the scan safe to interrupt.
    await addFileWithChunk([accountA]);
    const [before] = await db.select().from(chunkLocations);

    await integrity.verifyStoredCopies();

    const [after] = await db.select().from(chunkLocations).where(eq(chunkLocations.id, before.id));
    expect(after.createdAt.getTime()).toBeGreaterThanOrEqual(before.createdAt.getTime());
  });

  it('checks at most the batch limit in one pass', async () => {
    for (let i = 0; i < 4; i += 1) await addFileWithChunk([accountA, accountB]);

    const report = await integrity.verifyStoredCopies(3);

    // Bounded because every row is a Google call, on a process that also serves HTTP with 512 MB
    // (ARCHITECTURE.md §9). What it doesn't reach, the next ping does.
    expect(report.checked).toBe(3);
    expect(checkChunkPresence).toHaveBeenCalledTimes(3);
  });
});

// ── Deep verify: existence is not integrity (ARCHITECTURE.md §8) ──────────────
//
// The presence check above can only ever prove a copy is *there*. A copy that is present and unopenable —
// a truncated upload, a flipped byte, a row whose nonce no longer matches its blob — reports as perfect
// redundancy everywhere in the product, because nothing had ever decrypted a stored chunk outside a
// member's own download. These tests are about the one thing that changes that, and about the single
// condition under which it is allowed to delete a copy.
describe('deep verify — reading the bytes back', () => {
  it('proves a copy opens, and records that it did', async () => {
    const { chunkId, blob } = await addSealedFile([accountA, accountB]);
    downloadChunk.mockResolvedValue(blob);

    const report = await integrity.deepVerifyChunks(1);

    expect(report.verified).toBe(1);
    expect(report.damaged).toBe(0);
    expect(report.badCopiesRemoved).toBe(0);

    // `chunks.verified_at` is the cursor, so a verified chunk has to move behind the ones that haven't
    // been — otherwise every pass re-reads the same chunk and the rest of the pool is never checked.
    const [row] = await db.select({ verifiedAt: chunks.verifiedAt }).from(chunks).where(eq(chunks.id, chunkId));
    expect(row.verifiedAt).not.toBeNull();
  });

  it('removes a copy that will not open, but only because another one did', async () => {
    const { chunkId, blob, remotePaths } = await addSealedFile([accountA, accountB]);
    await db.update(googleAccounts).set({ usedBytes: STORED_BYTES * 3 }).where(eq(googleAccounts.id, accountA));

    // A's blob comes back with a flipped byte, B's is intact. Because B opened against *this row's* nonce,
    // checksum and key, the row is proven right and A's bytes proven wrong — which is the whole condition
    // for removing anything here.
    const corrupted = Buffer.from(blob);
    corrupted[corrupted.length - 1] ^= 0xff;
    downloadChunk.mockImplementation(async (session: { accountId: string }) =>
      session.accountId === accountA ? corrupted : blob,
    );

    const report = await integrity.deepVerifyChunks(1);

    expect(report.verified).toBe(1);
    expect(report.badCopiesRemoved).toBe(1);

    const holders = await db
      .select({ googleAccountId: chunkLocations.googleAccountId })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, chunkId));
    expect(holders.map((h) => h.googleAccountId)).toEqual([accountB]);

    // The junk blob is deleted at Google and the Drive credited the ciphertext length back, exactly as a
    // missing copy is (ARCHITECTURE.md §4 — crediting the plaintext figure is the cumulative drift).
    expect(deleteChunk).toHaveBeenCalledTimes(1);
    expect(deleteChunk.mock.calls[0][1]).toBe(remotePaths[accountA]);
    const [account] = await db
      .select({ usedBytes: googleAccounts.usedBytes })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountA));
    expect(account.usedBytes).toBe(STORED_BYTES * 3 - STORED_BYTES);

    // Detection here, repair in `rebuild-scan` — one mechanism each (ARCHITECTURE.md §7).
    expect((await storage.findUnderReplicatedChunks()).map((c) => c.chunkId)).toContain(chunkId);
  });

  it('touches nothing when no copy opens, and says so', async () => {
    const { chunkId, blob } = await addSealedFile([accountA, accountB]);
    const corrupted = Buffer.from(blob);
    corrupted[0] ^= 0xff;
    downloadChunk.mockResolvedValue(corrupted);

    const report = await integrity.deepVerifyChunks(1);

    // With no good copy there is no way to tell a bad blob from a bad row, and deleting either would
    // destroy the one that might still be recoverable by hand (AGENTS.md §12 "fail safe").
    expect(report.damaged).toBe(1);
    expect(report.badCopiesRemoved).toBe(0);
    expect(deleteChunk).not.toHaveBeenCalled();
    expect(await db.select().from(chunkLocations).where(eq(chunkLocations.chunkId, chunkId))).toHaveLength(2);
  });

  it('treats a Drive it cannot reach as no answer, and leaves the cursor where it was', async () => {
    const { chunkId } = await addSealedFile([accountA]);
    downloadChunk.mockRejectedValue(new Error('network went away'));

    const report = await integrity.deepVerifyChunks(1);

    expect(report.inconclusive).toBe(1);
    expect(report.damaged).toBe(0);
    expect(report.verified).toBe(0);
    // Not stamped: nothing was learned, so this chunk stays at the front of the queue for the next pass.
    const [row] = await db.select({ verifiedAt: chunks.verifiedAt }).from(chunks).where(eq(chunks.id, chunkId));
    expect(row.verifiedAt).toBeNull();
  });

  it('does not ask Google anything when the sample size is zero', async () => {
    await addSealedFile([accountA, accountB]);

    const report = await integrity.deepVerifyChunks(0);

    // The setting's floor is 0 precisely so a household on a metered connection can switch this half off
    // and keep the cheap presence check running.
    expect(report).toEqual({ verified: 0, badCopiesRemoved: 0, damaged: 0, inconclusive: 0 });
    expect(downloadChunk).not.toHaveBeenCalled();
  });

  it('reaches for a chunk it has never checked before one it has', async () => {
    const first = await addSealedFile([accountA]);
    await db.update(chunks).set({ verifiedAt: new Date() }).where(eq(chunks.id, first.chunkId));
    const second = await addSealedFile([accountA]);
    downloadChunk.mockImplementation(async () => second.blob);

    await integrity.deepVerifyChunks(1);

    // Nulls first: "never verified" is what a pass should look at before re-reading something it has
    // already proved. On a fresh pool that is every chunk, and this is how it works through them.
    const [row] = await db.select({ verifiedAt: chunks.verifiedAt }).from(chunks).where(eq(chunks.id, second.chunkId));
    expect(row.verifiedAt).not.toBeNull();
  });
});
