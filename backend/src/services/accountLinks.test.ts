// Covers adding a Drive to the pool — the resource-OAuth token broker (ARCHITECTURE.md §5,
// Screens.md Screen 11). `AGENTS.md` §12 names token handling as dangerous, and this file is where a
// Google refresh token first enters the system.
//
// Two properties are worth more than the rest. **Every failure has to be a named outcome**, because the
// return leg renders a page for the admin either way and Screen 11 asks for the plausible causes to be
// distinguished rather than lumped into "something went wrong". And **a grant we don't store has to be
// handed back to Google** — abandoning one leaves a live credential to somebody's Drive that nothing in
// this app will ever use or be able to clean up.
//
// The Drive client is mocked; a test must never need real Google credentials (AGENTS.md §11). The state
// token is real, so its signature and its admin binding are genuinely exercised. (The renewal half of
// `completeAccountLink` has its own file, accountRenewal.test.ts.)
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
const { openSecret } = await import('@/lib/crypto');
const { NotFoundError } = await import('@/lib/errors');
const { signLinkState } = await import('@/lib/oauthState');
const accountLinks = await import('@/services/accountLinks');
const { reapStrayTestFixtures, removeTestOwner } = await import('@/lib/testFixtures');
const { generateSealedDataKey } = await import('@/services/userKeys');

const adminId = `test-${randomUUID()}`;
const ownerId = `test-${randomUUID()}`;
const ONE_GIB = 1024 ** 3;
const REFRESH_TOKEN = 'the-refresh-token-google-issued';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/** Pulls the signed `state` out of the consent URL, which is how the real return leg receives it. */
function stateFrom(authUrl: string): string {
  return new URL(authUrl).searchParams.get('state') ?? '';
}

async function insertUser(id: string, name: string, role: 'admin' | 'member'): Promise<void> {
  await db.insert(user).values({ id, name, email: `${id}@pinevault.test`, emailVerified: false });
  await db.insert(users).values({ id, role, quotaBytes: ONE_GIB, dataKeySealed: generateSealedDataKey() });
}

/** A full grant: offline access, and the Drive scope actually ticked. */
function fullGrant(): void {
  exchangeConsentCode.mockResolvedValue({
    refreshToken: REFRESH_TOKEN,
    accessToken: 'a-short-lived-access-token',
    accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    grantedScopes: [DRIVE_SCOPE, 'https://www.googleapis.com/auth/userinfo.email'],
  });
}

function driveReports(googleEmail: string, totalBytes: number | null, usedBytes = 0): void {
  readDriveSnapshot.mockResolvedValue({ googleEmail, totalBytes, usedBytes });
}

/** Runs a whole link: start the consent leg for `ownerId`, then bring the code back. */
async function link(asAdmin = adminId): Promise<Awaited<ReturnType<typeof accountLinks.completeAccountLink>>> {
  const { authUrl } = await accountLinks.startAccountLink(adminId, ownerId);
  return accountLinks.completeAccountLink(asAdmin, { code: 'consent-code', state: stateFrom(authUrl) });
}

beforeAll(async () => {
  await reapStrayTestFixtures();
  await insertUser(adminId, 'Link Test Admin', 'admin');
  await insertUser(ownerId, "Drive Owner", 'member');
});

afterAll(async () => {
  await removeTestOwner(ownerId);
  await removeTestOwner(adminId);
  await pool.end();
});

