// Covers the scheduled maintenance from ARCHITECTURE.md §8 — the rebuild scan, the token-expiry
// check and the abandoned-reservation sweep — plus the secret the cron endpoint is gated on.
//
// The Drive client is mocked throughout: every one of these paths talks to Google, and a test must
// never need real credentials (AGENTS.md §11). The database is real, so the queries that decide what
// is under-replicated or abandoned run against actual rows.
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const uploadChunk = vi.fn(async () => `drive-file-${randomUUID()}`);
const downloadChunk = vi.fn();
const deleteChunk = vi.fn(async () => {});
const revokeGrant = vi.fn(async () => {});
const checkGrant = vi.fn();
const checkChunkPresence = vi.fn();

vi.mock('@/drive/client', () => ({
  uploadChunk,
  downloadChunk,
  deleteChunk,
  revokeGrant,
  checkGrant,
  checkChunkPresence,
  setDriveRetryAttempts: vi.fn(),
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file'],
  buildConsentUrl: vi.fn(() => 'https://accounts.google.com/o/oauth2/v2/auth'),
  exchangeConsentCode: vi.fn(),
  readDriveSnapshot: vi.fn(),
}));

const enqueue = vi.fn(async () => 'queued-job-id' as string | null);

vi.mock('@/jobs/queue', () => ({
  enqueue,
  QUEUE_UPLOAD: 'upload',
  QUEUE_CHUNK_CLEANUP: 'chunk-cleanup',
  QUEUE_ACCOUNT_EVACUATION: 'account-evacuation',
  QUEUE_HOUSEKEEPING: 'housekeeping',
  QUEUE_RESTORE_DRILL: 'restore-drill',
  HOUSEKEEPING_TASKS: [
    'rebuild-scan',
    'token-check',
    'capacity-refresh',
    'eol-lifecycle',
    'reservation-sweep',
    'trash-purge',
    'metadata-backup',
    'integrity-scan',
    'token-rewrap',
  ],
}));

const { db, pool } = await import('@/db');
const { chunkLocations, chunks, googleAccounts, jobs, nodes, user, users } = await import('@/db/schema');
const { sealedSizeOf } = await import('@/lib/chunkCrypto');
const { sealSecret } = await import('@/lib/crypto');
const { assertPoolIsolated, reapStrayTestFixtures, removeTestOwner } = await import(
  '@/lib/testFixtures'
);
const storage = await import('@/services/storage');
const uploadService = await import('@/services/upload');
const accountLinks = await import('@/services/accountLinks');
const accountsService = await import('@/services/accounts');
const spacesService = await import('@/services/spaces');
const { generateSealedDataKey } = await import('@/services/userKeys');

const ownerId = `test-${randomUUID()}`;
const PLAINTEXT_BYTES = 2048;
const STORED_BYTES = sealedSizeOf(PLAINTEXT_BYTES);
const ONE_GIB = 1024 ** 3;

let spaceId = '';
let accountA = '';
let accountB = '';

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

async function addFile(state: 'pending' | 'ready' | 'error', createdAt?: Date): Promise<string> {
  const [node] = await db
    .insert(nodes)
    .values({
      spaceId,
      ownerUserId: ownerId,
      name: `file-${randomUUID()}.bin`,
      type: 'file',
      sizeBytes: PLAINTEXT_BYTES,
      state,
      ...(createdAt ? { createdAt } : {}),
    })
    .returning({ id: nodes.id });
  return node.id;
}

/**
 * A chunk with exactly the copies asked for — fewer than two is the under-replicated case. `index` is
 * explicit because `(node_id, index)` is unique: a file with two chunks needs two different ones.
 */
async function addChunk(nodeId: string, accountIds: string[], index = 0): Promise<string> {
  const [chunk] = await db
    .insert(chunks)
    .values({
      nodeId,
      index,
      sizeBytes: PLAINTEXT_BYTES,
      nonce: Buffer.alloc(12).toString('base64'),
      checksum: 'b'.repeat(64),
    })
    .returning({ id: chunks.id });

  for (const accountId of accountIds) {
    await db
      .insert(chunkLocations)
      .values({ chunkId: chunk.id, googleAccountId: accountId, remotePath: `drive-file-${randomUUID()}` });
  }
  return chunk.id;
}

