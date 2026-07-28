// Covers the chunk allocator and the pool's books — `AGENTS.md` §12 names "chunk/location mapping" as
// one of the places bugs are dangerous, and this is where that mapping is decided.
//
// The rule under the most scrutiny here is **refuse, don't degrade**: when fewer than `REPLICA_COUNT`
// Drives have room, a file must not be stored at all. A single copy looks stored and isn't survivable,
// so quietly accepting one would void ARCHITECTURE.md §7's guarantee with nobody finding out until a
// Drive was lost — which is exactly when nobody can do anything about it.
//
// The Drive client is mocked: these paths move bytes to Google and a test must never need real
// credentials (AGENTS.md §11). Everything else is real, including the database, so the allocator is
// choosing from actual rows.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const uploadChunk = vi.fn(async () => `drive-file-${randomUUID()}`);
const downloadChunk = vi.fn();
const deleteChunk = vi.fn(async () => {});

vi.mock('@/drive/client', () => ({
  uploadChunk,
  downloadChunk,
  deleteChunk,
  revokeGrant: vi.fn(async () => {}),
  checkGrant: vi.fn(),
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
    'key-rewrap',
  ],
}));

const { db, pool } = await import('@/db');
const { chunkLocations, chunks, googleAccounts, nodes, user, users } = await import('@/db/schema');
const { sealedSizeOf } = await import('@/lib/chunkCrypto');
const { sealSecret } = await import('@/lib/crypto');
const { ACTIVE_KEY_ID } = await import('@/lib/keyring');
const { ConflictError } = await import('@/lib/errors');
const { assertPoolIsolated, reapStrayTestFixtures, removeTestOwner } = await import(
  '@/lib/testFixtures'
);
const spacesService = await import('@/services/spaces');
const storage = await import('@/services/storage');
const { invalidateSettingsCache, resetSetting, updateSettings } = await import('@/services/settings');

const ownerId = `test-${randomUUID()}`;
const ONE_GIB = 1024 ** 3;
const PLAINTEXT_BYTES = 4096;
/** One chunk's worth of ciphertext — what a copy actually costs a Drive. */
const BLOB = Buffer.alloc(sealedSizeOf(PLAINTEXT_BYTES), 7);

let spaceId = '';

async function addAccount(freeBytes: number, status: 'active' | 'revoked' | 'error' = 'active'): Promise<string> {
  // Expressed as free space because that is what the allocator sorts on; `used_bytes` is pinned so the
  // arithmetic in each test reads as the thing being tested.
  const usedBytes = 10 * 1024 ** 2;
  const [row] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId: ownerId,
      googleEmail: `${randomUUID()}@pinevault.test`,
      refreshTokenEncrypted: sealSecret('test-refresh-token'),
      totalBytes: usedBytes + freeBytes,
      usedBytes,
      status,
    })
    .returning({ id: googleAccounts.id });
  return row.id;
}

async function usedBytesOf(accountId: string): Promise<number> {
  const [row] = await db
    .select({ usedBytes: googleAccounts.usedBytes })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, accountId));
  return row.usedBytes;
}

async function addNode(): Promise<string> {
  const [row] = await db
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
  return row.id;
}

