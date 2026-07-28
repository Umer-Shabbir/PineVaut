// User/quota helpers shared across services (ARCHITECTURE.md §4). `usedBytes` is always
// derived (sum of a member's own file nodes) — there is no denormalized counter on `users`, to
// avoid a second source of truth that could drift.
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';
import { nodes, session, users } from '@/db/schema';
import { NotFoundError, UnauthorizedError, fromBetterAuthError } from '@/lib/errors';

/**
 * What this member is using, against their allowance.
 *
 * **Trashed files are counted, on purpose** (DESIGN.md §4.6). There is no `deleted_at` filter here and
 * there must not be one: a file in the trash is still on the pooled Drives, still costing the pool the
 * space, and still restorable — so the usage bar counts it and the Trash screen says why. Excluding it
 * would show space that isn't free, and would make a restore something that can be refused for lack of
 * room, which stops trash being a reliable undo.
 *
 * The one thing not counted is a node left in `error` by a failed upload, which holds nothing.
 */
export async function getUsedBytes(ownerUserId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${nodes.sizeBytes}), 0)` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerUserId, ownerUserId),
        eq(nodes.type, 'file'),
        inArray(nodes.state, ['ready', 'pending']),
      ),
    );
  return Number(row?.total ?? 0);
}

export async function getAppUser(userId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return row ?? null;
}

/**
 * The member replacing the password an admin handed them (Screens.md Screen 3), and the only way
 * `must_change_password` is ever cleared.
 *
 * **Reachable voluntarily as well as under the gate, since 2026-07-28.** It was written for the forced
 * change and `POST /api/me/password` was reachable from nowhere else, so a member who simply wanted a new
 * password had to ask the admin to reset it — which issues an invite link and ends their sessions
 * (ARCHITECTURE.md §5), a heavy answer to an ordinary request. Nothing about the operation had to change
 * for the voluntary case: it already requires the current password, already revokes the member's other
 * sessions, and already clears a flag that is usually already clear.
 *
 * Goes through Better Auth's own `changePassword` rather than writing a hash ourselves — that endpoint
 * owns the password format and the argon2 settings (src/auth/index.ts), and reimplementing either here
 * would be exactly the kind of homemade crypto AGENTS.md §2 #9 rules out. It needs the current
 * password, which is why Screen 3 is reached straight from logging in: the member typed it a moment
 * ago and the browser still has it, so the screen itself needs only the two fields it specifies.
 *
 * `revokeOtherSessions` is on deliberately. A temporary password may have been said out loud or written
 * down; if anyone else used it, choosing a new one should end their session too.
 *
 * That revocation is also why this returns cookies. Better Auth issues a **new** session token when it
 * revokes the old ones, and it hands that back as a `Set-Cookie` on its own response — which is
 * invisible from here unless it is asked for and passed on. Dropping it logs the member out at the
 * exact moment Screens.md Screen 3 promises to finish setting them up, so the caller must forward
 * these onto the real response.
 */
export async function changeOwnPassword(
  headers: Headers,
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<string[]> {
  let response: Response;
  try {
    response = await auth.api.changePassword({
      headers,
      body: { currentPassword, newPassword, revokeOtherSessions: true },
      asResponse: true,
    });
  } catch (err) {
    throw fromBetterAuthError(err, "Couldn't set that password.");
  }

  // `asResponse` doesn't throw on a rejected password the way the plain call does — it answers with the
  // status instead, so a failure has to be caught here as well or the flag would be cleared for a
  // password that was never accepted.
  if (!response.ok) {
    throw new UnauthorizedError('That current password is not right.');
  }

  await db.update(users).set({ mustChangePassword: false }).where(eq(users.id, userId));
  return response.headers.getSetCookie();
}

/**
 * The member changing their own display name (DESIGN.md §4.9).
 *
 * Goes through Better Auth's `updateUser` rather than writing `user.name` directly, because
 * ARCHITECTURE.md §4's closing note assigns identity fields to Better Auth's table and app-domain fields
 * to ours — writing across that line here is how the two would start disagreeing. Scoped to the session
 * by construction: the endpoint takes no user id, so it cannot be pointed at anyone else.
 *
 * The email is deliberately **not** editable. It is the member's sign-in identity, Better Auth owns the
 * uniqueness and the change-email flow needs a verification email this app cannot send (Screens.md
 * "Before you start") — so an email change is an admin conversation, not a self-service field.
 */
export async function changeOwnDisplayName(headers: Headers, displayName: string): Promise<string> {
  try {
    await auth.api.updateUser({ headers, body: { name: displayName } });
  } catch (err) {
    throw fromBetterAuthError(err, "Couldn't change that name.");
  }
  return displayName;
}

export interface OwnSession {
  id: string;
  /** Whichever one is asking. The UI must not offer to sign this one out from the "elsewhere" list. */
  current: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
}

/**
 * **Where the member is signed in** (DESIGN.md §4.9, ARCHITECTURE.md §5).
 *
 * Deliberately our own route over our own `session` rows rather than Better Auth's
 * `/api/auth/admin/list-user-sessions` and `revoke-user-session`: ARCHITECTURE.md §5 closes that whole
 * path with a `404`, and re-opening any of it to serve a member-facing feature would undo the audit that
 * closed it. The admin plugin's versions are also the wrong shape — they take *another* user's id, which
 * is precisely the capability this product has no concept for.
 *
 * **No session token ever crosses the wire.** The row's `token` is what Better Auth's revoke takes, and
 * it is a bearer credential — handing it to the browser so the browser could hand it back would make a
 * list of sessions a list of ways to *become* those sessions (golden rule §2 #5). So the client sees an
 * opaque row id, and the token is read from the database inside {@link revokeOwnSession}.
 */
export async function listOwnSessions(userId: string, currentSessionId: string | null): Promise<OwnSession[]> {
  const rows = await db
    .select({
      id: session.id,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
    })
    .from(session)
    .where(eq(session.userId, userId))
    .orderBy(desc(session.createdAt));

  return rows.map((row) => ({
    id: row.id,
    current: row.id === currentSessionId,
    ipAddress: row.ipAddress,
    // Bounded because it is attacker-controlled text that a screen renders. React escapes it, so this is
    // about a row that would otherwise be a kilobyte wide rather than about injection.
    userAgent: row.userAgent ? row.userAgent.slice(0, 300) : null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }));
}

/**
 * Ends one of the member's own sessions.
 *
 * Two authorization checks, and the outer one is ours: the row is looked up **scoped to this member's own
 * user id**, so an id belonging to somebody else's session resolves to a `404` and never reaches Better
 * Auth (golden rule §2 #4). Better Auth's own `revokeSession` then re-checks the token against the calling
 * session's user, which is belt and braces rather than the barrier.
 */
export async function revokeOwnSession(headers: Headers, userId: string, sessionId: string): Promise<void> {
  const [row] = await db
    .select({ token: session.token })
    .from(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .limit(1);
  if (!row) throw new NotFoundError();

  try {
    await auth.api.revokeSession({ headers, body: { token: row.token } });
  } catch (err) {
    throw fromBetterAuthError(err, "Couldn't sign that session out.");
  }
}

/**
 * Signs the member out everywhere except here.
 *
 * Built out of {@link revokeOwnSession}'s primitive rather than Better Auth's `revokeOtherSessions`, for
 * one reason that matters: that endpoint decides for itself which session to keep, and this one is asked
 * to keep the one the request arrived on. Doing it row by row also means a session that has already gone
 * (expired, or revoked in another tab) is a no-op rather than a failure for the whole action.
 *
 * Returns how many were ended, because "signed out of 3 other places" is a confirmation and "done" is not.
 */
export async function revokeOtherOwnSessions(
  headers: Headers,
  userId: string,
  currentSessionId: string | null,
): Promise<number> {
  const rows = await db
    .select({ token: session.token })
    .from(session)
    .where(
      currentSessionId
        ? and(eq(session.userId, userId), ne(session.id, currentSessionId))
        : eq(session.userId, userId),
    );

  let ended = 0;
  for (const row of rows) {
    try {
      await auth.api.revokeSession({ headers, body: { token: row.token } });
      ended += 1;
    } catch {
      // One stale row must not take the whole action down — the member asked to be signed out elsewhere,
      // and a session that could not be ended is reported by simply still being in the list afterwards.
      console.warn('Could not revoke one of a member\'s own sessions; it was left in place.');
    }
  }
  return ended;
}