beforeEach(async () => {
  exchangeConsentCode.mockReset();
  readDriveSnapshot.mockReset();
  revokeGrant.mockClear();
  buildConsentUrl.mockClear();
  await db.delete(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerId));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('startAccountLink', () => {
  it('returns a consent URL and the origin its result will arrive from, and no credential', async () => {
    const started = await accountLinks.startAccountLink(adminId, ownerId);

    expect(started.authUrl).toContain('state=');
    expect(started.callbackOrigin).toMatch(/^https?:\/\//);
    // No chooser hint when adding a Drive: nothing yet records which address to expect (§5).
    expect(buildConsentUrl).toHaveBeenCalledWith(expect.any(String));
    expect(JSON.stringify(started)).not.toContain(REFRESH_TOKEN);
  });

  it('refuses to link a Drive to somebody who is not in the household', async () => {
    await expect(accountLinks.startAccountLink(adminId, `test-ghost-${randomUUID()}`)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('completeAccountLink — success', () => {
  it('stores the Drive with its tokens sealed, and hands back only an id', async () => {
    fullGrant();
    driveReports('newdrive@pinevault.test', 2 * ONE_GIB, 512);

    const outcome = await link();

    expect(outcome.outcome).toBe('success');
    const accountId = outcome.outcome === 'success' ? outcome.accountId : '';
    expect(accountId).toBeTruthy();
    // Golden rule §2 #3: the caller gets a reference, never the credential.
    expect(JSON.stringify(outcome)).not.toContain(REFRESH_TOKEN);

    const [row] = await db.select().from(googleAccounts).where(eq(googleAccounts.id, accountId));
    expect(row.googleEmail).toBe('newdrive@pinevault.test');
    expect(row.ownerUserId).toBe(ownerId);
    expect(row.totalBytes).toBe(2 * ONE_GIB);
    // Capacity comes from Drive's own about.get, including the owner's existing usage (§4).
    expect(row.usedBytes).toBe(512);
    expect(row.status).toBe('active');
    // Ciphertext at rest, openable only with the master key from the environment (§6).
    expect(row.refreshTokenEncrypted).not.toContain(REFRESH_TOKEN);
    expect(openSecret(row.refreshTokenEncrypted)).toBe(REFRESH_TOKEN);
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it('stores no access token when Google issued none, rather than a placeholder', async () => {
    exchangeConsentCode.mockResolvedValue({
      refreshToken: REFRESH_TOKEN,
      accessToken: null,
      accessTokenExpiresAt: null,
      grantedScopes: [DRIVE_SCOPE],
    });
    driveReports('nodrive-access-token@pinevault.test', ONE_GIB);

    const outcome = await link();

    expect(outcome.outcome).toBe('success');
    const [row] = await db.select().from(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerId));
    expect(row.accessTokenEncrypted).toBeNull();
    expect(row.tokenExpiresAt).toBeNull();
  });
});

describe('completeAccountLink — each way it can fail', () => {
  it('reports a refusal at the consent screen as declined', async () => {
    const outcome = await accountLinks.completeAccountLink(adminId, { error: 'access_denied' });

    expect(outcome).toEqual({ outcome: 'declined' });
    expect(exchangeConsentCode).not.toHaveBeenCalled();
  });

  it("reports any other Google error as error, not as the admin's fault", async () => {
    const outcome = await accountLinks.completeAccountLink(adminId, { error: 'server_error' });

    expect(outcome).toEqual({ outcome: 'error' });
  });

  it('reports a callback missing its code or its state as error', async () => {
    expect(await accountLinks.completeAccountLink(adminId, {})).toEqual({ outcome: 'error' });
    expect(await accountLinks.completeAccountLink(adminId, { code: 'c' })).toEqual({ outcome: 'error' });
    expect(await accountLinks.completeAccountLink(adminId, { state: 's' })).toEqual({ outcome: 'error' });
    expect(exchangeConsentCode).not.toHaveBeenCalled();
  });

  it('reports a forged state as error and never exchanges the code', async () => {
    const outcome = await accountLinks.completeAccountLink(adminId, {
      code: 'consent-code',
      state: 'not.a.real.state',
    });

    expect(outcome).toEqual({ outcome: 'error' });
    expect(exchangeConsentCode).not.toHaveBeenCalled();
  });

  it("rejects a state replayed into another admin's session", async () => {
    fullGrant();
    driveReports('replayed@pinevault.test', ONE_GIB);

    // Golden rule §2 #4 applied to the OAuth leg: the return has to belong to the session that started it.
    const outcome = await link(`test-other-admin-${randomUUID()}`);

    expect(outcome).toEqual({ outcome: 'error' });
    expect(exchangeConsentCode).not.toHaveBeenCalled();
    expect(await db.select().from(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerId))).toHaveLength(0);
  });

  it('tells the admin to start again when the consent took too long', async () => {
    const state = signLinkState({ adminUserId: adminId, ownerUserId: ownerId });

    // Only Date is faked — the state's ten-minute lifetime is the thing under test, and faking timers
    // or network would break the database client this file shares.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const outcome = await accountLinks.completeAccountLink(adminId, { code: 'consent-code', state });
    vi.useRealTimers();

    // Distinct from `error` on purpose: "start again" is something the admin can act on.
    expect(outcome).toEqual({ outcome: 'expired' });
    expect(exchangeConsentCode).not.toHaveBeenCalled();
  });

  it('reports a grant with no offline access, which we cannot keep working with', async () => {
    exchangeConsentCode.mockResolvedValue({
      refreshToken: null,
      accessToken: 'short-lived-only',
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      grantedScopes: [DRIVE_SCOPE],
    });

    const outcome = await link();

    expect(outcome).toEqual({ outcome: 'no_offline_access' });
    // Nothing to hand back — there is no refresh token, and revoking the access token would be pointless.
    expect(revokeGrant).not.toHaveBeenCalled();
    expect(readDriveSnapshot).not.toHaveBeenCalled();
  });

  it('treats Drive access unticked at the consent screen as a decline, and gives the grant back', async () => {
    exchangeConsentCode.mockResolvedValue({
      refreshToken: REFRESH_TOKEN,
      accessToken: null,
      accessTokenExpiresAt: null,
      grantedScopes: ['https://www.googleapis.com/auth/userinfo.email'],
    });

    const outcome = await link();

    expect(outcome).toEqual({ outcome: 'declined' });
    // Storing a token that cannot touch Drive would put a live credential in the database for nothing.
    expect(revokeGrant).toHaveBeenCalledWith(REFRESH_TOKEN);
    expect(readDriveSnapshot).not.toHaveBeenCalled();
  });

  it('refuses a Drive that reports no storage limit, and gives the grant back', async () => {
    fullGrant();
    driveReports('limitless@pinevault.test', null);

    const outcome = await link();

    expect(outcome).toEqual({ outcome: 'unreadable_quota' });
    expect(revokeGrant).toHaveBeenCalledWith(REFRESH_TOKEN);
    expect(await db.select().from(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerId))).toHaveLength(0);
  });

  it('names the usual slip — a Drive already in the pool — and gives the grant back', async () => {
    fullGrant();
    driveReports('alreadyhere@pinevault.test', ONE_GIB);
    expect((await link()).outcome).toBe('success');
    revokeGrant.mockClear();

    // The same Drive again. One Google account can only be one member of the pool, or its capacity is
    // double-counted and the allocator can put both copies of a chunk on it (§4).
    const outcome = await link();

    expect(outcome).toEqual({ outcome: 'already_linked' });
    expect(revokeGrant).toHaveBeenCalledWith(REFRESH_TOKEN);
    expect(await db.select().from(googleAccounts).where(eq(googleAccounts.ownerUserId, ownerId))).toHaveLength(1);
  });
});

describe('a consent that cannot be stored', () => {
  it('hands the grant back to Google rather than abandoning it', async () => {
    // The owner leaves the household while their Drive's owner is still at Google's screen, so the
    // insert fails on the foreign key. Whatever the cause, the outcome that matters is that the live
    // credential does not just get dropped on the floor.
    const departing = `test-departing-${randomUUID()}`;
    await insertUser(departing, 'Left Mid-Consent', 'member');
    const { authUrl } = await accountLinks.startAccountLink(adminId, departing);
    await db.delete(users).where(eq(users.id, departing));
    await db.delete(user).where(eq(user.id, departing));

    fullGrant();
    driveReports('orphaned@pinevault.test', ONE_GIB);

    await expect(
      accountLinks.completeAccountLink(adminId, { code: 'consent-code', state: stateFrom(authUrl) }),
    ).rejects.toThrow();

    expect(revokeGrant).toHaveBeenCalledWith(REFRESH_TOKEN);
    // And nothing half-written was left behind.
    const stored = await db
      .select({ id: googleAccounts.id })
      .from(googleAccounts)
      .where(eq(googleAccounts.googleEmail, 'orphaned@pinevault.test'));
    expect(stored).toHaveLength(0);
  });
});

describe('revokeAccountGrant', () => {
  it('opens the stored token once, hands it back, and says nothing about it', async () => {
    fullGrant();
    driveReports('departing@pinevault.test', ONE_GIB);
    const linked = await link();
    const accountId = linked.outcome === 'success' ? linked.accountId : '';
    revokeGrant.mockClear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await accountLinks.revokeAccountGrant(accountId);

    expect(revokeGrant).toHaveBeenCalledWith(REFRESH_TOKEN);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not fail an account’s departure because Google was unreachable', async () => {
    fullGrant();
    driveReports('unreachable@pinevault.test', ONE_GIB);
    const linked = await link();
    const accountId = linked.outcome === 'success' ? linked.accountId : '';
    revokeGrant.mockRejectedValueOnce(new Error('Google is down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // The row is going either way. A revoke that can't happen must not leave a usable refresh token in
    // the database with no way for the admin to get rid of it.
    await expect(accountLinks.revokeAccountGrant(accountId)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    // Nothing from the failure is echoed — the error can carry the token (AGENTS.md §2 #5).
    expect(String(warn.mock.calls[0][0])).not.toContain(REFRESH_TOKEN);
    warn.mockRestore();
  });

  it('says nothing and does nothing for an account that is already gone', async () => {
    await expect(accountLinks.revokeAccountGrant(randomUUID())).resolves.toBeUndefined();
    expect(revokeGrant).not.toHaveBeenCalled();
  });
});
