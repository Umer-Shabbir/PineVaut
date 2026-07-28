// The virtual file tree (ARCHITECTURE.md §4 `nodes`, §8 `/api/nodes/*`). Every function here
// takes `ownerUserId` and only ever touches that user's own subtree — golden rule §2 #4: a node
// reference is meaningless without an authorization check, and members (admins included, for
// their own files) only ever see their own tree (DESIGN.md §2).
//
// Since spaces (DESIGN.md §3) every node also belongs to exactly one of the owner's spaces, and
// `parentId === null` means "at the root of that space" rather than "at the root of everything".
// A space id is authorized the same way a node id is: through the owner, never taken on trust.
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, nodes } from '@/db/schema';
import { ConflictError, ForbiddenError, NameTakenError, NotFoundError } from '@/lib/errors';
import { QUEUE_CHUNK_CLEANUP, enqueue } from '@/jobs/queue';
import { getSetting } from '@/services/settings';
import { checkRoomFor, getOwnedSpace } from '@/services/spaces';
import { collectStoredLocations } from '@/services/storage';

export type NodeRow = typeof nodes.$inferSelect;

function parentClause(parentId: string | null) {
  return parentId === null ? isNull(nodes.parentId) : eq(nodes.parentId, parentId);
}

/**
 * **The clause every query in this file needs and none of them can forget.**
 *
 * Since Trash (DESIGN.md §4.6) a row can be present and deleted at the same time, so "the tree" means
 * "rows with no `deleted_at`" everywhere except the two functions that exist to look at the trash.
 * Written once and spread into each `and(...)` rather than repeated, because a listing that forgets it
 * shows a member files they deleted, and a *name-collision check* that forgets it refuses a name that
 * is no longer taken — which is the exact failure the Replace flow was built to remove.
 */
const live = isNull(nodes.deletedAt);

/**
 * Throws unless `parentId` is a folder the user owns *inside `spaceId`* (null means that space's
 * root). Checking the space as well as the owner is what stops a folder id from one space being
 * used to smuggle a node into another.
 */
export async function assertParentOwned(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
): Promise<void> {
  await getOwnedSpace(ownerUserId, spaceId);
  if (parentId === null) return;

  const [parent] = await db.select().from(nodes).where(and(eq(nodes.id, parentId), live)).limit(1);
  if (!parent || parent.ownerUserId !== ownerUserId) throw new ForbiddenError();
  if (parent.spaceId !== spaceId) throw new ConflictError('That folder is in a different space.');
  if (parent.type !== 'folder') throw new ConflictError('That is not a folder.');
}

/** The live sibling with this name, if there is one. Case-insensitive, as sibling naming has always been. */
async function findNameCollision(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
  excludeId?: string,
): Promise<NodeRow | null> {
  const siblings = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), parentClause(parentId), live));
  return siblings.find((s) => s.id !== excludeId && s.name.toLowerCase() === name.toLowerCase()) ?? null;
}

export async function assertNoNameCollision(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
  excludeId?: string,
): Promise<void> {
  const collision = await findNameCollision(ownerUserId, spaceId, parentId, name, excludeId);
  if (collision) throw new NameTakenError(name, collision.id, collision.type === 'file');
}

export async function getOwnedNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const [node] = await db.select().from(nodes).where(and(eq(nodes.id, nodeId), live)).limit(1);
  if (!node || node.ownerUserId !== ownerUserId) throw new NotFoundError();
  return node;
}

/**
 * The same lookup for something in the trash — restore and purge are the only callers.
 *
 * Separate from {@link getOwnedNode} rather than a flag on it, deliberately: every other path in this
 * file must be unable to reach a trashed node by id, or a rename, a move or a download would quietly
 * operate on something the member believes they deleted (golden rule §2 #4 is about *which* node as
 * much as whose). Restricted to the trash *root* because those are the only entries the member is
 * shown — a descendant that came down with its folder is restored with it, not on its own.
 */
async function getTrashedRoot(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), isNotNull(nodes.deletedAt), eq(nodes.trashedRootId, nodeId)))
    .limit(1);
  if (!node || node.ownerUserId !== ownerUserId) throw new NotFoundError();
  return node;
}

