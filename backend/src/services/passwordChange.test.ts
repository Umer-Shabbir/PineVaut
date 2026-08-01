// Covers the forced first-login password change (Screens.md Screen 3, Screen 13 part two).
//
// The flag itself is easy; what matters is that it is a real gate rather than a screen. A temporary
// password is handed over in person — said out loud, written on paper — so until it is replaced it must
// not buy access to anything through the API either (golden rule §2 #4).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
const { users } = await import('@/db/schema');
const { auth } = await import('@/auth');
const { PasswordChangeRequiredError, UnauthorizedError } = await import('@/lib/errors');
const middleware = await import('@/auth/middleware');
const usersService = await import('@/services/users');
const { reapStrayTestFixtures, removeTestOwner } = await import('@/lib/testFixtures');

const email = `test-pw-${randomUUID()}@pinevault.test`;
const FIRST_PASSWORD = 'handed-over-in-person-1';
const CHOSEN_PASSWORD = 'chosen-by-the-member-2';

let userId = '';
/** A real signed-in session, so the middleware is exercised the way a request would exercise it. */
let sessionHeaders = new Headers();

/** Minimal Express-request stand-in — the middleware only ever reads `headers`. */
function requestWith(headers: Headers) {
  const asRecord: Record<string, string> = {};
  headers.forEach((value, key) => {
    asRecord[key] = value;
  });
  return { headers: asRecord } as unknown as Parameters<typeof middleware.requireSession>[0];
}

async function runMiddleware(
  fn: typeof middleware.requireSession,
  headers: Headers,
): Promise<{ error: unknown; passed: boolean }> {
  let error: unknown = null;
  let passed = false;
  const req = requestWith(headers);
  await fn(req, {} as never, ((err?: unknown) => {
    if (err) error = err;
    else passed = true;
  }) as never);
  return { error, passed };
}

async function signIn(password: string): Promise<Headers> {
  const response = await auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  const cookie = response.headers.get('set-cookie');
  const headers = new Headers();
  if (cookie) headers.set('cookie', cookie.split(';')[0]);
  return headers;
}

beforeAll(async () => {
  await reapStrayTestFixtures();

  // Signing up rather than inserting directly, so the password is stored exactly the way Better Auth
  // stores it and `changePassword` can verify it later.
  const created = await auth.api.signUpEmail({
    body: { email, password: FIRST_PASSWORD, name: 'Password Test Member' },
  });
  userId = created.user.id;
  // Better Auth mints this id, so unlike the other fixtures it carries no `test-` prefix and
  // `reapStrayTestFixtures` cannot find it — `afterAll` is the only thing that cleans this row up. It
  // is identifiable by its `@pinevault.test` address if a crash ever strands one.
  await db.update(users).set({ mustChangePassword: true }).where(eq(users.id, userId));
  sessionHeaders = await signIn(FIRST_PASSWORD);
});

afterAll(async () => {
  await removeTestOwner(userId);
  await pool.end();
});

describe('the gate', () => {
  it('refuses every ordinary route while the password is the admin’s', async () => {
    const { error, passed } = await runMiddleware(middleware.requireSession, sessionHeaders);

    expect(passed).toBe(false);
    expect(error).toBeInstanceOf(PasswordChangeRequiredError);
    // A distinct code, so the app can tell "finish setting yourself up" from "you may not do this".
    expect((error as InstanceType<typeof PasswordChangeRequiredError>).code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('still lets the session read its own profile, which is how the app learns to show the screen', async () => {
    const { error, passed } = await runMiddleware(
      middleware.requireSessionAllowingPasswordChange,
      sessionHeaders,
    );

    expect(passed).toBe(true);
    expect(error).toBeNull();
  });

  it('rejects no session at all before it ever considers the flag', async () => {
    const { error } = await runMiddleware(middleware.requireSessionAllowingPasswordChange, new Headers());
    expect(error).toBeInstanceOf(UnauthorizedError);
  });
});

describe('changing the password', () => {
  it('refuses a wrong current password and leaves the gate up', async () => {
    await expect(
      usersService.changeOwnPassword(sessionHeaders, userId, 'not-the-password', CHOSEN_PASSWORD),
    ).rejects.toThrow();

    const [row] = await db.select().from(users).where(eq(users.id, userId));
    expect(row.mustChangePassword).toBe(true);
  });

  it('lifts the gate once the member has chosen their own', async () => {
    await usersService.changeOwnPassword(sessionHeaders, userId, FIRST_PASSWORD, CHOSEN_PASSWORD);

    const [row] = await db.select().from(users).where(eq(users.id, userId));
    expect(row.mustChangePassword).toBe(false);

    // And the ordinary middleware now lets the same session through.
    const fresh = await signIn(CHOSEN_PASSWORD);
    const { error, passed } = await runMiddleware(middleware.requireSession, fresh);
    expect(passed).toBe(true);
    expect(error).toBeNull();
  });

  it('actually changed the password, not just the flag', async () => {
    await expect(
      auth.api.signInEmail({ body: { email, password: FIRST_PASSWORD } }),
    ).rejects.toThrow();

    const stillWorks = await auth.api.signInEmail({ body: { email, password: CHOSEN_PASSWORD } });
    expect(stillWorks.user.id).toBe(userId);
  });
});
