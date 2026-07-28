// User/quota helpers shared across services (ARCHITECTURE.md §4). `usedBytes` is always
// derived (sum of a member's own file nodes) — there is no denormalized counter on `users`, to
// avoid a second source of truth that could drift.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';
import { nodes, users } from '@/db/schema';
import { UnauthorizedError, fromBetterAuthError } from '@/lib/errors';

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
