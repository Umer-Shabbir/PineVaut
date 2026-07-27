// Household roster management (ARCHITECTURE.md §4 `users`, §8 `/api/members/*`, DESIGN.md §4.4).
// Admin-only. Delegates identity operations (create login, set password, remove login) to
// Better Auth's `admin` plugin (ARCHITECTURE.md §5) and keeps `users.role`/`quotaBytes` — the
// app-domain fields ARCHITECTURE.md §4 says belong to our own table — in sync alongside it.
import { desc, eq, sql } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';
import { activityLog, googleAccounts, nodes, session, spaces, user, users } from '@/db/schema';
import { ConflictError, NotFoundError, fromBetterAuthError } from '@/lib/errors';
import { generateTempPassword } from '@/lib/generatePassword';
import { scheduleChunkCleanup } from '@/services/nodes';
import { collectOwnerStoredLocations } from '@/services/storage';

export async function listMembers() {
  const rows = await db
    .select({
      id: users.id,
      role: users.role,
      quotaBytes: users.quotaBytes,
      displayName: user.name,
      email: user.email,
      usedBytes: sql<string>`coalesce((
        select sum(n.size_bytes) from nodes n
        where n.owner_user_id = ${users.id} and n.type = 'file' and n.state in ('ready', 'pending')
      ), 0)`,
      lastActiveAt: sql<string | null>`(select max(${session.updatedAt}) from ${session} where ${session.userId} = ${users.id})`,
    })
    .from(users)
    .innerJoin(user, eq(user.id, users.id));

  return rows.map((row) => ({ ...row, usedBytes: Number(row.usedBytes) }));
}

export interface CreateMemberInput {
  displayName: string;
  email: string;
  role: 'admin' | 'member';
  quotaBytes: number;
}

export async function createMember(headers: Headers, input: CreateMemberInput) {
  const tempPassword = generateTempPassword();

  let created: { user: { id: string } };
  try {
    created = await auth.api.createUser({
      headers,
      body: {
        email: input.email,
        password: tempPassword,
        name: input.displayName,
        // Better Auth's own type only allows "user" | "admin" because we haven't configured a
        // custom `roles` access-control map; at runtime any string is accepted when
        // `opts.roles` is unset (node_modules/better-auth/dist/plugins/admin/routes.mjs
        // createUser handler). Our real role vocabulary is 'admin' | 'member'
        // (ARCHITECTURE.md §4) — `users.role` below is the source of truth we actually use.
        role: input.role as unknown as 'admin' | 'user',
      },
    });
  } catch (err) {
    throw fromBetterAuthError(err, "Couldn't create that member.");
  }

  // auth's own databaseHooks.user.create.after (src/auth/index.ts) already inserted a `users`
  // row with placeholder defaults immediately above, inside auth.api.createUser — set the
  // admin-specified role/quota on it rather than inserting a second time.
  const [appUser] = await db
    .update(users)
    // The admin chose this password, so the member has to choose their own before they can do
    // anything else (Screens.md Screen 13 part two promises exactly that; Screen 3 is where it happens).
    .set({ role: input.role, quotaBytes: input.quotaBytes, mustChangePassword: true })
    .where(eq(users.id, created.user.id))
    .returning();

  return { member: appUser, tempPassword };
}

export async function updateQuota(userId: string, quotaBytes: number) {
  const [updated] = await db.update(users).set({ quotaBytes }).where(eq(users.id, userId)).returning();
  return updated;
}

export async function resetMemberPassword(headers: Headers, userId: string) {
  const tempPassword = generateTempPassword();
  try {
    await auth.api.setUserPassword({ headers, body: { userId, newPassword: tempPassword } });
  } catch (err) {
    throw fromBetterAuthError(err, "Couldn't reset that member's password.");
  }
  // Same handover as creating them (Screens.md Screen 14: "reuse that exact pattern"), so the same
  // obligation follows — this password was chosen by the admin, and the member replaces it on first use.
  await db.update(users).set({ mustChangePassword: true }).where(eq(users.id, userId));
  return tempPassword;
}

