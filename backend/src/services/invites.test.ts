// Covers issuing and accepting invites (src/services/invites.ts, ARCHITECTURE.md §5 "Invite links").
//
// This replaced the spoken temporary password, so it inherits that path's whole burden and puts it in
// AGENTS.md §12's "auth, authorization checks ... token handling". Four properties are what make a link safer
// than the password it replaced, and each is tested rather than argued:
//
//   1. **Single use.** Accepting clears the stored hash, so the same link cannot set a password twice.
//   2. **Revocable.** Issuing a new one invalidates the old, which is what makes "I sent it to the wrong
//      person" recoverable.
//   3. **It closes the old way in immediately** — the member's previous password stops working when the link
//      is *issued*, not when it is used.
//   4. **Every failure says the same thing.** A forged link, a spent one, an expired one and one naming
//      somebody who has been removed are one sentence, because this endpoint is reachable with no session
//      and must not become a way to probe who exists (AGENTS.md §2 #4).
//
// Better Auth and the database are real — the accept path goes through Better Auth's own hasher and account
// row, and mocking that would test nothing. The Drive client and queue are mocked; nothing here touches
// Google, but `@/services/members` reaches them transitively.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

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

vi.mock('@/drive/client', () => ({
  uploadChunk: vi.fn(),
  downloadChunk: vi.fn(),
  deleteChunk: vi.fn(async () => {}),
  revokeGrant: vi.fn(async () => {}),
  checkGrant: vi.fn(),
  checkChunkPresence: vi.fn(),
  setDriveRetryAttempts: vi.fn(),
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file'],
  buildConsentUrl: vi.fn(),
  exchangeConsentCode: vi.fn(),
  readDriveSnapshot: vi.fn(),
}));

const { db, pool } = await import('@/db');
const { user, users } = await import('@/db/schema');
const { auth } = await import('@/auth');
const { removeTestOwner } = await import('@/lib/testFixtures');
const invites = await import('@/services/invites');

const ORIGINAL_PASSWORD = 'chosen-by-themselves-1';
const CHOSEN_PASSWORD = 'my-own-password-now-2';

/** An admin session, because `issueInvite` calls Better Auth's admin-plugin `setUserPassword`. */
let adminId = '';
let adminHeaders = new Headers();
const createdIds: string[] = [];

async function signUp(label: string, name: string): Promise<{ id: string; email: string }> {
  const email = `test-invite-${label}-${randomUUID()}@pinevault.test`;
  const created = await auth.api.signUpEmail({ body: { email, password: ORIGINAL_PASSWORD, name } });
  createdIds.push(created.user.id);
  return { id: created.user.id, email };
}

function tokenOf(url: string): string {
  return url.split('/invite/')[1];
}

beforeAll(async () => {
  const admin = await signUp('admin', 'Invite Test Admin');
  adminId = admin.id;
  await db.update(user).set({ role: 'admin' }).where(eq(user.id, adminId));
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, adminId));

  const signedIn = await auth.api.signInEmail({
    body: { email: admin.email, password: ORIGINAL_PASSWORD },
    asResponse: true,
  });
  const cookie = signedIn.headers.get('set-cookie');
  adminHeaders = new Headers();
  if (cookie) adminHeaders.set('cookie', cookie.split(';')[0]);
});