export async function listChildren(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
): Promise<NodeRow[]> {
  await assertParentOwned(ownerUserId, spaceId, parentId);
  return db
    .select()
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), parentClause(parentId), live));
}

/** Every folder the user owns in one space — the move dialog's picker. */
export async function listFolders(ownerUserId: string, spaceId: string): Promise<NodeRow[]> {
  await getOwnedSpace(ownerUserId, spaceId);
  return db
    .select()
    .from(nodes)
    .where(
      and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), eq(nodes.type, 'folder'), live),
    );
}

/** Ancestor chain from the top-most folder down to (and including) `nodeId`. */
export async function getBreadcrumb(ownerUserId: string, nodeId: string): Promise<NodeRow[]> {
  const chain: NodeRow[] = [];
  let current: NodeRow | null = await getOwnedNode(ownerUserId, nodeId);
  while (current) {
    chain.unshift(current);
    const parentId: string | null = current.parentId;
    current = parentId ? await getOwnedNode(ownerUserId, parentId) : null;
  }
  return chain;
}

export async function createFolder(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
): Promise<NodeRow> {
  await assertParentOwned(ownerUserId, spaceId, parentId);
  await assertNoNameCollision(ownerUserId, spaceId, parentId, name);
  const [created] = await db
    .insert(nodes)
    .values({ ownerUserId, spaceId, parentId, name, type: 'folder', state: 'ready' })
    .returning();
  return created;
}

export async function renameNode(ownerUserId: string, nodeId: string, name: string): Promise<NodeRow> {
  const node = await getOwnedNode(ownerUserId, nodeId);
  await assertNoNameCollision(ownerUserId, node.spaceId, node.parentId, name, nodeId);
  const [updated] = await db
    .update(nodes)
    .set({ name, updatedAt: new Date() })
    .where(eq(nodes.id, nodeId))
    .returning();
  return updated;
}

/**
 * BFS over children — fine at this app's scale (AGENTS.md §1: ~2-6 users).
 *
 * `includeTrashed` exists for the two trash paths. Everywhere else wants the live subtree; restore and
 * purge want the subtree *as it was trashed*, whose rows all carry `deleted_at`, so filtering them out
 * would find nothing and restore a folder with none of its contents.
 */
async function collectDescendantIds(
  ownerUserId: string,
  rootId: string,
  includeTrashed = false,
): Promise<Set<string>> {
  const result = new Set<string>();
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await db
      .select({ id: nodes.id })
      .from(nodes)
      .where(
        and(
          eq(nodes.ownerUserId, ownerUserId),
          inArray(nodes.parentId, frontier),
          includeTrashed ? undefined : live,
        ),
      );
    frontier = children.map((c) => c.id).filter((id) => !result.has(id));
    frontier.forEach((id) => result.add(id));
  }
  return result;
}

/**
 * Bytes a node accounts for, itself plus everything under it — what a cross-space move carries.
 * Takes the descendant set the caller already walked rather than walking it again: at Neon's
 * round-trip latency (ARCHITECTURE.md §10) a second BFS is the most expensive thing a move does.
 */
async function subtreeBytes(node: NodeRow, descendantIds: string[]): Promise<number> {
  const own = node.type === 'file' && node.state !== 'error' ? (node.sizeBytes ?? 0) : 0;
  if (descendantIds.length === 0) return own;

  const rows = await db
    .select({ sizeBytes: nodes.sizeBytes, type: nodes.type, state: nodes.state })
    .from(nodes)
    .where(inArray(nodes.id, descendantIds));
  return rows
    .filter((r) => r.type === 'file' && r.state !== 'error')
    .reduce((total, r) => total + (r.sizeBytes ?? 0), own);
}

/**
 * Moves a node, optionally into a different space. A cross-space move re-parents the whole subtree,
 * so `space_id` is rewritten for every descendant too — a folder whose children stayed behind in
 * the old space would break the invariant every other query here relies on.
 *
 * The destination space's allowance is checked first: moving 30 GB into a space capped at 5 GB has
 * to be refused for the same reason uploading it there would be (DESIGN.md §5, "graceful, explained
 * rejections").
 */