beforeAll(async () => {
  // The allocator reads the *whole* `google_accounts` table on purpose, so every assertion here is
  // about a pool this file controls. A crashed earlier run leaves synthetic Drives behind that would
  // quietly change what "only one Drive has room" means (src/lib/testFixtures.ts).
  await reapStrayTestFixtures();
  // A real linked Drive is not a stray fixture and is never deleted, so it has to be refused instead.
  await assertPoolIsolated();

  await db.insert(user).values({
    id: ownerId,
    name: 'Storage Test User',
    email: `${ownerId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: ownerId, role: 'admin', quotaBytes: ONE_GIB });
  spaceId = (await spacesService.ensureStarterSpace(ownerId)).id;
});

afterAll(async () => {
  await removeTestOwner(ownerId);
  await pool.end();
});

beforeEach(async () => {
  uploadChunk.mockClear();
  downloadChunk.mockClear();
  deleteChunk.mockClear();
  downloadChunk.mockResolvedValue(BLOB);

  // Each test builds the pool it needs. Nodes go first: chunks cascade from them and chunk_locations
  // from chunks, and `chunk_locations` is ON DELETE RESTRICT against the accounts.
  await db.delete(nodes).where(eq(nodes.ownerUserId, ownerId));
  await db.delete(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerId));
});

describe('placeChunk — choosing where the copies go', () => {
  it('writes to the two Drives with the most free space', async () => {
    const roomy = await addAccount(10 * ONE_GIB);
    const middling = await addAccount(5 * ONE_GIB);
    const cramped = await addAccount(BLOB.length);

    const placements = await storage.placeChunk(randomUUID(), BLOB);

    expect(placements).toHaveLength(storage.REPLICA_COUNT);
    expect(placements.map((p) => p.googleAccountId).sort()).toEqual([roomy, middling].sort());
    expect(placements.map((p) => p.googleAccountId)).not.toContain(cramped);
  });

  it('never puts both copies on the same Drive', async () => {
    await addAccount(10 * ONE_GIB);
    await addAccount(10 * ONE_GIB);

    const placements = await storage.placeChunk(randomUUID(), BLOB);
    const distinct = new Set(placements.map((p) => p.googleAccountId));

    // Two rows naming one account would look like redundancy while being none — the whole point of
    // the exclusion in `chooseTargets` (ARCHITECTURE.md §7).
    expect(distinct.size).toBe(storage.REPLICA_COUNT);
    expect(uploadChunk).toHaveBeenCalledTimes(storage.REPLICA_COUNT);
    // Each copy gets its own remote name, so one Drive holding two chunks can tell them apart.
    const names = uploadChunk.mock.calls.map((call) => (call as unknown as [unknown, string])[1]);
    expect(new Set(names).size).toBe(storage.REPLICA_COUNT);
  });

  it('accepts a Drive with exactly enough room, and skips one a byte short', async () => {
    const exact = await addAccount(BLOB.length);
    const roomy = await addAccount(10 * ONE_GIB);
    await addAccount(BLOB.length - 1);

    const placements = await storage.placeChunk(randomUUID(), BLOB);

    expect(placements.map((p) => p.googleAccountId).sort()).toEqual([exact, roomy].sort());
  });
});

describe('placeChunk — refuse, don’t degrade', () => {
  it('refuses when only one Drive has room, and writes nothing at all', async () => {
    await addAccount(10 * ONE_GIB);
    await addAccount(BLOB.length - 1);

    await expect(storage.placeChunk(randomUUID(), BLOB)).rejects.toBeInstanceOf(ConflictError);
    // Not one copy on the roomy Drive: a half-stored file is the failure mode this rule exists for.
    expect(uploadChunk).not.toHaveBeenCalled();
  });

  it('says which limit stopped it, in words the member can act on', async () => {
    await addAccount(10 * ONE_GIB);

    await expect(storage.placeChunk(randomUUID(), BLOB)).rejects.toThrow(
      new RegExp(`${storage.REPLICA_COUNT} different Drives`),
    );
  });

  it("won't count a Drive whose permission has lapsed, however much room it has", async () => {
    await addAccount(10 * ONE_GIB);
    await addAccount(10 * ONE_GIB, 'revoked');

    // Two Drives, both with room, but only one we can actually write to. Counting the lapsed one
    // would place a "copy" that never lands (ARCHITECTURE.md §8 `token-check`).
    await expect(storage.placeChunk(randomUUID(), BLOB)).rejects.toBeInstanceOf(ConflictError);
    expect(uploadChunk).not.toHaveBeenCalled();
  });

  it('refuses an empty pool rather than treating it as a special case', async () => {
    await expect(storage.placeChunk(randomUUID(), BLOB)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('the pool’s books', () => {
  it('charges each Drive the ciphertext length it actually spent', async () => {
    const first = await addAccount(10 * ONE_GIB);
    const second = await addAccount(10 * ONE_GIB);
    const before = [await usedBytesOf(first), await usedBytesOf(second)];

    const nodeId = await addNode();
    const chunkId = randomUUID();
    const placements = await storage.placeChunk(chunkId, BLOB);
    await storage.commitChunks(nodeId, [
      {
        id: chunkId,
        index: 0,
        sizeBytes: PLAINTEXT_BYTES,
        nonce: Buffer.alloc(12).toString('base64'),
        checksum: 'c'.repeat(64),
        keyId: ACTIVE_KEY_ID,
        placements,
        storedBytes: BLOB.length,
      },
    ]);

    // The plaintext length would under-charge by the GCM tag on every copy, and the allocator's idea
    // of free space is what that error would corrupt (ARCHITECTURE.md §4).
    expect(await usedBytesOf(first)).toBe(before[0] + BLOB.length);
    expect(await usedBytesOf(second)).toBe(before[1] + BLOB.length);
    expect(BLOB.length).toBe(sealedSizeOf(PLAINTEXT_BYTES));

    const stored = await db.select().from(chunkLocations).innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId));
    expect(stored.filter((row) => row.chunks.nodeId === nodeId)).toHaveLength(storage.REPLICA_COUNT);
  });

  it('credits a released copy back by the same figure', async () => {
    const account = await addAccount(10 * ONE_GIB);
    const before = await usedBytesOf(account);

    await db
      .update(googleAccounts)
      .set({ usedBytes: before + BLOB.length })
      .where(eq(googleAccounts.id, account));
    await storage.releaseStoredLocations([
      { googleAccountId: account, remotePath: 'drive-file-1', sizeBytes: BLOB.length },
    ]);

    expect(deleteChunk).toHaveBeenCalledTimes(1);
    expect(await usedBytesOf(account)).toBe(before);
  });

  it('never credits a Drive below zero, whatever the books claim', async () => {
    const account = await addAccount(10 * ONE_GIB);

    await db.update(googleAccounts).set({ usedBytes: 0 }).where(eq(googleAccounts.id, account));
    await storage.releaseStoredLocations([
      { googleAccountId: account, remotePath: 'drive-file-1', sizeBytes: BLOB.length },
    ]);

    // A negative figure would read as free space the Drive doesn't have, and the allocator would
    // believe it.
    expect(await usedBytesOf(account)).toBe(0);
  });

  it('keeps the copy in place when Drive refuses to delete it, rather than crediting for nothing', async () => {
    const account = await addAccount(10 * ONE_GIB);
    await db.update(googleAccounts).set({ usedBytes: BLOB.length }).where(eq(googleAccounts.id, account));
    deleteChunk.mockRejectedValueOnce(new Error('Google said no'));

    // Best-effort per copy: the caller's delete already succeeded, so this must not throw — but the
    // bytes are still on that Drive, so it must not credit them back either.
    await expect(
      storage.releaseStoredLocations([
        { googleAccountId: account, remotePath: 'drive-file-1', sizeBytes: BLOB.length },
      ]),
    ).resolves.toBeUndefined();
    expect(await usedBytesOf(account)).toBe(BLOB.length);
  });
});

describe('rollbackPlacements — undoing an upload that died partway', () => {
  it('removes what reached Drive and credits nothing back', async () => {
    const first = await addAccount(10 * ONE_GIB);
    const second = await addAccount(10 * ONE_GIB);
    const placements = await storage.placeChunk(randomUUID(), BLOB);
    const before = [await usedBytesOf(first), await usedBytesOf(second)];

    await storage.rollbackPlacements(placements);

    // A failed job never reached `commitChunks`, so nothing was ever charged — crediting anything
    // back here would invent free space out of a failure.
    expect(deleteChunk).toHaveBeenCalledTimes(storage.REPLICA_COUNT);
    expect(await usedBytesOf(first)).toBe(before[0]);
    expect(await usedBytesOf(second)).toBe(before[1]);
  });
});

describe('fetchChunkBlob — what the second copy is for', () => {
  it('falls back to another copy when the first Drive fails', async () => {
    const first = await addAccount(10 * ONE_GIB);
    const second = await addAccount(10 * ONE_GIB);
    downloadChunk.mockRejectedValueOnce(new Error('that Drive is unreachable'));

    const blob = await storage.fetchChunkBlob([
      { googleAccountId: first, remotePath: 'drive-file-1' },
      { googleAccountId: second, remotePath: 'drive-file-2' },
    ]);

    expect(blob).toEqual(BLOB);
    expect(downloadChunk).toHaveBeenCalledTimes(2);
  });

  it('gives up honestly when no copy can be read', async () => {
    const only = await addAccount(10 * ONE_GIB);
    downloadChunk.mockRejectedValue(new Error('unreachable'));

    await expect(
      storage.fetchChunkBlob([{ googleAccountId: only, remotePath: 'drive-file-1' }]),
    ).rejects.toThrow();
  });

  it('reports a chunk with no locations at all rather than returning empty bytes', async () => {
    // Half a file, silently, is worse than an error (AGENTS.md §12 "fail safe").
    await expect(storage.fetchChunkBlob([])).rejects.toBeInstanceOf(ConflictError);
  });
});

// ── Per-Drive reserve headroom (ARCHITECTURE.md §4, §7, `settings.driveReserveBytes`) ─────────────
//
// A pooled Drive is usually somebody's *own* Drive — `used_bytes` starts at their photos and documents
// (ARCHITECTURE.md §4) — so "free space" without a reserve means every byte they have left, and filling it
// stops their Google account working. The reserve is one number that prevents PineVault wedging a Drive it
// was only lent, and its default is 0 so no existing deployment changes behaviour underneath a full pool.
describe('placeChunk — the reserve an owner keeps', () => {
  afterEach(async () => {
    await resetSetting('driveReserveBytes');
    invalidateSettingsCache();
  });

  it('will not use space inside the reserve, even though the Drive reports it free', async () => {
    // Two Drives with room for exactly one copy and not a byte more than the reserve allows.
    await addAccount(BLOB.length + 1024);
    await addAccount(BLOB.length + 1024);
    await updateSettings({ driveReserveBytes: 4096 }, ownerId);
    invalidateSettingsCache();

    // Refused rather than degraded to one copy, and the message says a household setting is involved —
    // otherwise this refusal is unexplainable from a Drive that visibly has gigabytes left (DESIGN.md §6.5).
    await expect(storage.placeChunk(randomUUID(), BLOB)).rejects.toThrow(ConflictError);
    await expect(storage.placeChunk(randomUUID(), BLOB)).rejects.toThrow(/kept partly free/);
    expect(uploadChunk).not.toHaveBeenCalled();
  });

  it('still uses everything above the reserve', async () => {
    await addAccount(ONE_GIB);
    await addAccount(ONE_GIB);
    await updateSettings({ driveReserveBytes: 4096 }, ownerId);
    invalidateSettingsCache();

    const placements = await storage.placeChunk(randomUUID(), BLOB);
    expect(placements).toHaveLength(2);
  });

  it('counts a Drive with room only inside its reserve as having none', async () => {
    await addAccount(ONE_GIB);
    await addAccount(BLOB.length + 1024);
    await updateSettings({ driveReserveBytes: 4096 }, ownerId);
    invalidateSettingsCache();

    // The figure the drill and the admin screens quote has to agree with what the allocator will actually
    // do, or a check passes and the operation behind it fails (`countActiveAccountsWithRoom`).
    expect(await storage.countActiveAccountsWithRoom(BLOB.length)).toBe(1);
  });

  it('changes nothing at its default of zero', async () => {
    await addAccount(BLOB.length);
    await addAccount(BLOB.length);

    // Every registry default is the value the code already used (ARCHITECTURE.md §11), so a deployment that
    // never touches this setting behaves exactly as it did before the reserve existed.
    const placements = await storage.placeChunk(randomUUID(), BLOB);
    expect(placements).toHaveLength(2);
  });
});
