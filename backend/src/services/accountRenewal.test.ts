// Covers re-consent for a pooled Drive (Screens.md Screen 10, ARCHITECTURE.md §5). The check worth
// testing hardest is the address: Google's screen lets whoever is sitting there sign in as anybody, and
// writing the wrong grant onto an existing row would point a member's Drive at someone else's storage.
//
// The Drive client is mocked — this is the OAuth leg, and a test must never need real Google
// credentials (AGENTS.md §11). The state token is real, so the signature and the renewal marker it
// carries are genuinely exercised.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const exchangeConsentCode = vi.fn();
const readDriveSnapshot = vi.fn();
const revokeGrant = vi.fn(async () => {});
const buildConsentUrl = vi.fn((state: string, loginHint?: string) => `https://consent.test/?state=${state}&hint=${loginHint ?? ''}`);

vi.mock('@/drive/client', () => ({
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/userinfo.email'],
  buildConsentUrl,
  exchangeConsentCode,
  readDriveSnapshot,
  revokeGrant,
  checkGrant: vi.fn(),
  uploadChunk: vi.fn(),
  downloadChunk: vi.fn(),
  deleteChunk: vi.fn(),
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
const { googleAccounts, user, users } = await import('@/db/schema');
const { openSecret, sealSecret } = await import('@/lib/crypto');
const { NotFoundError } = await import('@/lib/errors');
const accountLinks = await import('@/services/accountLinks');
const { reapStrayTestFixtures, removeTestOwner } = await import('@/lib/testFixtures');
const { generateSealedDataKey } = await import('@/services/userKeys');

const adminId = `test-${randomUUID()}`;
const ACCOUNT_EMAIL = 'renewable@pinevault.test';
const ONE_GIB = 1024 ** 3;

let accountId = '';

/** Pulls the signed `state` out of the consent URL, which is how the real return leg receives it. */
function stateFrom(authUrl: string): string {
  return new URL(authUrl).searchParams.get('state') ?? '';
}

async function readAccount() {
  const [row] = await db
    .select({
      googleEmail: googleAccounts.googleEmail,
      refreshTokenEncrypted: googleAccounts.refreshTokenEncrypted,
      totalBytes: googleAccounts.totalBytes,
      status: googleAccounts.status,
    })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, accountId))
    .limit(1);
  return row;
}

beforeAll(async () => {
  await reapStrayTestFixtures();
  await db.insert(user).values({
    id: adminId,
    name: 'Renewal Test Admin',
    email: `${adminId}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id: adminId, role: 'admin', quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
});

afterAll(async () => {
  await removeTestOwner(adminId);
  await pool.end();
});

beforeEach(async () => {
  exchangeConsentCode.mockReset();
  readDriveSnapshot.mockReset();
  revokeGrant.mockClear();
  buildConsentUrl.mockClear();

  // A lapsed account is the case this flow exists for, so each test starts from one.
  await db.delete(googleAccounts).where(eq(googleAccounts.ownerUserId, adminId));
  const [row] = await db
    .insert(googleAccounts)
    .values({
      ownerUserId: adminId,
      googleEmail: ACCOUNT_EMAIL,
      refreshTokenEncrypted: sealSecret('stale-refresh-token'),
      totalBytes: ONE_GIB,
      usedBytes: 0,
      status: 'revoked',
    })
    .returning({ id: googleAccounts.id });
  accountId = row.id;
});

function grantFor(): void {
  exchangeConsentCode.mockResolvedValue({
    refreshToken: 'fresh-refresh-token',
    accessToken: 'fresh-access-token',
    accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    grantedScopes: [
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/userinfo.email',
    ],
  });
}

describe('startAccountRenewal', () => {
  it("pre-selects the Drive's own address at Google, so the owner isn't offered a chooser", async () => {
    const started = await accountLinks.startAccountRenewal(adminId, accountId);

    expect(buildConsentUrl).toHaveBeenCalledWith(expect.any(String), ACCOUNT_EMAIL);
    expect(started.authUrl).toContain(`hint=${ACCOUNT_EMAIL}`);
    expect(started.callbackOrigin).toMatch(/^https?:\/\//);
  });

  it('refuses an account that no longer exists', async () => {
    await expect(accountLinks.startAccountRenewal(adminId, randomUUID())).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('completeAccountLink — renewal branch', () => {
  it('replaces the stored grant and brings the account back to active', async () => {
    grantFor();
    readDriveSnapshot.mockResolvedValue({ googleEmail: ACCOUNT_EMAIL, totalBytes: 2 * ONE_GIB, usedBytes: 5 });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);

    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'success', accountId });
    const account = await readAccount();
    expect(account.status).toBe('active');
    expect(openSecret(account.refreshTokenEncrypted)).toBe('fresh-refresh-token');
    // Capacity is re-read while we are certainly talking to this Drive.
    expect(account.totalBytes).toBe(2 * ONE_GIB);
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it('refuses a consent completed as a different Google account, and revokes it', async () => {
    grantFor();
    readDriveSnapshot.mockResolvedValue({ googleEmail: 'someone-else@pinevault.test', totalBytes: ONE_GIB, usedBytes: 0 });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);

    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'wrong_account' });
    // The row must be untouched — this is the case that would otherwise point a member's Drive at
    // someone else's storage.
    const account = await readAccount();
    expect(account.status).toBe('revoked');
    expect(openSecret(account.refreshTokenEncrypted)).toBe('stale-refresh-token');
    expect(revokeGrant).toHaveBeenCalledWith('fresh-refresh-token');
  });

  it('matches the address case-insensitively, as email is', async () => {
    grantFor();
    readDriveSnapshot.mockResolvedValue({
      googleEmail: ACCOUNT_EMAIL.toUpperCase(),
      totalBytes: ONE_GIB,
      usedBytes: 0,
    });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);

    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'success', accountId });
  });

  it('keeps the old grant when the renewed Drive reports no storage limit', async () => {
    grantFor();
    readDriveSnapshot.mockResolvedValue({ googleEmail: ACCOUNT_EMAIL, totalBytes: null, usedBytes: 0 });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);

    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'unreadable_quota' });
    expect(openSecret((await readAccount()).refreshTokenEncrypted)).toBe('stale-refresh-token');
    expect(revokeGrant).toHaveBeenCalledWith('fresh-refresh-token');
  });

  it('reports a partial grant as declined without touching the account', async () => {
    exchangeConsentCode.mockResolvedValue({
      refreshToken: 'fresh-refresh-token',
      accessToken: null,
      accessTokenExpiresAt: null,
      // Drive access unticked at Google's screen — useless to us.
      grantedScopes: ['https://www.googleapis.com/auth/userinfo.email'],
    });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);

    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'declined' });
    expect((await readAccount()).status).toBe('revoked');
    expect(readDriveSnapshot).not.toHaveBeenCalled();
  });

  it("rejects a renewal state replayed into another admin's session", async () => {
    grantFor();
    readDriveSnapshot.mockResolvedValue({ googleEmail: ACCOUNT_EMAIL, totalBytes: ONE_GIB, usedBytes: 0 });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);

    const outcome = await accountLinks.completeAccountLink('a-different-admin', {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'error' });
    expect(exchangeConsentCode).not.toHaveBeenCalled();
    expect((await readAccount()).status).toBe('revoked');
  });

  it('reports an account removed from the pool mid-consent, and revokes the new grant', async () => {
    grantFor();
    readDriveSnapshot.mockResolvedValue({ googleEmail: ACCOUNT_EMAIL, totalBytes: ONE_GIB, usedBytes: 0 });
    const { authUrl } = await accountLinks.startAccountRenewal(adminId, accountId);
    await db.delete(googleAccounts).where(eq(googleAccounts.id, accountId));

    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: stateFrom(authUrl),
    });

    expect(outcome).toEqual({ outcome: 'error' });
    expect(revokeGrant).toHaveBeenCalledWith('fresh-refresh-token');
  });
});
