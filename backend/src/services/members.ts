// Household roster management (ARCHITECTURE.md §4 `users`, §8 `/api/members/*`, DESIGN.md §4.4).
// Admin-only. Delegates identity operations (create login, set password, remove login) to
// Better Auth's `admin` plugin (ARCHITECTURE.md §5) and keeps `users.role`/`quotaBytes` — the
// app-domain fields ARCHITECTURE.md §4 says belong to our own table — in sync alongside it.
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';
import { activityLog, googleAccounts, jobs, nodes, session, spaces, user, users } from '@/db/schema';
import { AppError, BadRequestError, ConflictError, NotFoundError, fromBetterAuthError } from '@/lib/errors';
import { generateTempPassword } from '@/lib/generatePassword';
import { QUEUE_MEMBER_TREE_REKEY, enqueue } from '@/jobs/queue';
import { issueInvite } from '@/services/invites';
import { scheduleChunkCleanup } from '@/services/nodes';
import { collectOwnerStoredLocations, countPendingRekeyNodes } from '@/services/storage';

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
      // The four access facts an admin sets per member (DESIGN.md §4.12). Timestamps rather than booleans
      // on the wire, so the roster can say *since when* — "suspended" and "suspended since March" are
      // different amounts of information, and the second is the one that ends an argument.
      suspendedAt: users.suspendedAt,
      readOnlyAt: users.readOnlyAt,
      maxUploadBytes: users.maxUploadBytes,
      softQuotaBytes: users.softQuotaBytes,
      mustChangePassword: users.mustChangePassword,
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

/**
 * Creates a member and returns the **invite link** to hand over (ARCHITECTURE.md §5 "Invite links",
 * Screens.md Screen 13 part two).
 *
 * *This used to return a temporary password*, generated here and read out loud to the member — and every
 * mitigation around it (forced change on first use, the middleware gate, revoking other sessions) existed
 * because that premise is bad: a spoken credential is overheard, written down, or pasted into a chat by
 * whoever was asked to pass it on, and it works from anywhere until it is used. The password below is
 * still generated, but nobody ever sees it: it exists only so the account has no usable password until the
 * invite is accepted (src/services/invites.ts).
 */
