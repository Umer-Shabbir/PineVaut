// Spaces — a member's own named subdivisions of the allowance the admin gave them
// (DESIGN.md §3 "Space", §4.3; ARCHITECTURE.md §4 `spaces`, §8 `/api/spaces/*`).
//
// Every function takes `ownerUserId` and only ever touches that member's own spaces: a space id
// from another member resolves to NotFound, never to their data (golden rule §2 #4). Nothing here
// knows or exposes anything about the physical pool — a space is bookkeeping over the member's own
// tree, which is what keeps pooling invisible to members (DESIGN.md §5).
//
// Two limits apply to a member's data and both are checked, always (AGENTS.md §12 "fail safe"):
//   1. `users.quota_bytes`      — the hard ceiling the admin sets. Never exceeded.
//   2. `spaces.allowance_bytes` — the member's own cap on one space. NULL means "no sub-limit",
//                                 which is what a member has before they ever partition anything.
// Capped spaces may not sum past the member's quota. An uncapped space needs no such rule: the
// quota check runs beside it either way.
import { and, asc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { nodes, spaces } from '@/db/schema';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { clearDefaultSpacePreference } from '@/services/preferences';
import { getAppUser, getUsedBytes } from '@/services/users';

export type SpaceRow = typeof spaces.$inferSelect;

/** The name every member's first space gets. Nothing depends on the string beyond the copy. */
export const STARTER_SPACE_NAME = 'Personal';

export interface SpaceSummary {
  id: string;
  name: string;
  /** null = no sub-limit; this space is bounded only by the member's overall allowance. */
  allowanceBytes: number | null;
  usedBytes: number;
  /** Files and folders together — what "is this space empty?" means for deletion. */
  itemCount: number;
  createdAt: Date;
}

// Only `file` nodes that are on their way in or already stored count against an allowance; a node
// left in `error` by a failed upload holds nothing and must not hold space either. Kept identical
// to src/services/users.ts's whole-account arithmetic so the two can never disagree.
const countsTowardUsage = sql`${nodes.type} = 'file' and ${nodes.state} in ('ready', 'pending')`;

export async function listSpaces(ownerUserId: string): Promise<SpaceSummary[]> {
  const rows = await db
    .select({
      id: spaces.id,
      name: spaces.name,
      allowanceBytes: spaces.allowanceBytes,
      createdAt: spaces.createdAt,
      usedBytes: sql<string>`coalesce(sum(${nodes.sizeBytes}) filter (where ${countsTowardUsage}), 0)`,
      itemCount: sql<string>`count(${nodes.id})`,
    })
    .from(spaces)
    .leftJoin(nodes, eq(nodes.spaceId, spaces.id))
    .where(eq(spaces.ownerUserId, ownerUserId))
    .groupBy(spaces.id)
    .orderBy(asc(spaces.createdAt));

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    allowanceBytes: r.allowanceBytes,
    createdAt: r.createdAt,
    usedBytes: Number(r.usedBytes),
    itemCount: Number(r.itemCount),
  }));
}

export async function getOwnedSpace(ownerUserId: string, spaceId: string): Promise<SpaceRow> {
  const [space] = await db.select().from(spaces).where(eq(spaces.id, spaceId)).limit(1);
  if (!space || space.ownerUserId !== ownerUserId) throw new NotFoundError('Space not found.');
  return space;
}

export async function getSpaceUsedBytes(spaceId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${nodes.sizeBytes}), 0)` })
    .from(nodes)
    .where(and(eq(nodes.spaceId, spaceId), eq(nodes.type, 'file'), inArray(nodes.state, ['ready', 'pending'])));
  return Number(row?.total ?? 0);
}

async function assertNoNameCollision(ownerUserId: string, name: string, excludeId?: string): Promise<void> {
  const existing = await db
    .select({ id: spaces.id, name: spaces.name })
    .from(spaces)
    .where(eq(spaces.ownerUserId, ownerUserId));
  const collision = existing.some((s) => s.id !== excludeId && s.name.toLowerCase() === name.toLowerCase());
  if (collision) throw new ConflictError(`You already have a space called "${name}".`);
}

/**
 * Refuses an allowance that would let the member's capped spaces promise more room than the admin
 * actually gave them. Spaces left uncapped are ignored here by design — they carry no promise.
 */
async function assertAllowanceFitsQuota(
  ownerUserId: string,
  allowanceBytes: number,
  excludeSpaceId?: string,
): Promise<void> {
  const appUser = await getAppUser(ownerUserId);
  const quotaBytes = appUser?.quotaBytes ?? 0;

  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${spaces.allowanceBytes}), 0)` })
    .from(spaces)
    .where(
      and(
        eq(spaces.ownerUserId, ownerUserId),
        isNotNull(spaces.allowanceBytes),
        excludeSpaceId ? ne(spaces.id, excludeSpaceId) : undefined,
      ),
    );

  const otherCapped = Number(row?.total ?? 0);
  if (otherCapped + allowanceBytes > quotaBytes) {
    throw new ConflictError(
      'That is more room than your allowance has left to give out. Lower another space first.',
    );
  }
}

export async function createSpace(
  ownerUserId: string,
  name: string,
  allowanceBytes: number | null,
): Promise<SpaceRow> {
  await assertNoNameCollision(ownerUserId, name);
  if (allowanceBytes !== null) await assertAllowanceFitsQuota(ownerUserId, allowanceBytes);

  const [created] = await db.insert(spaces).values({ ownerUserId, name, allowanceBytes }).returning();
  return created;
}