beforeAll(async () => {
  // The rebuild scan and the allocator both read the whole pool, so a fixture account left behind by a
  // crashed run would change what these tests see (src/lib/testFixtures.ts).
  await reapStrayTestFixtures();
  // A real linked Drive is not a stray fixture and is never deleted, so it has to be refused instead.
  await assertPoolIsolated();

  await db.insert(user).values({
    id: ownerId,
    name: 'Housekeeping Test User',
    email: `${ownerId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: ownerId, role: 'member', quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
  spaceId = (await spacesService.ensureStarterSpace(ownerId)).id;
  accountA = await addAccount();
  accountB = await addAccount();
});

afterAll(async () => {
  await removeTestOwner(ownerId);
  await pool.end();
});

beforeEach(() => {
  uploadChunk.mockClear();
  downloadChunk.mockClear();
  checkGrant.mockClear();
  checkChunkPresence.mockClear();
  enqueue.mockClear();
  downloadChunk.mockResolvedValue(Buffer.alloc(STORED_BYTES));
  checkChunkPresence.mockResolvedValue('present');
});

describe('rebuild scan — ARCHITECTURE.md §7 "loss"', () => {
  it('finds a chunk that is down to one copy, and one that has lost every copy', async () => {
    const thin = await addFile('ready');
    const thinChunk = await addChunk(thin, [accountA]);
    const gone = await addFile('ready');
    const goneChunk = await addChunk(gone, []);

    const found = await storage.findUnderReplicatedChunks();
    const ids = found.map((c) => c.chunkId);

    expect(ids).toContain(thinChunk);
    // The one an inner join would have hidden — no locations at all, which is the worst case.
    expect(ids).toContain(goneChunk);
    expect(found.find((c) => c.chunkId === goneChunk)?.copies).toBe(0);

    await db.delete(nodes).where(inArray(nodes.id, [thin, gone]));
  });

  it('ignores a chunk that already has its copies', async () => {
    const healthy = await addFile('ready');
    const healthyChunk = await addChunk(healthy, [accountA, accountB]);

    const found = await storage.findUnderReplicatedChunks();
    expect(found.map((c) => c.chunkId)).not.toContain(healthyChunk);

    await db.delete(nodes).where(eq(nodes.id, healthy));
  });

  it('rebuilds a single-copy chunk back onto a second Drive and charges it', async () => {
    const thin = await addFile('ready');
    const thinChunk = await addChunk(thin, [accountA]);

    const report = await storage.rebuildUnderReplicatedChunks();

    expect(report.repaired).toBeGreaterThanOrEqual(1);
    expect(uploadChunk).toHaveBeenCalled();

    const holders = await db
      .select({ googleAccountId: chunkLocations.googleAccountId })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, thinChunk));
    expect(holders).toHaveLength(2);
    expect(holders.map((h) => h.googleAccountId)).toContain(accountB);

    await db.delete(nodes).where(eq(nodes.id, thin));
  });

  it('reports a chunk with no copy left rather than failing the whole pass', async () => {
    const gone = await addFile('ready');
    await addChunk(gone, []);

    // Nothing can rebuild bytes that exist nowhere; the pass must still finish and say so.
    const report = await storage.rebuildUnderReplicatedChunks();

    expect(report.unrecoverable).toBeGreaterThanOrEqual(1);
    expect(downloadChunk).not.toHaveBeenCalled();

    await db.delete(nodes).where(eq(nodes.id, gone));
  });
});

describe('pool redundancy counts — Screens.md Screen 9', () => {
  it('counts files, not chunks, and separates "gone" from "down to one copy"', async () => {
    // One file thin across two chunks — it must count once, not twice.
    const thin = await addFile('ready');
    await addChunk(thin, [accountA], 0);
    await addChunk(thin, [accountA], 1);
    // One file with a piece that exists nowhere. It is both unrecoverable *and* under-replicated,
    // which is what the overview subtracts so the admin isn't told about it twice.
    const lost = await addFile('ready');
    await addChunk(lost, []);
    // And one that is fine, to prove healthy files aren't swept into the figures.
    const healthy = await addFile('ready');
    await addChunk(healthy, [accountA, accountB]);

    const counts = await storage.countRedundancyGaps();

    expect(counts.underReplicatedFiles).toBe(2);
    expect(counts.unrecoverableFiles).toBe(1);

    await db.delete(nodes).where(inArray(nodes.id, [thin, lost, healthy]));
  });

  it('leaves a fully replicated file out of the figures entirely', async () => {
    // Asserted as a delta rather than an absolute zero: the counts are pool-wide, and a test that
    // demands a globally empty pool breaks confusingly the moment anything else leaves a row behind.
    const before = await storage.countRedundancyGaps();

    const healthy = await addFile('ready');
    await addChunk(healthy, [accountA, accountB]);

    expect(await storage.countRedundancyGaps()).toEqual(before);

    await db.delete(nodes).where(eq(nodes.id, healthy));
  });
});

describe('token-expiry check — ARCHITECTURE.md §5, §8', () => {
  it('marks a grant Google rejects as needing re-consent', async () => {
    checkGrant.mockResolvedValue('revoked');

    const report = await accountLinks.checkAccountGrants();

    expect(report.lapsed).toBeGreaterThanOrEqual(1);
    const [row] = await db
      .select({ status: googleAccounts.status })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountA));
    expect(row.status).toBe('revoked');
  });

  it('puts an account back to active once its grant works again', async () => {
    checkGrant.mockResolvedValue('ok');

    const report = await accountLinks.checkAccountGrants();

    expect(report.restored).toBeGreaterThanOrEqual(1);
    const [row] = await db
      .select({ status: googleAccounts.status })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountA));
    expect(row.status).toBe('active');
  });

  it('changes nothing when Google cannot be reached', async () => {
    // The failure mode that matters: a Google outage must not flip the whole pool to "expired".
    checkGrant.mockResolvedValue('unreachable');

    const report = await accountLinks.checkAccountGrants();

    expect(report.inconclusive).toBe(report.checked);
    expect(report.lapsed).toBe(0);
    expect(report.restored).toBe(0);
    const [row] = await db
      .select({ status: googleAccounts.status })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountA));
    expect(row.status).toBe('active');
  });

  it('leaves an errored account alone — its status is not about the grant', async () => {
    const errored = await addAccount('error');
    checkGrant.mockResolvedValue('ok');

    await accountLinks.checkAccountGrants();

    const [row] = await db
      .select({ status: googleAccounts.status })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, errored));
    expect(row.status).toBe('error');

    await db.delete(googleAccounts).where(eq(googleAccounts.id, errored));
  });

  /**
   * A stored token that will not decrypt (ARCHITECTURE.md §8 `token-check`, §6 "Rotating the master key").
   *
   * *This counted as `inconclusive` until 2026-07-29*, on the reasoning that a local key problem says nothing
   * about the grant — which was right about the cause and wrong about the consequence. The Drive stayed
   * `active`, so the allocator kept choosing it, and **every** upload in the household failed indefinitely
   * with a GCM error in the log. The job whose whole purpose is that a broken Drive surfaces on the Accounts
   * page rather than inside a member's failed upload was the thing holding it open.
   */
  it('marks a Drive whose stored token cannot be opened, instead of calling it inconclusive', async () => {
    const unreadable = await addAccount();
    // A well-formed envelope under the active label that this key did not seal — the exact shape a replaced
    // `MASTER_ENCRYPTION_KEY` leaves behind on every row written before the swap.
    await db
      .update(googleAccounts)
      .set({ refreshTokenEncrypted: `k1.${Buffer.alloc(64, 7).toString('base64')}` })
      .where(eq(googleAccounts.id, unreadable));
    checkGrant.mockResolvedValue('ok');

    const report = await accountLinks.checkAccountGrants();

    const [row] = await db
      .select({ status: googleAccounts.status })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, unreadable));
    // `revoked` is what the Accounts screen shows as "permission expired", and re-consent — the button it
    // offers — really is the remedy: a renewal rewrites both tokens under the key that is current now.
    expect(row.status).toBe('revoked');
    expect(report.lapsed).toBeGreaterThanOrEqual(1);
    // Google was never asked about this one; there was nothing to ask with.
    expect(checkGrant).not.toHaveBeenCalledWith(expect.stringContaining('AAAA'));

    await db.delete(googleAccounts).where(eq(googleAccounts.id, unreadable));
  });
});

describe('abandoned-reservation sweep — ARCHITECTURE.md §8', () => {
  it('removes a pending reservation whose transfer never finished, keeping only the reason', async () => {
    const stale = await addFile('pending', new Date(Date.now() - 48 * 60 * 60 * 1000));
    const [job] = await db
      .insert(jobs)
      .values({ type: 'upload', nodeId: stale, status: 'queued', progress: 0 })
      .returning({ id: jobs.id });

    const released = await uploadService.sweepAbandonedUploads();

    expect(released).toBeGreaterThanOrEqual(1);
    // *This asserted `state === 'error'` until 2026-07-29.* Nothing about a file the vault does not have is
    // kept now (ARCHITECTURE.md §3 "Write") — the row went from freeing the allowance by being excluded
    // from the used-bytes sum to freeing it by not existing.
    expect(await db.select({ state: nodes.state }).from(nodes).where(eq(nodes.id, stale))).toHaveLength(0);
    // What survives is the failure, not the file: a reason, and a row that names no node.
    const [jobRow] = await db
      .select({ status: jobs.status, error: jobs.error, nodeId: jobs.nodeId })
      .from(jobs)
      .where(eq(jobs.id, job.id));
    expect(jobRow.status).toBe('failed');
    expect(jobRow.error).toMatch(/didn't finish/);
    expect(jobRow.nodeId).toBeNull();
  });

  it('clears an `error` row left over from before failures stopped leaving one', async () => {
    const leftover = await addFile('error');

    await uploadService.sweepAbandonedUploads();

    // The converger for a database migrated across that change: each leftover row still occupies a name.
    expect(await db.select({ state: nodes.state }).from(nodes).where(eq(nodes.id, leftover))).toHaveLength(0);
  });

  it('leaves a reservation that is still within its window alone', async () => {
    const fresh = await addFile('pending');
    await db.insert(jobs).values({ type: 'upload', nodeId: fresh, status: 'queued', progress: 0 });

    await uploadService.sweepAbandonedUploads();

    const [node] = await db.select({ state: nodes.state }).from(nodes).where(eq(nodes.id, fresh));
    expect(node.state).toBe('pending');
  });
});

describe('Drive lifecycle — ARCHITECTURE.md §7 "Drive lifecycle"', () => {
  it('leaves a Drive with no end-of-life date alone', async () => {
    const untouched = await addAccount();

    const report = await accountsService.runEolLifecycle();

    expect(enqueue).not.toHaveBeenCalledWith('account-evacuation', expect.objectContaining({ googleAccountId: untouched }));

    const [row] = await db.select({ status: googleAccounts.status }).from(googleAccounts).where(eq(googleAccounts.id, untouched));
    expect(row.status).toBe('active');
    void report;

    await db.delete(googleAccounts).where(eq(googleAccounts.id, untouched));
  });

  it('starts evacuating a Drive whose end-of-life date has arrived and holds a copy', async () => {
    const departing = await addAccount();
    await db
      .update(googleAccounts)
      .set({ eolAt: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where(eq(googleAccounts.id, departing));
    const file = await addFile('ready');
    await addChunk(file, [departing, accountB]);

    const report = await accountsService.runEolLifecycle();

    expect(report.started).toBeGreaterThanOrEqual(1);
    const [row] = await db.select({ status: googleAccounts.status }).from(googleAccounts).where(eq(googleAccounts.id, departing));
    expect(row.status).toBe('leaving');

    await db.delete(nodes).where(eq(nodes.id, file));
    // The evacuation itself is the account-evacuation job's own concern (accountEvacuation.test.ts, if it
    // exists) — undo the "leaving" mark here rather than running that job, so this Drive can be dropped.
    await db.update(googleAccounts).set({ status: 'active' }).where(eq(googleAccounts.id, departing));
    await db.delete(googleAccounts).where(eq(googleAccounts.id, departing));
  });

  it('removes a due Drive outright when it already holds nothing', async () => {
    const empty = await addAccount();
    await db
      .update(googleAccounts)
      .set({ eolAt: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where(eq(googleAccounts.id, empty));

    const report = await accountsService.runEolLifecycle();

    expect(report.finished).toBeGreaterThanOrEqual(1);
    const rows = await db.select({ id: googleAccounts.id }).from(googleAccounts).where(eq(googleAccounts.id, empty));
    expect(rows).toHaveLength(0);
  });

  it('defers rather than throwing when the rest of the pool has no room to rebuild the copies', async () => {
    // The pool in this file is exactly two Drives, so removing one of them can never satisfy the replica
    // count — the same refusal `beginAccountRemoval` gives an admin pressing the button, caught here instead.
    const file = await addFile('ready');
    await addChunk(file, [accountA, accountB]);
    await db
      .update(googleAccounts)
      .set({ eolAt: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where(eq(googleAccounts.id, accountA));

    const report = await accountsService.runEolLifecycle();

    expect(report.deferred).toBeGreaterThanOrEqual(1);
    const [row] = await db.select({ status: googleAccounts.status }).from(googleAccounts).where(eq(googleAccounts.id, accountA));
    expect(row.status).toBe('active');

    await db.delete(nodes).where(eq(nodes.id, file));
    await db.update(googleAccounts).set({ eolAt: null }).where(eq(googleAccounts.id, accountA));
  });

  it('ignores a Drive already leaving the pool, rather than double-queuing its evacuation', async () => {
    const alreadyLeaving = await addAccount();
    await db
      .update(googleAccounts)
      .set({ eolAt: new Date(Date.now() - 24 * 60 * 60 * 1000), status: 'leaving' })
      .where(eq(googleAccounts.id, alreadyLeaving));
    enqueue.mockClear();

    await accountsService.runEolLifecycle();

    expect(enqueue).not.toHaveBeenCalledWith(
      'account-evacuation',
      expect.objectContaining({ googleAccountId: alreadyLeaving }),
    );

    await db.update(googleAccounts).set({ status: 'active' }).where(eq(googleAccounts.id, alreadyLeaving));
    await db.delete(googleAccounts).where(eq(googleAccounts.id, alreadyLeaving));
  });
});

describe('setAccountEol — ARCHITECTURE.md §7 "Drive lifecycle"', () => {
  it('sets and clears a planned end of life', async () => {
    const account = await addAccount();
    const date = new Date('2027-01-01T00:00:00Z');

    await accountsService.setAccountEol(account, date);
    let [row] = await db.select({ eolAt: googleAccounts.eolAt }).from(googleAccounts).where(eq(googleAccounts.id, account));
    expect(row.eolAt?.toISOString()).toBe(date.toISOString());

    await accountsService.setAccountEol(account, null);
    [row] = await db.select({ eolAt: googleAccounts.eolAt }).from(googleAccounts).where(eq(googleAccounts.id, account));
    expect(row.eolAt).toBeNull();

    await db.delete(googleAccounts).where(eq(googleAccounts.id, account));
  });

  it('refuses to set a date on a Drive already leaving the pool', async () => {
    const leaving = await addAccount();
    await db.update(googleAccounts).set({ status: 'leaving' }).where(eq(googleAccounts.id, leaving));

    await expect(accountsService.setAccountEol(leaving, new Date())).rejects.toThrow(/already leaving/);

    await db.delete(googleAccounts).where(eq(googleAccounts.id, leaving));
  });
});
