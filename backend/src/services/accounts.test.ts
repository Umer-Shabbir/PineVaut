// Covers taking a Drive out of the pool (Screens.md Screen 12) — one of the places AGENTS.md §12
// calls dangerous, because getting it wrong either 500s on a foreign key or quietly leaves a family's
// files with a single copy.
//
// The Drive client is mocked: these paths move bytes between Google accounts, and a test must never
// need real credentials (AGENTS.md §11). Everything else is real, including the database, so the
// `ON DELETE RESTRICT` on `chunk_locations` that makes this operation delicate is actually in play.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const uploadChunk = vi.fn(async () => `drive-file-${randomUUID()}`);
const downloadChunk = vi.fn();
const deleteChunk = vi.fn(async () => {});
const revokeGrant = vi.fn(async () => {});

vi.mock('@/drive/client', () => ({
  uploadChunk,
  downloadChunk,
  deleteChunk,
  revokeGrant,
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
}));

const { db, pool } = await import('@/db');
const { chunkLocations, chunks, googleAccounts, nodes, user, users } = await import('@/db/schema');
const { sealedSizeOf } = await import('@/lib/chunkCrypto');
const { sealSecret } = await import('@/lib/crypto');
const { ConflictError } = await import('@/lib/errors');
const { assertPoolIsolated, reapStrayTestFixtures, removeTestOwner } = await import(
  '@/lib/testFixtures'
);
const accountsService = await import('@/services/accounts');
const storage = await import('@/services/storage');
const spacesService = await import('@/services/spaces');
const { generateSealedDataKey } = await import('@/services/userKeys');

const ownerId = `test-${randomUUID()}`;
const PLAINTEXT_BYTES = 4096;
const STORED_BYTES = sealedSizeOf(PLAINTEXT_BYTES);
const ONE_GIB = 1024 ** 3;

let spaceId = '';
/** Drives A and B hold the two copies; C is the spare the evacuation can move a copy onto. */
let accountA = '';
let accountB = '';
let accountC = '';
let chunkId = '';

async function addAccount(totalBytes: number, usedBytes: number): Promise<string> {
  const [row] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId: ownerId,
      googleEmail: `${randomUUID()}@pinevault.test`,
      refreshTokenEncrypted: sealSecret('test-refresh-token'),
      totalBytes,
      usedBytes,
      status: 'active',
    })
    .returning({ id: googleAccounts.id });
  return row.id;
}

/** One file, one chunk, one copy on each of the two given accounts — the shipped 2-copy shape. */
async function addStoredFile(accountIds: string[]): Promise<{ nodeId: string; chunkId: string }> {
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
      checksum: 'a'.repeat(64),
    })
    .returning({ id: chunks.id });

  for (const accountId of accountIds) {
    await db.insert(chunkLocations).values({
      chunkId: chunk.id,
      googleAccountId: accountId,
      remotePath: `drive-file-${randomUUID()}`,
    });
  }

  return { nodeId: node.id, chunkId: chunk.id };
}

