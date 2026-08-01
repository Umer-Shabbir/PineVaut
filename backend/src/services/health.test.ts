// Covers GET /api/health's readiness checks (ARCHITECTURE.md §2, §8, added 2026-07-31).
//
// Pool-isolated like accounts.test.ts and storage.test.ts: `getHealthReport`'s active-account count is
// genuinely pool-wide (every active, unpaused `google_accounts` row), so it can only be trusted against
// a database whose pool is exactly what this file put there (`assertPoolIsolated`,
// src/lib/testFixtures.ts). The job runner is never actually started here — that's covered by
// `isJobRunnerAttached` returning false in every test process, which is itself worth asserting on.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { db, pool } = await import('@/db');
const { googleAccounts, user, users } = await import('@/db/schema');
const { sealSecret } = await import('@/lib/crypto');
const { assertPoolIsolated, reapStrayTestFixtures, removeTestOwner } = await import('@/lib/testFixtures');
const { getHealthReport } = await import('@/services/health');
const { generateSealedDataKey } = await import('@/services/userKeys');

const ownerId = `test-${randomUUID()}`;
const ONE_GIB = 1024 ** 3;

async function addAccount(status: 'active' | 'revoked' | 'error' | 'leaving', pausedAt: Date | null = null) {
  await db.insert(googleAccounts).values({
    ownerUserId: ownerId,
    googleEmail: `${randomUUID()}@pinevault.test`,
    refreshTokenEncrypted: sealSecret('test-refresh-token'),
    totalBytes: ONE_GIB,
    usedBytes: 0,
    status,
    pausedAt,
  });
}

beforeAll(async () => {
  await reapStrayTestFixtures();
  await assertPoolIsolated();

  await db.insert(user).values({
    id: ownerId,
    name: 'Health Test User',
    email: `${ownerId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: ownerId, role: 'admin', quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
});

afterAll(async () => {
  await removeTestOwner(ownerId);
  await pool.end();
});

describe('getHealthReport', () => {
  it('reports the database reachable and the job runner not attached outside a running app', async () => {
    const report = await getHealthReport();
    expect(report.checks.database.ok).toBe(true);
    // No startJobRunner() call happens in this process, so this must read false — it's the exact gap
    // ARCHITECTURE.md §2 names: "nothing reports that it failed" is what this field exists to close.
    expect(report.checks.jobRunner.ok).toBe(false);
  });

  it('reports the master key present, since config.ts would have refused to boot otherwise', async () => {
    const report = await getHealthReport();
    expect(report.checks.masterKey.ok).toBe(true);
  });

  it('is not ready with fewer than two active accounts', async () => {
    const before = await getHealthReport();
    expect(before.checks.activeAccounts.ok).toBe(false);

    await addAccount('active');
    const oneAccount = await getHealthReport();
    expect(oneAccount.checks.activeAccounts.ok).toBe(false);
  });

  it('is ready once two accounts are active and unpaused', async () => {
    await addAccount('active');
    const report = await getHealthReport();
    expect(report.checks.activeAccounts.ok).toBe(true);
  });

  it('does not count a paused or non-active account toward readiness', async () => {
    await addAccount('active', new Date());
    await addAccount('revoked');
    await addAccount('error');
    await addAccount('leaving');

    const report = await getHealthReport();
    // Still exactly the two active-and-unpaused rows from the previous test — none of these four count.
    expect(report.checks.activeAccounts.ok).toBe(true);
    expect(report.checks.activeAccounts.detail).toBeUndefined();
  });

  it('overall ok is false while the job runner is not attached, even with a healthy pool', async () => {
    const report = await getHealthReport();
    expect(report.checks.database.ok).toBe(true);
    expect(report.checks.masterKey.ok).toBe(true);
    expect(report.checks.activeAccounts.ok).toBe(true);
    expect(report.checks.jobRunner.ok).toBe(false);
    expect(report.ok).toBe(false);
  });
});