export async function moveNode(
  ownerUserId: string,
  nodeId: string,
  targetSpaceId: string,
  targetParentId: string | null,
): Promise<NodeRow> {
  const node = await getOwnedNode(ownerUserId, nodeId);
  await assertParentOwned(ownerUserId, targetSpaceId, targetParentId);

  if (targetParentId === nodeId) throw new ConflictError("Can't move a folder into itself.");
  const descendants = node.type === 'folder' ? await collectDescendantIds(ownerUserId, nodeId) : new Set<string>();
  if (targetParentId !== null && descendants.has(targetParentId)) {
    throw new ConflictError("Can't move a folder into its own subfolder.");
  }

  const changingSpace = targetSpaceId !== node.spaceId;
  if (changingSpace) {
    const bytes = await subtreeBytes(node, Array.from(descendants));
    if (bytes > 0) {
      const room = await checkRoomFor(ownerUserId, targetSpaceId, bytes);
      if (!room.ok) throw new ConflictError("That space doesn't have room for this.");
    }
  }

  await assertNoNameCollision(ownerUserId, targetSpaceId, targetParentId, node.name, nodeId);

  const [updated] = await db.transaction(async (tx) => {
    const rows = await tx
      .update(nodes)
      .set({ parentId: targetParentId, spaceId: targetSpaceId, updatedAt: new Date() })
      .where(eq(nodes.id, nodeId))
      .returning();
    if (changingSpace && descendants.size > 0) {
      await tx
        .update(nodes)
        .set({ spaceId: targetSpaceId, updatedAt: new Date() })
        .where(inArray(nodes.id, Array.from(descendants)));
    }
    return rows;
  });
  return updated;
}

/**
 * Moves a node to the trash and records it on the admin's per-member activity history (Screens.md
 * Screen 14, ARCHITECTURE.md §4 `activity_log`). The activity entry is recorded for the node the
 * caller asked to delete, not for each descendant that went with it.
 *
 * *This used to be a hard delete, and that was the single least forgiving thing in the product.*
 * ARCHITECTURE.md §3 had the row gone and its Drive copies queued for removal by the time the request
 * answered, so a mis-click was final — in an app whose whole purpose is keeping a household's files.
 * DESIGN.md §5 already asked for "safe by default"; a confirmation dialog is not the same promise as
 * being able to change your mind.
 *
 * What actually happens now: the subtree is stamped with one timestamp and one root id, and **nothing
 * on Drive is touched**. That is what makes a restore free rather than a re-upload, and it is why the
 * bytes keep counting against the member's allowance until the trash is emptied or the retention
 * window closes (DESIGN.md §4.6) — they are still on the pooled Drives, and saying otherwise would be
 * a lie the usage bar tells.
 *
 * One timestamp for the whole subtree, taken here rather than per row, so `deleted_at` also orders the
 * trash by *act* rather than by however long a large folder took to stamp.
 */
export async function trashNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const node = await getOwnedNode(ownerUserId, nodeId);
  const affectedIds = [nodeId, ...(await collectDescendantIds(ownerUserId, nodeId))];
  const deletedAt = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(nodes)
      .set({ deletedAt, trashedRootId: nodeId, updatedAt: deletedAt })
      .where(and(inArray(nodes.id, affectedIds), eq(nodes.ownerUserId, ownerUserId), live));
    await tx.insert(activityLog).values({ userId: ownerUserId, action: 'delete', status: 'done' });
  });

  return { ...node, deletedAt, trashedRootId: nodeId };
}

export interface TrashEntry {
  node: NodeRow;
  /** Files in this entry, itself included if it is one — what the member is deciding about. */
  fileCount: number;
  /** Plaintext bytes it is still holding, and still being charged for (DESIGN.md §4.6). */
  sizeBytes: number;
  /** When `trash-purge` will remove it for good, from the current retention setting. */
  purgeAfter: string;
}