beforeAll(async () => {
  // These tests assert on pool-wide counts — "removing this would leave too few Drives" is only
  // meaningful if the pool is what this file put in it. A crashed earlier run leaves synthetic accounts
  // behind that quietly invalidate that (src/lib/testFixtures.ts).
  await reapStrayTestFixtures();
  // A real linked Drive is not a stray fixture and is never deleted, so it has to be refused instead.
  await assertPoolIsolated();

  await db.insert(user).values({
    id: ownerId,
    name: 'Accounts Test User',
    email: `${ownerId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: ownerId, role: 'admin', quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
  spaceId = (await spacesService.ensureStarterSpace(ownerId)).id;

  accountA = await addAccount(ONE_GIB, STORED_BYTES);
  accountB = await addAccount(ONE_GIB, STORED_BYTES);
  ({ chunkId } = await addStoredFile([accountA, accountB]));
});

afterAll(async () => {
  // Nodes go before accounts: chunks cascade from nodes and chunk_locations from chunks, which is what
  // has to clear before google_accounts (ON DELETE RESTRICT) will release.
  await removeTestOwner(ownerId);
  await pool.end();
});

beforeEach(() => {
  uploadChunk.mockClear();
  downloadChunk.mockClear();
  deleteChunk.mockClear();
  revokeGrant.mockClear();
  enqueue.mockClear();
  downloadChunk.mockResolvedValue(Buffer.alloc(STORED_BYTES));
});

async function accountExists(id: string): Promise<boolean> {
  const rows = await db.select({ id: googleAccounts.id }).from(googleAccounts).where(eq(googleAccounts.id, id));
  return rows.length === 1;
}

async function statusOf(id: string): Promise<string> {
  const [row] = await db
    .select({ status: googleAccounts.status })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, id));
  return row.status;
}

async function copiesOn(id: string): Promise<number> {
  const rows = await db
    .select({ id: chunkLocations.id })
    .from(chunkLocations)
    .where(eq(chunkLocations.googleAccountId, id));
  return rows.length;
}

describe('listAccounts', () => {
  it('says which member linked each Drive', async () => {
    // Removing a member is refused while a Drive of theirs is still pooled (src/services/members.ts),
    // and the confirmation has to say so before the admin types anything — which it can only do if the
    // listing identifies the owner rather than just naming them.
    const rows = await accountsService.listAccounts();
    const mine = rows.filter((row) => row.ownerUserId === ownerId);

    expect(mine.length).toBeGreaterThan(0);
    expect(mine.map((row) => row.id)).toContain(accountA);
  });
});

describe('preflightRemoval — what the pool would have to absorb', () => {
  it('measures what PineVault stores there, not the Drive’s own usage', async () => {
    // The distinction that matters: `used_bytes` starts from Drive's about.get at link time, so an
    // owner's personal files are in it. Only our own copies ever have to be rebuilt.
    await db.update(googleAccounts).set({ usedBytes: 500 * 1024 ** 2 }).where(eq(googleAccounts.id, accountA));

    const preflight = await accountsService.preflightRemoval(accountA);

    expect(preflight.copies).toBe(1);
    expect(preflight.storedBytes).toBe(STORED_BYTES);

    await db.update(googleAccounts).set({ usedBytes: STORED_BYTES }).where(eq(googleAccounts.id, accountA));
  });

  it('reports an untouched Drive as costing the pool nothing to lose', async () => {
    const spare = await addAccount(ONE_GIB, 0);
    const preflight = await accountsService.preflightRemoval(spare);

    expect(preflight.copies).toBe(0);
    expect(preflight.storedBytes).toBe(0);
    expect(preflight.hasRoom).toBe(true);

    await db.delete(googleAccounts).where(eq(googleAccounts.id, spare));
  });
});

describe('beginAccountRemoval — refusals', () => {
  it('refuses to shrink the pool below the number of Drives redundancy needs', async () => {
    // Only A and B exist and both hold a copy, so removing either leaves one Drive — there is nowhere
    // for a second copy to live, however much space the survivor has (ARCHITECTURE.md §7).
    await expect(accountsService.beginAccountRemoval(accountA)).rejects.toBeInstanceOf(ConflictError);
    await expect(accountsService.beginAccountRemoval(accountA)).rejects.toThrow(/different ones/);
    expect(await accountExists(accountA)).toBe(true);
    expect(await copiesOn(accountA)).toBe(1);
  });

  it('refuses when the remaining Drives have no room to rebuild what is leaving', async () => {
    // Enough Drives to satisfy the count rule, so this isolates the space rule: B is filled to its
    // limit and the extra one arrives full, leaving the pool nowhere to put a rebuilt copy.
    const full = await addAccount(STORED_BYTES, STORED_BYTES);
    await db.update(googleAccounts).set({ usedBytes: ONE_GIB }).where(eq(googleAccounts.id, accountB));

    await expect(accountsService.beginAccountRemoval(accountA)).rejects.toThrow(/does not have room/);
    expect(await accountExists(accountA)).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();

    await db.delete(googleAccounts).where(eq(googleAccounts.id, full));
    await db.update(googleAccounts).set({ usedBytes: STORED_BYTES }).where(eq(googleAccounts.id, accountB));
  });

  it('never deletes a row while copies are still on it, even when asked directly', async () => {
    // The plain-language form of what the ON DELETE RESTRICT would otherwise surface as a 500.
    await expect(accountsService.finalizeAccountRemoval(accountA)).rejects.toBeInstanceOf(ConflictError);
    expect(await accountExists(accountA)).toBe(true);
  });
});

describe('beginAccountRemoval — accepted', () => {
  it('removes an empty Drive at once and hands its grant back to Google', async () => {
    const spare = await addAccount(ONE_GIB, 0);

    const outcome = await accountsService.beginAccountRemoval(spare);

    expect(outcome).toEqual({ status: 'removed' });
    expect(await accountExists(spare)).toBe(false);
    expect(revokeGrant).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('queues the rebuild for a Drive holding copies and keeps it in the pool meanwhile', async () => {
    accountC = await addAccount(ONE_GIB, 0);

    const outcome = await accountsService.beginAccountRemoval(accountA);

    expect(outcome).toEqual({ status: 'evacuating', copies: 1, storedBytes: STORED_BYTES });
    expect(enqueue).toHaveBeenCalledWith('account-evacuation', { googleAccountId: accountA });
    // Still listed, still holding its copy: the row cannot go until the queue has moved it.
    expect(await accountExists(accountA)).toBe(true);
    expect(await copiesOn(accountA)).toBe(1);
  });

  it('marks it as leaving, which is both the pill and the thing that stops new copies landing', async () => {
    // Set by the test above. Screen 10 shows it, and `chooseTargets` only writes to `active` accounts —
    // so this is what keeps the evacuation from being handed fresh work by every upload that picks it.
    expect(await statusOf(accountA)).toBe('leaving');

    const blob = Buffer.alloc(STORED_BYTES);
    const placements = await storage.placeChunk(randomUUID(), blob);

    expect(placements.map((p) => p.googleAccountId)).not.toContain(accountA);
  });

  it('refuses rather than reporting a departure the job runner would never carry out', async () => {
    // Back to active first, so this starts from a Drive that is not already on its way out.
    await db.update(googleAccounts).set({ status: 'active' }).where(eq(googleAccounts.id, accountA));
    enqueue.mockResolvedValueOnce(null);

    await expect(accountsService.beginAccountRemoval(accountA)).rejects.toThrow(/background worker/);
    expect(await accountExists(accountA)).toBe(true);
    // And it is put back: a Drive marked leaving with no job behind it would be both a lie and quietly
    // excluded from the pool it is still part of.
    expect(await statusOf(accountA)).toBe('active');
  });
});

describe('evacuateAccountCopies — no file drops below its copy count', () => {
  it('writes the replacement copy before removing the old one, and keeps the books straight', async () => {
    const before = await db
      .select({ usedBytes: googleAccounts.usedBytes })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountC));

    const remaining = await storage.evacuateAccountCopies(accountA);

    expect(remaining).toBe(0);
    expect(downloadChunk).toHaveBeenCalledTimes(1);
    expect(uploadChunk).toHaveBeenCalledTimes(1);

    // The chunk is on B and C now — two different Drives, exactly as before, and none of them A.
    const locations = await db
      .select({ googleAccountId: chunkLocations.googleAccountId })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, chunkId));
    const holders = locations.map((l) => l.googleAccountId).sort();
    expect(holders).toHaveLength(2);
    expect(holders).toEqual([accountB, accountC].sort());

    // C was charged the ciphertext length, which is what it actually spent.
    const after = await db
      .select({ usedBytes: googleAccounts.usedBytes })
      .from(googleAccounts)
      .where(eq(googleAccounts.id, accountC));
    expect(after[0].usedBytes - before[0].usedBytes).toBe(STORED_BYTES);
  });

  it('lets the emptied Drive leave', async () => {
    await accountsService.finalizeAccountRemoval(accountA);
    expect(await accountExists(accountA)).toBe(false);
  });

  it('transfers nothing when the Drive is already empty', async () => {
    const empty = await addAccount(ONE_GIB, 0);

    expect(await storage.evacuateAccountCopies(empty)).toBe(0);
    expect(downloadChunk).not.toHaveBeenCalled();
    expect(uploadChunk).not.toHaveBeenCalled();

    await db.delete(googleAccounts).where(eq(googleAccounts.id, empty));
  });

  it('refuses to strand a chunk when no eligible Drive is left to take a copy', async () => {
    // B holds the surviving copy and C holds the other; evacuating B would need a third Drive that
    // isn't already holding this chunk, and there isn't one. Refusing keeps both copies where they
    // are rather than dropping the file to one (ARCHITECTURE.md §7).
    await expect(storage.evacuateAccountCopies(accountB)).rejects.toBeInstanceOf(ConflictError);
    expect(await copiesOn(accountB)).toBe(1);
  });

  it('skips the transfer when the chunk already has enough copies elsewhere', async () => {
    // Three copies, one of them on the Drive that is leaving: the other two already satisfy the
    // guarantee, so this copy is surplus and should just be dropped — no download, no upload.
    const extra = await addAccount(ONE_GIB, 0);
    const spare = await addAccount(ONE_GIB, STORED_BYTES);
    const stored = await addStoredFile([accountB, extra, spare]);

    const remaining = await storage.evacuateAccountCopies(spare);

    expect(remaining).toBe(0);
    expect(downloadChunk).not.toHaveBeenCalled();
    expect(uploadChunk).not.toHaveBeenCalled();

    const holders = await db
      .select({ googleAccountId: chunkLocations.googleAccountId })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, stored.chunkId));
    expect(holders.map((h) => h.googleAccountId).sort()).toEqual([accountB, extra].sort());
  });
});
