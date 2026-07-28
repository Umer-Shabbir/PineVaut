// Linked Google Drive accounts (ARCHITECTURE.md §4 `google_accounts`, §8 `/api/accounts/*`) —
// reading the pool and taking a Drive back out of it. Admin-only (AGENTS.md §2 #11).
//
// Rows are created next door in src/services/accountLinks.ts, which owns the OAuth consent flow
// (ARCHITECTURE.md §5 "Resource OAuth"); no token is opened in this file — removal delegates the
// revoke back to that module so the refresh token stays readable in exactly one place.
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { chunkLocations, chunks, googleAccounts, user, users } from '@/db/schema';
import { CHUNK_OVERHEAD_BYTES } from '@/lib/chunkCrypto';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { QUEUE_ACCOUNT_EVACUATION, enqueue } from '@/jobs/queue';
import { revokeAccountGrant } from '@/services/accountLinks';
import { driveReserveBytes, measureAccountLoad, replicaCount, usableFreeBytes } from '@/services/storage';

const accountColumns = {
  id: googleAccounts.id,
  googleEmail: googleAccounts.googleEmail,
  ownerName: user.name,
  // Which member linked it. Needed because removing a member has to know whether one of these is
  // theirs — a Drive still in the pool blocks that removal (src/services/members.ts), and the
  // confirmation has to say so before the admin types anything rather than failing afterwards.
  ownerUserId: googleAccounts.ownerUserId,
  totalBytes: googleAccounts.totalBytes,
  usedBytes: googleAccounts.usedBytes,
  status: googleAccounts.status,
  linkedAt: googleAccounts.linkedAt,
  // Files with at least one copy on this account — what Screen 12 has to state before the admin
  // removes it, and what makes the removal consequential rather than administrative.
  filesWithCopyHere: sql<string>`coalesce((
    select count(distinct ${chunks.nodeId}) from ${chunkLocations}
    join ${chunks} on ${chunks.id} = ${chunkLocations.chunkId}
    where ${chunkLocations.googleAccountId} = ${googleAccounts.id}
  ), 0)`,
  // What PineVault itself keeps here, in ciphertext bytes — the figure that has to be rebuilt
  // elsewhere before this Drive can leave. Deliberately not `used_bytes`: that column starts from
  // Drive's own `about.get` at link time (ARCHITECTURE.md §4) and so counts the owner's personal
  // files, which no removal ever has to rebuild.
  storedBytes: sql<string>`coalesce((
    select sum(${chunks.sizeBytes}) + count(*) * ${CHUNK_OVERHEAD_BYTES} from ${chunkLocations}
    join ${chunks} on ${chunks.id} = ${chunkLocations.chunkId}
    where ${chunkLocations.googleAccountId} = ${googleAccounts.id}
  ), 0)`,
} as const;

function withOwnerJoin() {
  return db
    .select(accountColumns)
    .from(googleAccounts)
    .innerJoin(users, eq(users.id, googleAccounts.ownerUserId))
    .innerJoin(user, eq(user.id, users.id));
}

function toRow<T extends { filesWithCopyHere: string; storedBytes: string }>(row: T) {
  return {
    ...row,
    filesWithCopyHere: Number(row.filesWithCopyHere),
    storedBytes: Number(row.storedBytes),
  };
}

export async function listAccounts() {
  const rows = await withOwnerJoin().orderBy(desc(googleAccounts.linkedAt));
  return rows.map(toRow);
}

export async function getAccount(id: string) {
  const [account] = await withOwnerJoin().where(eq(googleAccounts.id, id)).limit(1);
  if (!account) throw new NotFoundError('Account not found.');
  return toRow(account);
}

export interface RemovalPreflight {
  /** Chunk copies physically on this account; zero means removal costs the pool nothing. */
  copies: number;
  /** Ciphertext bytes to re-replicate elsewhere first. */
  storedBytes: number;
  otherActiveAccounts: number;
  otherFreeBytes: number;
  hasRoom: boolean;
}

/**
 * Whether the rest of the pool could take on what this Drive is holding — the question Screen 12
 * answers before it will let the admin near the destructive button.
 *
 * Two conditions, and the account-count one is the easy half to miss: a chunk's copies have to sit
 * on {@link replicaCount} *different* Drives (ARCHITECTURE.md §7), and the outgoing one can't be one
 * of them, so there have to be that many others still active. Removing a Drive from a two-Drive pool
 * therefore cannot preserve redundancy no matter how much free space the survivor has.
 */