/**
 * What is in this member's trash — one entry per delete, newest first.
 *
 * Roots only (`id = trashed_root_id`): a folder that was deleted with fifty files in it is one thing
 * the member did and one thing they can undo, and listing fifty-one rows would bury that.
 */
export async function listTrash(ownerUserId: string): Promise<TrashEntry[]> {
  const retentionDays = await getSetting('trashRetentionDays');

  const roots = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerUserId, ownerUserId),
        isNotNull(nodes.deletedAt),
        sql`${nodes.trashedRootId} = ${nodes.id}`,
      ),
    )
    .orderBy(desc(nodes.deletedAt));

  if (roots.length === 0) return [];

  // One grouped query for every trashed row of theirs rather than one per entry: a member emptying a
  // year of deletes should not cost a round trip each on a free-tier database (ARCHITECTURE.md §10).
  const totals = await db
    .select({
      rootId: nodes.trashedRootId,
      fileCount: sql<string>`count(*) filter (where ${nodes.type} = 'file' and ${nodes.state} <> 'error')`,
      sizeBytes: sql<string>`coalesce(sum(${nodes.sizeBytes}) filter (where ${nodes.type} = 'file' and ${nodes.state} <> 'error'), 0)`,
    })
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), isNotNull(nodes.deletedAt)))
    .groupBy(nodes.trashedRootId);

  const byRoot = new Map(totals.map((t) => [t.rootId, t]));

  return roots.map((node) => {
    const total = byRoot.get(node.id);
    const deletedAt = node.deletedAt ?? new Date();
    return {
      node,
      fileCount: Number(total?.fileCount ?? 0),
      sizeBytes: Number(total?.sizeBytes ?? 0),
      purgeAfter: new Date(deletedAt.getTime() + retentionDays * 24 * 60 * 60 * 1000).toISOString(),
    };
  });
}

/**
 * Puts a trashed entry back exactly where it was, with its whole subtree.
 *
 * Two things can have changed underneath it while it sat there, and both are refused rather than
 * worked around, because a restore that silently lands somewhere else is not a restore:
 *
 *   - **Its folder was deleted too.** Restoring into a trashed parent would produce a live node inside
 *     a dead one — invisible in the browser and impossible to reach. The member is told to restore the
 *     folder first, which brings this back with it anyway.
 *   - **Something took its name.** Sibling names are unique per folder (ARCHITECTURE.md §4), and this
 *     is the case Replace creates on purpose: upload a new `budget.xlsx` over the old one and the old
 *     one is in the trash under a name that is now taken. Refusing names the conflict, so the member
 *     can rename the live file and try again.
 *
 * No quota check, deliberately — the bytes never stopped counting (DESIGN.md §4.6), so there is
 * nothing to re-claim and a restore can never be refused for lack of room. That was the point of
 * charging for trashed files in the first place.
 */
export async function restoreNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const node = await getTrashedRoot(ownerUserId, nodeId);

  if (node.parentId !== null) {
    const [parent] = await db.select().from(nodes).where(eq(nodes.id, node.parentId)).limit(1);
    if (!parent || parent.ownerUserId !== ownerUserId) throw new NotFoundError();
    if (parent.deletedAt !== null) {
      throw new ConflictError('The folder this was in is in the trash too. Restore that folder instead.');
    }
  }

  const clash = await findNameCollision(ownerUserId, node.spaceId, node.parentId, node.name, node.id);
  if (clash) {
    throw new ConflictError(`Something called "${node.name}" is there now. Rename it, then restore this.`);
  }

  const affectedIds = [node.id, ...(await collectDescendantIds(ownerUserId, node.id, true))];
  await db
    .update(nodes)
    .set({ deletedAt: null, trashedRootId: null, updatedAt: new Date() })
    .where(and(inArray(nodes.id, affectedIds), eq(nodes.ownerUserId, ownerUserId)));

  return { ...node, deletedAt: null, trashedRootId: null };
}

/**
 * Removes a trashed entry for good — the old `deleteNode`, now reachable only from the trash.
 *
 * The stored copies are collected *before* the rows go (the `chunks` cascade would take the only
 * record of them with it) and removed on the queue afterwards, because talking to Google belongs
 * nowhere near an HTTP handler (golden rule §2 #7). This is the only path that frees pool space, and
 * the only irreversible one.
 */
