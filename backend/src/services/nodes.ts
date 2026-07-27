// The virtual file tree (ARCHITECTURE.md §4 `nodes`, §8 `/api/nodes/*`). Every function here
// takes `ownerUserId` and only ever touches that user's own subtree — golden rule §2 #4: a node
// reference is meaningless without an authorization check, and members (admins included, for
// their own files) only ever see their own tree (DESIGN.md §2).
//
// Since spaces (DESIGN.md §3) every node also belongs to exactly one of the owner's spaces, and
// `parentId === null` means "at the root of that space" rather than "at the root of everything".
// A space id is authorized the same way a node id is: through the owner, never taken on trust.
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, nodes } from '@/db/schema';
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { QUEUE_CHUNK_CLEANUP, enqueue } from '@/jobs/queue';
import { checkRoomFor, getOwnedSpace } from '@/services/spaces';
import { collectStoredLocations } from '@/services/storage';

export type NodeRow = typeof nodes.$inferSelect;

function parentClause(parentId: string | null) {
  return parentId === null ? isNull(nodes.parentId) : eq(nodes.parentId, parentId);
}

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

  const [parent] = await db.select().from(nodes).where(eq(nodes.id, parentId)).limit(1);
  if (!parent || parent.ownerUserId !== ownerUserId) throw new ForbiddenError();
  if (parent.spaceId !== spaceId) throw new ConflictError('That folder is in a different space.');
  if (parent.type !== 'folder') throw new ConflictError('That is not a folder.');
}

async function assertNoNameCollision(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
  excludeId?: string,
): Promise<void> {
  const siblings = await db
    .select({ id: nodes.id, name: nodes.name })
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), parentClause(parentId)));
  const collision = siblings.some((s) => s.id !== excludeId && s.name.toLowerCase() === name.toLowerCase());
  if (collision) throw new ConflictError(`"${name}" already exists here.`);
}

export async function getOwnedNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const [node] = await db.select().from(nodes).where(eq(nodes.id, nodeId)).limit(1);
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
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), parentClause(parentId)));
}

/** Every folder the user owns in one space — the move dialog's picker. */
export async function listFolders(ownerUserId: string, spaceId: string): Promise<NodeRow[]> {
  await getOwnedSpace(ownerUserId, spaceId);
  return db
    .select()
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), eq(nodes.type, 'folder')));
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

/** BFS over children — fine at this app's scale (AGENTS.md §1: ~2-6 users). */
async function collectDescendantIds(ownerUserId: string, rootId: string): Promise<Set<string>> {
  const result = new Set<string>();
  let frontier = [rootId];
  while (frontier.length > 0) {
    const children = await db
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.ownerUserId, ownerUserId), inArray(nodes.parentId, frontier)));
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
 * Deletes the node and records it on the admin's per-member activity history (Screens.md
 * Screen 14, ARCHITECTURE.md §4 `activity_log`). Descendants of a folder cascade at the DB
 * level (schema.ts `nodes.parentId` FK) — the activity entry is recorded for the node the
 * caller asked to delete, not each cascaded descendant.
 *
 * The stored copies on Drive are collected *before* the delete (the `chunks` cascade would take
 * the only record of them with it) and removed on the queue afterwards, because talking to Google
 * belongs nowhere near an HTTP handler (golden rule §2 #7).
 */
export async function deleteNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const node = await getOwnedNode(ownerUserId, nodeId);
  const affectedIds = [nodeId, ...(await collectDescendantIds(ownerUserId, nodeId))];
  const locations = await collectStoredLocations(affectedIds);

  await db.transaction(async (tx) => {
    await tx.delete(nodes).where(eq(nodes.id, nodeId));
    await tx.insert(activityLog).values({ userId: ownerUserId, action: 'delete', status: 'done' });
  });

  await scheduleChunkCleanup(locations);
  return node;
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

export async function bulkDelete(ownerUserId: string, nodeIds: string[]): Promise<NodeRow[]> {
  const nodesToDelete: NodeRow[] = [];
  for (const id of nodeIds) nodesToDelete.push(await getOwnedNode(ownerUserId, id));

  const affectedIds: string[] = [];
  for (const node of nodesToDelete) {
    affectedIds.push(node.id, ...(await collectDescendantIds(ownerUserId, node.id)));
  }
  const locations = await collectStoredLocations(affectedIds);

  await db.transaction(async (tx) => {
    for (const node of nodesToDelete) {
      await tx.delete(nodes).where(eq(nodes.id, node.id));
      await tx.insert(activityLog).values({ userId: ownerUserId, action: 'delete', status: 'done' });
    }
  });

  await scheduleChunkCleanup(locations);
  return nodesToDelete;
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