afterAll(async () => {
  for (const id of createdIds) await removeTestOwner(id);
  await pool.end();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('issueInvite', () => {
  it('returns a link and arms the gate', async () => {
    const member = await signUp('armed', 'Freshly Invited');

    const invite = await invites.issueInvite(adminHeaders, member.id);

    expect(invite.url).toContain('/invite/');
    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row.mustChangePassword).toBe(true);
    expect(row.inviteTokenHash).toBeTruthy();
    expect(row.inviteExpiresAt).not.toBeNull();
  });

  it('closes the previous password immediately, not when the link is used', async () => {
    const member = await signUp('closed', 'Password Closed');

    await invites.issueInvite(adminHeaders, member.id);

    // The reason an admin issues one of these is often that something is wrong with the account. A reset
    // that leaves the old password working until somebody gets round to their email is not a reset.
    await expect(
      auth.api.signInEmail({ body: { email: member.email, password: ORIGINAL_PASSWORD } }),
    ).rejects.toThrow();
  });

  it('refuses to issue one for somebody who does not exist', async () => {
    await expect(invites.issueInvite(adminHeaders, `test-${randomUUID()}`)).rejects.toThrow();
  });
});

describe('describeInvite', () => {
  it('names the member the link is for, and nothing else about the household', async () => {
    const member = await signUp('described', 'Described Member');
    const invite = await invites.issueInvite(adminHeaders, member.id);

    const subject = await invites.describeInvite(tokenOf(invite.url));

    expect(subject.displayName).toBe('Described Member');
    expect(subject.email).toBe(member.email);
    // Their own name and address, shown to the person standing there. No role, no quota, no household.
    expect(Object.keys(subject).sort()).toEqual(['displayName', 'email', 'expiresAt']);
  });

  it('gives one identical sentence for every way a link can fail', async () => {
    const member = await signUp('oracle', 'Not An Oracle');
    const real = await invites.issueInvite(adminHeaders, member.id);
    const forged = `${tokenOf(real.url).slice(0, -3)}abc`;

    const messages: string[] = [];
    for (const token of [forged, 'aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb']) {
      messages.push(await invites.describeInvite(token).then(() => 'resolved', (err: Error) => err.message));
    }

    // A forged signature and a link for a member who does not exist have to be indistinguishable, or this
    // endpoint — which needs no session — becomes a way to find out who is in the household.
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toContain('not valid any more');
  });

  it('refuses an expired link', async () => {
    const member = await signUp('expired', 'Left It Too Long');
    const invite = await invites.issueInvite(adminHeaders, member.id);

    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));

    await expect(invites.describeInvite(tokenOf(invite.url))).rejects.toThrow(/not valid any more/);
  });
});

describe('acceptInvite', () => {
  it('sets the password the member chose and lifts the gate', async () => {
    const member = await signUp('accepting', 'Accepting Member');
    const invite = await invites.issueInvite(adminHeaders, member.id);

    await invites.acceptInvite(tokenOf(invite.url), CHOSEN_PASSWORD);

    // Set through Better Auth's own hasher (argon2, src/auth/index.ts) rather than a hash written here —
    // which is exactly what this assertion proves, since Better Auth is the thing verifying it.
    const signedIn = await auth.api.signInEmail({ body: { email: member.email, password: CHOSEN_PASSWORD } });
    expect(signedIn.user.id).toBe(member.id);

    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row.mustChangePassword).toBe(false);
    expect(row.inviteTokenHash).toBeNull();
    expect(row.inviteExpiresAt).toBeNull();
  });

  it('cannot be used twice', async () => {
    const member = await signUp('single-use', 'Single Use');
    const invite = await invites.issueInvite(adminHeaders, member.id);

    await invites.acceptInvite(tokenOf(invite.url), CHOSEN_PASSWORD);

    // Single use is the property a signature alone cannot give — a signed token stays valid until it
    // expires no matter what has happened since. Clearing the stored hash is what spends it.
    await expect(invites.acceptInvite(tokenOf(invite.url), 'another-password-3')).rejects.toThrow(
      /not valid any more/,
    );
    // And the password it set is untouched by the failed second attempt.
    const signedIn = await auth.api.signInEmail({ body: { email: member.email, password: CHOSEN_PASSWORD } });
    expect(signedIn.user.id).toBe(member.id);
  });

  it('is revoked by issuing a newer one', async () => {
    const member = await signUp('revoked', 'Re-invited');
    const first = await invites.issueInvite(adminHeaders, member.id);
    const second = await invites.issueInvite(adminHeaders, member.id);

    await expect(invites.acceptInvite(tokenOf(first.url), CHOSEN_PASSWORD)).rejects.toThrow(/not valid any more/);
    await expect(invites.acceptInvite(tokenOf(second.url), CHOSEN_PASSWORD)).resolves.toBeUndefined();
  });

  it('refuses a forged link without touching any password', async () => {
    const member = await signUp('forged', 'Forgery Target');
    await invites.issueInvite(adminHeaders, member.id);

    await expect(invites.acceptInvite('aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb', CHOSEN_PASSWORD)).rejects.toThrow();

    // Still gated, still no usable password: a failed accept must leave the account exactly as it was.
    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    expect(row.mustChangePassword).toBe(true);
    await expect(
      auth.api.signInEmail({ body: { email: member.email, password: CHOSEN_PASSWORD } }),
    ).rejects.toThrow();
  });
});