export async function createMember(headers: Headers, input: CreateMemberInput) {
  const unusablePassword = generateTempPassword();

  let created: { user: { id: string } };
  try {
    created = await auth.api.createUser({
      headers,
      body: {
        email: input.email,
        password: unusablePassword,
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
    .set({ role: input.role, quotaBytes: input.quotaBytes })
    .where(eq(users.id, created.user.id))
    .returning();

  // Arms the gate, replaces the unusable password with different unusable randomness, and returns the
  // link. `issueInvite` is the single place that does all three, so creating a member and resetting one
  // cannot drift apart (Screens.md Screen 14: "reuse that exact pattern").
  return { member: appUser, invite: await issueInvite(headers, created.user.id) };
}

export async function updateQuota(userId: string, quotaBytes: number) {
  const [updated] = await db.update(users).set({ quotaBytes }).where(eq(users.id, userId)).returning();
  return updated;
}

/**
 * Resets a member's way in (`POST /api/members/:id/reset-password`, Screens.md Screen 14).
 *
 * *This used to mint a second temporary password.* It now issues a fresh invite link, which is the same
 * act with the premise removed (ARCHITECTURE.md §5 "Invite links") — and the same function the create path
 * uses, so the two cannot drift. The route keeps its name: from the admin's side this is still "reset this
 * person's password", and it still is one — `issueInvite` replaces the stored password with randomness
 * nobody sees, so the old one stops working immediately rather than when the link is used.
 *
 * Any previously outstanding link stops working at the same moment, because the stored nonce hash is
 * overwritten. That is the property that makes "I sent it to the wrong person" recoverable.
 */
export async function reissueMemberInvite(headers: Headers, userId: string) {
  try {
    return await issueInvite(headers, userId);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw fromBetterAuthError(err, "Couldn't reset that member's access.");
  }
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

// ── Access, short of removal (DESIGN.md §4.12, ARCHITECTURE.md §5) ──────────

/** The member as the access controls need them, with the display name a refusal has to quote. */
async function requireMember(userId: string) {
  const [row] = await db
    .select({
      id: users.id,
      role: users.role,
      displayName: user.name,
      quotaBytes: users.quotaBytes,
      suspendedAt: users.suspendedAt,
      readOnlyAt: users.readOnlyAt,
      maxUploadBytes: users.maxUploadBytes,
      softQuotaBytes: users.softQuotaBytes,
    })
    .from(users)
    .innerJoin(user, eq(user.id, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw new NotFoundError('That member no longer exists.');
  return row;
}

/**
 * Suspends or reinstates a member: they cannot sign in, and **every file they have is kept**
 * (`users.suspended_at`, ARCHITECTURE.md §5 "Suspending a member").
 *
 * **The proportionate middle of a product that only had removal.** Removing somebody destroys their whole
 * tree and every copy of it on the pooled Drives, deliberately and irreversibly (§3 "Removing a member").
 * There was nothing between that and doing nothing — so a lost laptop, a household argument, or a member
 * who has simply stopped using the vault had one available answer and it was the permanent one.
 *
 * **Ours, not Better Auth's `ban-user`.** That endpoint is one of the fifteen §5 closed with a `404` after
 * an audit, and it writes better-auth's own `user.banned` while every authorization decision in this app
 * reads `users` — the same two-columns-that-must-agree split §5 records as a route to a worse endpoint.
 * One gate, in `requireSession`, over one column in our own table.
 *
 * Two refusals, both about locking the household out of itself: an admin cannot suspend themselves, and the
 * last admin who *can* sign in cannot be suspended. The second is the same rule `removeMember` carries and
 * it has to be stated in terms of who can actually get in — an unsuspended count, not a role count — or
 * suspending admins one at a time reaches the same dead end by a different route.
 */
export async function setMemberSuspended(
  headers: Headers,
  actingAdminId: string,
  userId: string,
  suspended: boolean,
): Promise<{ suspendedAt: Date | null }> {
  const target = await requireMember(userId);

  if (suspended) {
    if (userId === actingAdminId) {
      throw new ConflictError("You can't suspend your own account — you would be locked out of the household.");
    }
    if (target.role === 'admin') {
      const [{ signedInAdmins }] = await db
        .select({ signedInAdmins: sql<string>`count(*)` })
        .from(users)
        .where(and(eq(users.role, 'admin'), ne(users.id, userId), sql`${users.suspendedAt} is null`));
      if (Number(signedInAdmins) === 0) {
        throw new ConflictError('At least one admin has to be able to sign in.');
      }
    }
  }

  const suspendedAt = suspended ? new Date() : null;
  await db.update(users).set({ suspendedAt }).where(eq(users.id, userId));

  // Suspending has to *end* the sessions they already have, not only refuse the next sign-in. The
  // middleware gate refuses every route either way (src/auth/middleware.ts), so this is tidiness rather
  // than the barrier — but leaving a live session row behind would make "cannot sign in" read as "cannot
  // sign in again", which is not what an admin pressing this means. Best-effort against Better Auth's own
  // API, exactly as `issueInvite` is, and for the same reason: the gate is up regardless.
  if (suspended) {
    try {
      await auth.api.revokeUserSessions({ headers, body: { userId } });
    } catch (err) {
      console.error('Could not revoke sessions while suspending a member:', err instanceof Error ? err.message : err);
    }
  }

  return { suspendedAt };
}

/**
 * Puts one member into (or out of) read-only: they may browse and download, and may not add or destroy
 * anything (`users.read_only_at`, DESIGN.md §4.12).
 *
 * **The line is bytes, and it is drawn deliberately.** Uploading, copying, deleting, purging and emptying
 * the trash are refused; renaming, moving, starring and organising spaces are not. Those are the acts that
 * change what the pool is holding, and the ones left alone cannot cost anybody a file. A half-defined
 * read-only mode would be worse than none — a member who can still delete is not read-only — so the rule is
 * stated here, enforced in one middleware (`denyWhenReadOnly`), and applied to the tus endpoint by hand for
 * the reason §5 gives about that route.
 */
export async function setMemberReadOnly(userId: string, readOnly: boolean): Promise<{ readOnlyAt: Date | null }> {
  await requireMember(userId);
  const readOnlyAt = readOnly ? new Date() : null;
  await db.update(users).set({ readOnlyAt }).where(eq(users.id, userId));
  return { readOnlyAt };
}

/**
 * Makes a member choose a new password next time, **without touching the one they have**
 * (`users.must_change_password`, ARCHITECTURE.md §5).
 *
 * The column and the middleware gate already existed; what did not exist was a way for an admin to set it
 * on its own. The only path to it was `reset-password`, which replaces the stored password with randomness
 * nobody sees, ends every session they had and issues a link to hand over — the right answer when somebody
 * has *lost* their way in, and a very heavy one for "this password has been around a while, pick a new one".
 *
 * This is the light version: their current password still works, so Screen 3 can ask for it and they can
 * choose a replacement themselves, unaided. Nothing is revoked and nothing has to be handed over.
 *
 * Refused for a member who already has an outstanding invite, because there is nothing to change from: no
 * password anybody knows exists, so Screen 3 could not be completed and the flag would strand them.
 */
export async function requirePasswordChange(userId: string): Promise<void> {
  const [row] = await db
    .select({ id: users.id, inviteTokenHash: users.inviteTokenHash, mustChangePassword: users.mustChangePassword })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw new NotFoundError('That member no longer exists.');
  if (row.inviteTokenHash) {
    throw new ConflictError(
      "This member hasn't set a password yet — they still have an invite link outstanding, which already asks them to choose one.",
    );
  }
  if (row.mustChangePassword) return;
  await db.update(users).set({ mustChangePassword: true }).where(eq(users.id, userId));
}

export interface MemberLimits {
  /** Largest single file, or null for no limit. */
  maxUploadBytes: number | null;
  /** Where warnings start, short of the allowance. Advisory only — nothing is ever refused for it. */
  softQuotaBytes: number | null;
}

/**
 * Sets the two per-member limits that are not the allowance (DESIGN.md §4.12).
 *
 * The quota was binary — allowed or refused — and the refusal arrives in the middle of the upload somebody
 * was trying to finish. These are the two things an admin could not previously say: *no single file larger
 * than this*, which is a different question from a total; and *tell them before they hit the wall*, which is
 * advisory and never refuses anything.
 *
 * The soft threshold is refused above the allowance rather than clamped, on the settings registry's own
 * argument (§11): a threshold that could never fire is not a threshold, and silently correcting the number
 * would show the admin a value that isn't the one they set.
 */
export async function setMemberLimits(userId: string, limits: MemberLimits): Promise<MemberLimits> {
  const target = await requireMember(userId);

  if (limits.maxUploadBytes !== null && (!Number.isInteger(limits.maxUploadBytes) || limits.maxUploadBytes < 1)) {
    throw new BadRequestError('A maximum upload size has to be at least one byte, or left unset for no limit.');
  }
  if (limits.softQuotaBytes !== null) {
    if (!Number.isInteger(limits.softQuotaBytes) || limits.softQuotaBytes < 0) {
      throw new BadRequestError('A warning threshold has to be a whole number of bytes, or left unset.');
    }
    if (limits.softQuotaBytes > target.quotaBytes) {
      throw new ConflictError(
        `A warning threshold above ${target.displayName}'s allowance could never fire. Set it below the allowance, or leave it unset.`,
      );
    }
  }

  await db
    .update(users)
    .set({ maxUploadBytes: limits.maxUploadBytes, softQuotaBytes: limits.softQuotaBytes })
    .where(eq(users.id, userId));
  return limits;
}

export interface TreeTransfer {
  spaces: number;
  files: number;
  bytes: number;
  /** How far past their allowance this leaves the recipient, or 0. Warned about, never refused (§4.4). */
  overBytes: number;
  /** Spaces that had to be renamed because the recipient already had that name. */
  renamed: { from: string; to: string }[];
  /** Transferred spaces that were carrying a sub-allowance, which is dropped — see below. */
  allowancesCleared: number;
  /**
   * The `jobs` row tracking the background re-key (`src/jobs/memberTreeRekey.ts`), or null when there
   * was nothing to re-key — an empty tree needs no follow-up work at all.
   *
   * The ownership change above is already real and complete by the time this function returns: the
   * recipient owns these files, counts them against their quota, and sees them in their sidebar. What
   * this job id tracks is a **separate, slower fact** — whether the ciphertext on Drive has caught up to
   * what the database already says (ARCHITECTURE.md §6 "Per-user data keys"). Until it finishes, the
   * recipient's own download of a transferred file will fail its integrity check, which is why the admin
   * is shown progress rather than being told the transfer is finished the moment this call returns.
   */
  rekeyJobId: string | null;
}

/**
 * Hands one member's whole tree to another member (`POST /api/members/:id/transfer`, DESIGN.md §4.12).
 *
 * **This is a product decision, not an implementation detail, and it is worth saying what it changes.**
 * ARCHITECTURE.md §3 justified destroying a departing member's files with "there is nobody to inherit a
 * departed member's tree" — which was true, and true *because there was no mechanism*. This is the
 * mechanism. It does not change what removal does: removing a member still destroys everything they own,
 * and that is still the only path by which a member's files can be destroyed. What changes is that an admin
 * now has something to do first.
 *
 * **Whole spaces move, not files into the recipient's spaces.** A space belongs to exactly one member
 * (§4 `spaces`) and `nodes.space_id` is `NOT NULL`, so the tree has to arrive somewhere — and re-parenting
 * a hundred files into a space the recipient already organises would mix two people's filing into one
 * folder listing with no way back. Moving the container keeps the departing member's structure intact and
 * recognisable, which is the point of inheriting it at all.
 *
 * **Sub-allowances are dropped.** `src/services/spaces.ts` holds the invariant that a member's *capped*
 * spaces never sum past their quota; carrying a cap across could break it on arrival, and a cap set by
 * somebody who has left is not a decision the recipient made. They come in uncapped, which is the state
 * every starter space is in, and the report says how many were cleared.
 *
 * **Over-allowance is warned about, never refused**, which is DESIGN.md §4.4's posture applied where it
 * matters most: refusing the transfer would leave the files with a member who is being removed, and the
 * alternative to a slightly over-allowance recipient is deleting the household's photographs. The recipient
 * simply meets a real limit sooner, exactly as §4.5 describes for a quota lowered under existing use.
 */
export async function transferMemberTree(fromUserId: string, toUserId: string): Promise<TreeTransfer> {
  if (fromUserId === toUserId) throw new BadRequestError('Choose a different member to transfer to.');

  const source = await requireMember(fromUserId);
  const recipient = await requireMember(toUserId);

  // A recipient who cannot sign in cannot reach what they have just been given, and the files would be
  // stranded behind a suspension somebody has to remember to lift (AGENTS.md §12 "fail safe").
  if (recipient.suspendedAt) {
    throw new ConflictError(
      `${recipient.displayName} is suspended and couldn't reach these files. Reinstate them first, or choose somebody else.`,
    );
  }

  const sourceSpaces = await db
    .select()
    .from(spaces)
    .where(eq(spaces.ownerUserId, fromUserId))
    .orderBy(spaces.createdAt);

  const recipientSpaces = await db
    .select({ name: spaces.name })
    .from(spaces)
    .where(eq(spaces.ownerUserId, toUserId));

  // Case-insensitively, as space naming has always been (`src/services/spaces.ts`) — a unique index would
  // not do this, which is why that check is in the service and why this one has to match it.
  const taken = new Set(recipientSpaces.map((s) => s.name.toLowerCase()));
  const renamed: { from: string; to: string }[] = [];
  const plan: { id: string; name: string; clearedAllowance: boolean }[] = [];

  for (const space of sourceSpaces) {
    let name = space.name;
    if (taken.has(name.toLowerCase())) {
      // Named after where it came from, which is the thing the recipient needs to know about a space that
      // has just appeared in their sidebar. Numbered only if that collides too.
      name = `${space.name} (from ${source.displayName})`;
      let suffix = 2;
      while (taken.has(name.toLowerCase())) {
        name = `${space.name} (from ${source.displayName}) ${suffix}`;
        suffix += 1;
      }
      renamed.push({ from: space.name, to: name });
    }
    taken.add(name.toLowerCase());
    plan.push({ id: space.id, name, clearedAllowance: space.allowanceBytes !== null });
  }

  const [counts] = await db
    .select({
      files: sql<string>`count(*) filter (where ${nodes.type} = 'file')`,
      bytes: sql<string>`coalesce(sum(${nodes.sizeBytes}) filter (where ${nodes.type} = 'file'), 0)`,
    })
    .from(nodes)
    .where(eq(nodes.ownerUserId, fromUserId));

  // One transaction, because a tree half-transferred is a tree whose nodes and spaces disagree about who
  // owns them — and `nodes.owner_user_id` and `spaces.owner_user_id` are both `RESTRICT` against `users`,
  // so the half-state would also block the removal this exists to unblock.
  //
  // Every moved node is also stamped with `pending_rekey_from_user_id = fromUserId` in the same
  // transaction as the ownership flip: the two facts ("this file now belongs to the recipient" and "its
  // bytes still need re-keying to match") have to land together, or a crash between them would leave a
  // node that looks owned by the recipient with nothing marking that its ciphertext is not actually
  // theirs yet (ARCHITECTURE.md §6 "Per-user data keys").
  await db.transaction(async (tx) => {
    for (const space of plan) {
      await tx
        .update(spaces)
        .set({ ownerUserId: toUserId, name: space.name, allowanceBytes: null, updatedAt: new Date() })
        .where(eq(spaces.id, space.id));
    }
    await tx
      .update(nodes)
      .set({ ownerUserId: toUserId, pendingRekeyFromUserId: fromUserId })
      .where(eq(nodes.ownerUserId, fromUserId));
  });

  const bytes = Number(counts?.bytes ?? 0);
  const [recipientUsage] = await db
    .select({ used: sql<string>`coalesce(sum(${nodes.sizeBytes}), 0)` })
    .from(nodes)
    .where(
      and(eq(nodes.ownerUserId, toUserId), eq(nodes.type, 'file'), sql`${nodes.state} in ('ready', 'pending')`),
    );

  // Nothing to re-key if nothing moved — an empty tree needs no background work and no job row to poll.
  let rekeyJobId: string | null = null;
  if (Number(counts?.files ?? 0) > 0) {
    const [job] = await db
      .insert(jobs)
      .values({
        type: 'member-tree-rekey',
        userId: toUserId,
        subject: `Files handed over from ${source.displayName}`,
        status: 'queued',
        progress: 0,
      })
      .returning({ id: jobs.id });
    rekeyJobId = job.id;

    const queued = await enqueue(QUEUE_MEMBER_TREE_REKEY, { fromUserId, toUserId, jobId: job.id });
    if (queued === null) {
      // Same posture as any other job the runner couldn't accept (`src/services/upload.ts` `failUpload`):
      // the ownership change already happened and is not undone — only the re-key is stuck — so the row
      // says so rather than silently leaving an admin to wonder why files never open.
      await db
        .update(jobs)
        .set({ status: 'failed', error: "This server isn't processing background work right now." })
        .where(eq(jobs.id, job.id));
    }
  }

  return {
    spaces: plan.length,
    files: Number(counts?.files ?? 0),
    bytes,
    overBytes: Math.max(Number(recipientUsage?.used ?? 0) - recipient.quotaBytes, 0),
    renamed,
    allowancesCleared: plan.filter((s) => s.clearedAllowance).length,
    rekeyJobId,
  };
}

export interface RekeyProgress {
  status: 'queued' | 'active' | 'completed' | 'failed';
  /** How many nodes are still waiting to be re-keyed — 0 once the job is done. */
  remaining: number;
  error: string | null;
}

/** Progress on a tree transfer's background re-key, for the admin dialog to poll. */
export async function getRekeyProgress(jobId: string, fromUserId: string, toUserId: string): Promise<RekeyProgress> {
  const [job] = await db
    .select({ status: jobs.status, error: jobs.error })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  if (!job) throw new NotFoundError('That transfer is no longer being tracked.');

  return {
    status: job.status,
    remaining: await countPendingRekeyNodes(fromUserId, toUserId),
    error: job.error,
  };
}

export function getMemberActivity(userId: string) {
  return db
    .select()
    .from(activityLog)
    .where(eq(activityLog.userId, userId))
    .orderBy(desc(activityLog.occurredAt))
    .limit(50);
}