export async function preflightRemoval(id: string): Promise<RemovalPreflight> {
  const load = await measureAccountLoad(id);
  const wanted = await replicaCount();

  // The same expression the allocator uses, reserve and all (`usableFreeBytes`,
  // src/services/storage.ts). Computing "free" differently here is how a removal gets approved against
  // room the allocator will then refuse to use — the evacuation would stall part-way with the Drive
  // already marked `leaving`, which is worse than refusing up front.
  const freeBytes = usableFreeBytes(await driveReserveBytes());
  const [others] = await db
    .select({
      accounts: sql<string>`count(*)`,
      freeBytes: sql<string>`coalesce(sum(${freeBytes}), 0)`,
    })
    .from(googleAccounts)
    .where(and(ne(googleAccounts.id, id), eq(googleAccounts.status, 'active')));

  const otherActiveAccounts = Number(others?.accounts ?? 0);
  const otherFreeBytes = Number(others?.freeBytes ?? 0);

  return {
    copies: load.copies,
    storedBytes: load.storedBytes,
    otherActiveAccounts,
    otherFreeBytes,
    hasRoom: load.copies === 0 || (otherActiveAccounts >= wanted && otherFreeBytes >= load.storedBytes),
  };
}

export type RemovalOutcome =
  | { status: 'removed' }
  | { status: 'evacuating'; copies: number; storedBytes: number };

/**
 * Starts taking a Drive out of the pool (`DELETE /api/accounts/:id`, Screens.md Screen 12).
 *
 * An account holding nothing goes immediately — the common case of a Drive linked by mistake, which
 * an admin must be able to undo even in a two-account pool. An account holding copies is refused
 * outright when the rest of the pool couldn't rebuild them, and otherwise handed to the queue:
 * moving bytes between Drives is exactly the work golden rule §2 #7 keeps out of an HTTP handler.
 *
 * The row is not deleted here. `chunk_locations.google_account_id` is `ON DELETE RESTRICT`
 * (ARCHITECTURE.md §4), so the account stays in the pool — visibly, honestly, and marked `leaving` —
 * until the last copy has been re-replicated and {@link finalizeAccountRemoval} can drop it.
 *
 * Safe to call again on an account that is already `leaving`, which is also the only way back if an
 * evacuation gave up: the preflight re-measures what is left, and an account that turns out to be empty
 * already is finalized on the spot. So "Remove from pool" doubles as "carry on removing it".
 */
export async function beginAccountRemoval(id: string): Promise<RemovalOutcome> {
  await getAccount(id);
  const preflight = await preflightRemoval(id);

  if (preflight.copies === 0) {
    await finalizeAccountRemoval(id);
    return { status: 'removed' };
  }

  const wanted = await replicaCount();
  if (preflight.otherActiveAccounts < wanted) {
    throw new ConflictError(
      `Removing this Drive would leave the pool with ${preflight.otherActiveAccounts} working ` +
        `${preflight.otherActiveAccounts === 1 ? 'account' : 'accounts'}, and every file needs a copy on ` +
        `${wanted} different ones. Add another Drive to the pool first.`,
    );
  }

  if (preflight.otherFreeBytes < preflight.storedBytes) {
    throw new ConflictError(
      'The rest of the pool does not have room to rebuild what this Drive is holding, so it cannot be removed yet.',
    );
  }

  // Marked before the job is queued, and for two reasons. The visible one is that Screen 10 shows a
  // "leaving" pill from now on, so an admin who reloads still sees the truth instead of a Drive that looks
  // like any other. The load-bearing one is that the allocator only writes to `active` accounts
  // (`chooseTargets`, src/services/storage.ts), so this is what stops new copies landing on a Drive while
  // it is being emptied — otherwise the evacuation would be handed fresh work by every upload that chose
  // it, and could chase its own tail.
  await db.update(googleAccounts).set({ status: 'leaving' }).where(eq(googleAccounts.id, id));

  const queued = await enqueue(QUEUE_ACCOUNT_EVACUATION, { googleAccountId: id });
  if (queued === null) {
    // Put it back: without the runner nothing would ever move the copies, and a Drive left marked
    // "leaving" would be both a lie and quietly excluded from the pool it is still part of.
    await db.update(googleAccounts).set({ status: 'active' }).where(eq(googleAccounts.id, id));
    throw new ConflictError(
      "The background worker isn't running, so this Drive's files can't be rebuilt elsewhere yet. Try again shortly.",
    );
  }

  return { status: 'evacuating', copies: preflight.copies, storedBytes: preflight.storedBytes };
}

/**
 * Drops the row once the account holds nothing, and hands the grant back to Google.
 *
 * The emptiness check is re-run here rather than trusted from the caller: an upload that landed on
 * this Drive while it was being evacuated would otherwise have a copy deleted out from under it. The
 * `ON DELETE RESTRICT` on `chunk_locations` is the backstop if one slips in between the check and the
 * delete — the statement fails, the job retries, and the new copy is evacuated on the next pass.
 */
export async function finalizeAccountRemoval(id: string): Promise<void> {
  const [remaining] = await db
    .select({ copies: sql<string>`count(*)` })
    .from(chunkLocations)
    .where(eq(chunkLocations.googleAccountId, id));

  if (Number(remaining?.copies ?? 0) > 0) {
    throw new ConflictError('That Drive still holds copies, so it cannot leave the pool yet.');
  }

  // Revoked before the row goes, because the row is where the token is.
  await revokeAccountGrant(id);
  await db.delete(googleAccounts).where(eq(googleAccounts.id, id));
}