export async function purgeNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const node = await getTrashedRoot(ownerUserId, nodeId);
  const affectedIds = [node.id, ...(await collectDescendantIds(ownerUserId, node.id, true))];
  const locations = await collectStoredLocations(affectedIds);

  await db.delete(nodes).where(and(eq(nodes.id, node.id), eq(nodes.ownerUserId, ownerUserId)));

  await scheduleChunkCleanup(locations);
  return node;
}

/** Purges everything in one member's trash. Reports how many entries went. */
export async function emptyTrash(ownerUserId: string): Promise<number> {
  const entries = await listTrash(ownerUserId);
  for (const entry of entries) await purgeNode(ownerUserId, entry.node.id);
  return entries.length;
}

/**
 * The retention half of the trash, run by the scheduled `trash-purge` task (ARCHITECTURE.md §8).
 *
 * Bounded per pass for the same reason the evacuation is (ARCHITECTURE.md §7): every entry means Drive
 * traffic, this process has 512 MB and also serves HTTP, and an unbounded sweep on a household that
 * emptied a big folder would hold the housekeeping queue for a very long time. What it doesn't finish,
 * the next ping picks up — the cutoff only moves later.
 */
export async function purgeExpiredTrash(limit = 50): Promise<{ purged: number; remaining: number }> {
  const retentionDays = await getSetting('trashRetentionDays');
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  const due = await db
    .select({ id: nodes.id, ownerUserId: nodes.ownerUserId })
    .from(nodes)
    .where(
      and(isNotNull(nodes.deletedAt), sql`${nodes.trashedRootId} = ${nodes.id}`, lt(nodes.deletedAt, cutoff)),
    )
    .orderBy(asc(nodes.deletedAt))
    .limit(limit + 1);

  const batch = due.slice(0, limit);
  for (const entry of batch) await purgeNode(entry.ownerUserId, entry.id);

  // `limit + 1` above is how "is there more after this batch" is answered without a second count.
  return { purged: batch.length, remaining: due.length > limit ? 1 : 0 };
}

export async function bulkMove(
  ownerUserId: string,
  nodeIds: string[],
  targetSpaceId: string,
  targetParentId: string | null,
): Promise<NodeRow[]> {
  const results: NodeRow[] = [];
  for (const id of nodeIds) results.push(await moveNode(ownerUserId, id, targetSpaceId, targetParentId));
  return results;
}

export async function bulkTrash(ownerUserId: string, nodeIds: string[]): Promise<NodeRow[]> {
  const trashed: NodeRow[] = [];
  for (const id of nodeIds) trashed.push(await trashNode(ownerUserId, id));
  return trashed;
}

/**
 * Copies per cleanup job. A delete of one file queues one job; removing a member queues one per
 * batch, so a single Drive hiccup retries a slice of their tree rather than all of it — and no job
 * payload has to carry a whole household's worth of locations.
 */
const CLEANUP_BATCH_SIZE = 200;

/**
 * Hands detached Drive copies to the queue for removal. Exported because removing a member deletes a
 * whole tree at once (`src/services/members.ts`) and needs exactly this behaviour: the rows are
 * already gone, so the only remaining question is who cleans up the bytes, and the answer is never
 * "the HTTP handler" (golden rule §2 #7).
 */
export async function scheduleChunkCleanup(
  locations: Awaited<ReturnType<typeof collectStoredLocations>>,
): Promise<void> {
  for (let start = 0; start < locations.length; start += CLEANUP_BATCH_SIZE) {
    const batch = locations.slice(start, start + CLEANUP_BATCH_SIZE);
    const queued = await enqueue(QUEUE_CHUNK_CLEANUP, { locations: batch });
    if (queued === null) {
      // The file is gone either way; what's left is unreadable ciphertext taking up room on a pooled
      // Drive. Worth a log, never worth failing the delete over.
      console.warn(`${batch.length} stored chunk copies could not be queued for removal.`);
    }
  }
}