/**
 * Removes a member and everything they own — their login, their spaces, their whole file tree, and
 * every copy of their files on the pooled Drives (Screens.md Screen 13, Screen 14, both of which
 * offer "remove" as a plain action).
 *
 * **Deleting their data is the decision, not a side effect** (product decision, 2026-07-27). A
 * household member who leaves takes their files with them; there is nobody to hand a departed
 * member's tree to, and leaving it in place would keep charging the pool for files nobody can reach.
 * It is destructive and irreversible, so the confirmation in front of it states what will be
 * destroyed and makes the admin type the member's name (frontend/src/components/RemoveMemberDialog.tsx).
 *
 * The order is the same one `deleteNode` uses, for the same reason: the chunk locations are read
 * *before* anything is deleted, because `chunks` cascades from `nodes` and `chunk_locations` from
 * `chunks`, so the delete would otherwise take the only record of which Drive files to remove with
 * it. The Drive calls then happen on the queue, never here (golden rule §2 #7).
 *
 * `nodes.owner_user_id` and `spaces.owner_user_id` are both `ON DELETE RESTRICT` against `users`
 * (schema.ts), and `users` cascades from Better Auth's `user` — which is why this has to empty both
 * tables itself before handing the identity to Better Auth. That restrict is deliberate: it is what
 * stops a member's files from being destroyed by any path other than this one.
 */
export async function removeMember(headers: Headers, userId: string): Promise<void> {
  const [target] = await db
    .select({ id: users.id, role: users.role, displayName: user.name })
    .from(users)
    .innerJoin(user, eq(user.id, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!target) throw new NotFoundError('That member no longer exists.');

  if (target.role === 'admin') {
    const [{ adminCount }] = await db
      .select({ adminCount: sql<number>`count(*)` })
      .from(users)
      .where(eq(users.role, 'admin'));
    if (Number(adminCount) <= 1) throw new ConflictError('At least one admin must remain.');
  }

  // A Drive this member linked is not theirs to lose along with their files: it holds copies of
  // *other* members' files too, and taking it out of the pool means re-replicating all of those
  // somewhere else first — which can take a while and can legitimately be refused for lack of room
  // (Screens.md Screen 12, src/services/accounts.ts). Folding that into a member removal would hide
  // an arbitrarily long, refusable operation behind a confirmation about somebody's account. So this
  // refuses and names the Drive instead (AGENTS.md §12 "fail safe").
  const pooledDrives = await db
    .select({ googleEmail: googleAccounts.googleEmail })
    .from(googleAccounts)
    .where(eq(googleAccounts.ownerUserId, userId));
  if (pooledDrives.length > 0) {
    throw new ConflictError(
      pooledDrives.length === 1
        ? `${pooledDrives[0].googleEmail} is still one of the pooled Drives and holds copies of other people's files. Remove it from the pool first, then remove ${target.displayName}.`
        : `${pooledDrives.length} Drives that ${target.displayName} linked are still in the pool and hold copies of other people's files. Remove them from the pool first.`,
    );
  }

  const locations = await collectOwnerStoredLocations(userId);

  // Their tree and their spaces go together, in that order: `nodes.space_id` is `ON DELETE RESTRICT`
  // against `spaces`. Descendants come with their parents via `nodes.parent_id`'s cascade.
  await db.transaction(async (tx) => {
    await tx.delete(nodes).where(eq(nodes.ownerUserId, userId));
    await tx.delete(spaces).where(eq(spaces.ownerUserId, userId));
  });

  // Identity last, and not inside that transaction — Better Auth owns its own tables (see this
  // file's header) and this is an API call, not a statement we can enlist. If it fails, the member is
  // left with an emptied vault and the admin can retry the removal; the reverse order is not an
  // option, because the foreign keys above refuse it outright.
  try {
    await auth.api.removeUser({ headers, body: { userId } });
  } catch (err) {
    throw fromBetterAuthError(err, "Couldn't remove that member.");
  }
  // `users.id` cascades from Better Auth's `user` row, and `activity_log` from `users` (schema.ts).

  await scheduleChunkCleanup(locations);
}

export function getMemberActivity(userId: string) {
  return db
    .select()
    .from(activityLog)
    .where(eq(activityLog.userId, userId))
    .orderBy(desc(activityLog.occurredAt))
    .limit(50);
}