export async function updateSpace(
  ownerUserId: string,
  spaceId: string,
  changes: { name?: string; allowanceBytes?: number | null },
): Promise<SpaceRow> {
  const space = await getOwnedSpace(ownerUserId, spaceId);

  if (changes.name !== undefined) await assertNoNameCollision(ownerUserId, changes.name, spaceId);

  if (changes.allowanceBytes !== undefined && changes.allowanceBytes !== null) {
    await assertAllowanceFitsQuota(ownerUserId, changes.allowanceBytes, spaceId);
    // Capping a space below what it already holds would leave it permanently over its own limit
    // with no way back except deleting files. Say so instead of accepting it silently.
    const usedBytes = await getSpaceUsedBytes(space.id);
    if (changes.allowanceBytes < usedBytes) {
      throw new ConflictError("That's less than this space already holds. Remove some files first.");
    }
  }

  const [updated] = await db
    .update(spaces)
    .set({
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.allowanceBytes !== undefined ? { allowanceBytes: changes.allowanceBytes } : {}),
      updatedAt: new Date(),
    })
    .where(eq(spaces.id, spaceId))
    .returning();
  return updated;
}

/**
 * Deletes an empty space. Emptiness is required rather than cascaded on purpose: deleting a space
 * would otherwise silently destroy every file in it, and DESIGN.md §5 asks destructive actions to
 * state their consequence — "empty it first" is a consequence a member can act on. `nodes.space_id`
 * is `ON DELETE RESTRICT`, so the database enforces this even if two deletes race.
 */
export async function deleteSpace(ownerUserId: string, spaceId: string): Promise<SpaceRow> {
  const space = await getOwnedSpace(ownerUserId, spaceId);

  const owned = await db.select({ id: spaces.id }).from(spaces).where(eq(spaces.ownerUserId, ownerUserId));
  if (owned.length <= 1) throw new ConflictError('This is your only space, so it cannot be deleted.');

  // Live and trashed counted separately, because they need different sentences. A space whose browser
  // looks empty but which still holds trashed files reads as a bug if it is refused with "still holds
  // 3 items" — the member can't see three items. Those files are genuinely still stored (DESIGN.md
  // §4.6), so the refusal stands; it just has to say where to look.
  const [contents] = await db
    .select({
      live: sql<string>`count(*) filter (where ${nodes.deletedAt} is null)`,
      trashed: sql<string>`count(*) filter (where ${nodes.deletedAt} is not null)`,
    })
    .from(nodes)
    .where(eq(nodes.spaceId, spaceId));

  const liveCount = Number(contents?.live ?? 0);
  const trashedCount = Number(contents?.trashed ?? 0);

  if (liveCount > 0) {
    throw new ConflictError(
      `"${space.name}" still holds ${liveCount} item${liveCount === 1 ? '' : 's'}. Empty it before deleting it.`,
    );
  }
  if (trashedCount > 0) {
    throw new ConflictError(
      `"${space.name}" looks empty but ${trashedCount} deleted item${trashedCount === 1 ? ' is' : 's are'} ` +
        'still in the trash, taking up room. Empty the trash first.',
    );
  }

  await db.delete(spaces).where(eq(spaces.id, spaceId));
  // Any member whose file browser was set to open here has to stop pointing at a space that is gone
  // (DESIGN.md §4.10). `listPreferences` refuses to hand back a stale id anyway, so this is tidiness
  // rather than correctness — done here because this is the moment the fact changes.
  await clearDefaultSpacePreference([spaceId]);
  return space;
}

/**
 * Guarantees the member has somewhere to put files. Called when an account is created and again
 * from the seed, so neither a self-signup nor an admin-created member can ever land in the app with
 * no space to browse. Idempotent.
 */
export async function ensureStarterSpace(ownerUserId: string): Promise<SpaceRow> {
  const [existing] = await db
    .select()
    .from(spaces)
    .where(eq(spaces.ownerUserId, ownerUserId))
    .orderBy(asc(spaces.createdAt))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(spaces)
    .values({ ownerUserId, name: STARTER_SPACE_NAME, allowanceBytes: null })
    .returning();
  return created;
}

export interface RoomCheck {
  ok: boolean;
  /** Which limit ran out — only meaningful when `ok` is false. */
  scope: 'account' | 'space';
  remainingBytes: number;
}

/**
 * The one place that answers "may this member store `sizeBytes` more in this space?". Both limits
 * are evaluated and the *tighter* one is reported, so the member is told the reason that actually
 * stopped them rather than whichever happened to be checked first.
 */
export async function checkRoomFor(
  ownerUserId: string,
  spaceId: string,
  sizeBytes: number,
): Promise<RoomCheck> {
  const space = await getOwnedSpace(ownerUserId, spaceId);

  const appUser = await getAppUser(ownerUserId);
  const quotaBytes = appUser?.quotaBytes ?? 0;
  const accountRemaining = Math.max(quotaBytes - (await getUsedBytes(ownerUserId)), 0);

  const spaceRemaining =
    space.allowanceBytes === null
      ? Number.POSITIVE_INFINITY
      : Math.max(space.allowanceBytes - (await getSpaceUsedBytes(spaceId)), 0);

  if (spaceRemaining < accountRemaining) {
    return { ok: sizeBytes <= spaceRemaining, scope: 'space', remainingBytes: spaceRemaining };
  }
  return { ok: sizeBytes <= accountRemaining, scope: 'account', remainingBytes: accountRemaining };
}
