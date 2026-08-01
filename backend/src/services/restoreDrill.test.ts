// Covers the restore drill (src/services/restoreDrill.ts, ARCHITECTURE.md §7, §9 step 9).
//
// The drill is itself a test, which makes this a test of a test — and worth having for one reason: a drill
// that *reported* success without having proved anything would be worse than no drill, because the whole
// point is to replace a memory of a procedure run once with a date on a screen. So these tests are mostly
// about the assertions holding when they should fail.
//
// The Drive client is replaced with an in-memory store that behaves like one — files by id, and a delete
// that really removes them — so the drill's steps (place, destroy, notice, rebuild, read back, clean up) are
// exercised for real against everything except Google. Nothing here needs credentials (AGENTS.md §11).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The fake Drive: file id → bytes. A missing id answers `gone`, exactly as Google's 404 does. */
const files = new Map<string, Buffer>();

/** The default behaviours, re-applied in `beforeEach` — a test that overrides one must not leak it. */
const storeFile = async (_session: unknown, _name: string, blob: Buffer): Promise<string> => {
  const id = `drive-${randomUUID()}`;
  files.set(id, Buffer.from(blob));
  return id;
};
const readFile = async (_session: unknown, fileId: string): Promise<Buffer> => {
  const blob = files.get(fileId);
  if (!blob) throw new Error('not found');
  return blob;
};
const removeFile = async (_session: unknown, fileId: string): Promise<void> => {
  files.delete(fileId);
};
const presenceOf = async (_session: unknown, fileId: string): Promise<string> =>
  files.has(fileId) ? 'present' : 'gone';

const uploadChunk = vi.fn(storeFile);
const downloadChunk = vi.fn(readFile);
const deleteChunk = vi.fn(removeFile);
const checkChunkPresence = vi.fn(presenceOf);

vi.mock('@/drive/client', () => ({
  uploadChunk,
  uploadBackupFile: uploadChunk,
  downloadChunk,
  deleteChunk,
  deleteAppFile: deleteChunk,
  checkChunkPresence,
  listAppFiles: vi.fn(async () => []),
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
const { chunkLocations, googleAccounts, maintenanceRuns, nodes, user, users } = await import('@/db/schema');
const { sealSecret } = await import('@/lib/crypto');
const { assertPoolIsolated, reapStrayTestFixtures, removeTestOwner } = await import('@/lib/testFixtures');
const { RESTORE_DRILL_TASK } = await import('@/services/maintenance');
const drill = await import('@/services/restoreDrill');
const spacesService = await import('@/services/spaces');
const { generateSealedDataKey } = await import('@/services/userKeys');

const adminId = `test-${randomUUID()}`;
const ONE_GIB = 1024 ** 3;
const accountIds: string[] = [];

async function addAccount(totalBytes = ONE_GIB): Promise<string> {
  const [row] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId: adminId,
      googleEmail: `${randomUUID()}@pinevault.test`,
      refreshTokenEncrypted: sealSecret('test-refresh-token'),
      totalBytes,
      usedBytes: 0,
      status: 'active',
    })
    .returning({ id: googleAccounts.id });
  accountIds.push(row.id);
  return row.id;
}

beforeAll(async () => {
  // The drill uses the *pool*, so a real linked Drive would make it upload a test file to the household's
  // actual storage and a stray fixture would change which Drives it picks.
  await reapStrayTestFixtures();
  await assertPoolIsolated();

  await db.insert(user).values({
    id: adminId,
    name: 'Drill Test Admin',
    email: `${adminId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: adminId, role: 'admin', quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
  await spacesService.ensureStarterSpace(adminId);
});

afterAll(async () => {
  await db.delete(maintenanceRuns).where(eq(maintenanceRuns.task, RESTORE_DRILL_TASK));
  await removeTestOwner(adminId);
  await pool.end();
});

beforeEach(async () => {
  files.clear();
  // Implementations are re-applied rather than merely cleared: two of these tests deliberately break one,
  // and a leaked override is how a passing suite starts testing nothing.
  uploadChunk.mockReset().mockImplementation(storeFile);
  downloadChunk.mockReset().mockImplementation(readFile);
  deleteChunk.mockReset().mockImplementation(removeFile);
  checkChunkPresence.mockReset().mockImplementation(presenceOf);
  await db.delete(nodes).where(eq(nodes.ownerUserId, adminId));
  for (const id of accountIds) {
    await db.update(googleAccounts).set({ status: 'active', usedBytes: 0 }).where(eq(googleAccounts.id, id));
  }
});

describe('assertDrillCanStart', () => {
  it('refuses when the pool has fewer Drives than the replica count', async () => {
    if (accountIds.length === 0) await addAccount();
    await db.update(googleAccounts).set({ status: 'revoked' }).where(eq(googleAccounts.id, accountIds[0]));

    // Refused before anything is created: the first step of a drill spends Google traffic, and finding out
    // afterwards that it was never going to work is the expensive way to learn it.
    await expect(drill.assertDrillCanStart()).rejects.toThrow(/pooled Drives with room/);
  });

  it('allows it once two Drives have room', async () => {
    while (accountIds.length < 2) await addAccount();
    await expect(drill.assertDrillCanStart()).resolves.toBeUndefined();
  });

  it('refuses while one is already running', async () => {
    while (accountIds.length < 2) await addAccount();
    const [open] = await db
      .insert(maintenanceRuns)
      .values({ task: RESTORE_DRILL_TASK, startedAt: new Date() })
      .returning({ id: maintenanceRuns.id });

    // An unclosed row is how "still running" is known — the same signal the scheduled tasks use
    // (ARCHITECTURE.md §4 `maintenance_runs`).
    await expect(drill.assertDrillCanStart()).rejects.toThrow(/already running/);

    await db.delete(maintenanceRuns).where(eq(maintenanceRuns.id, open.id));
  });
});

describe('runRestoreDrill', () => {
  it('passes every step against a pool that works, and leaves nothing behind', async () => {
    while (accountIds.length < 2) await addAccount();

    const result = await drill.runRestoreDrill(adminId);

    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.name)).toEqual([
      'Pool has room',
      'Stored a test file',
      'Copies on separate Drives',
      'Destroyed one copy',
      'Loss is detectable',
      'Rebuilt the missing copy',
      'Read back and verified',
      'Cleaned up',
    ]);
    expect(result.steps.every((s) => s.ok)).toBe(true);

    // The drill's own file must not survive it — not in the admin's tree, not on any Drive, and not as a
    // location row that would make the pool look under-replicated forever.
    expect(await db.select().from(nodes).where(eq(nodes.ownerUserId, adminId))).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(await db.select().from(chunkLocations)).toHaveLength(0);
  });

  it('really destroys a copy at Google rather than only removing its row', async () => {
    while (accountIds.length < 2) await addAccount();

    await drill.runRestoreDrill(adminId);

    // This is the whole reason the drill is worth running: ARCHITECTURE.md §9 records that deleting only the
    // row "would not have exercised anything", because the rebuild scan counts rows. A `deleteChunk` call is
    // the difference between exercising the real failure and simulating it.
    expect(deleteChunk).toHaveBeenCalled();
    expect(checkChunkPresence.mock.results.some((r) => r.type === 'return')).toBe(true);
  });

  it('rebuilds onto a Drive that did not have it, as a new Drive file', async () => {
    while (accountIds.length < 2) await addAccount();

    const result = await drill.runRestoreDrill(adminId);

    const rebuilt = result.steps.find((s) => s.name === 'Rebuilt the missing copy');
    expect(rebuilt?.ok).toBe(true);
    // A rebuild that reused the deleted file id would mean the copy was never really gone — the 2026-07-27
    // restore test asserted the same thing by hand, and this is that assertion kept.
    expect(uploadChunk).toHaveBeenCalledTimes(3); // two copies placed, one rebuilt
  });

  it('reports the failed step instead of throwing, when the copy cannot be rebuilt', async () => {
    while (accountIds.length < 2) await addAccount();
    // The two placements succeed; the rebuild's upload does not. A pool that cannot restore a lost copy is
    // precisely what a drill exists to discover, so it has to come back as a result with the step named —
    // not as an exception that reads like the drill itself broke.
    let calls = 0;
    uploadChunk.mockImplementation(async (session: unknown, name: string, blob: Buffer) => {
      calls += 1;
      if (calls > 2) throw new Error('Drive refused');
      return storeFile(session, name, blob);
    });

    const result = await drill.runRestoreDrill(adminId);

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Rebuilt the missing copy');
    expect(await db.select().from(nodes).where(eq(nodes.ownerUserId, adminId))).toHaveLength(0);
  });

  it('is honest when a stored copy comes back damaged', async () => {
    while (accountIds.length < 2) await addAccount();
    // Corrupt whatever is read back. `openChunk` refuses on the auth tag or the checksum, which is exactly
    // what a real download does — so the drill has to report a failure rather than a pass.
    downloadChunk.mockImplementation(async (_session: unknown, fileId: string) => {
      const blob = files.get(fileId);
      if (!blob) throw new Error('not found');
      const damaged = Buffer.from(blob);
      damaged[damaged.length - 1] ^= 0xff;
      return damaged;
    });

    const result = await drill.runRestoreDrill(adminId);

    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/failed/i);
    // And it still cleans up after itself: a failed drill must not leave its test file in the tree.
    expect(await db.select().from(nodes).where(eq(nodes.ownerUserId, adminId))).toHaveLength(0);
  });
});

describe('getDrillStatus', () => {
  it('reports never-run before anything has happened', async () => {
    await db.delete(maintenanceRuns).where(eq(maintenanceRuns.task, RESTORE_DRILL_TASK));

    expect(await drill.getDrillStatus()).toEqual({
      lastRunAt: null,
      outcome: null,
      summary: null,
      running: false,
    });
  });

  it('reports an unfinished run as running rather than as an outcome', async () => {
    const [open] = await db
      .insert(maintenanceRuns)
      .values({ task: RESTORE_DRILL_TASK, startedAt: new Date() })
      .returning({ id: maintenanceRuns.id });

    const status = await drill.getDrillStatus();
    expect(status.running).toBe(true);
    expect(status.outcome).toBeNull();

    await db.delete(maintenanceRuns).where(eq(maintenanceRuns.id, open.id));
  });
});
