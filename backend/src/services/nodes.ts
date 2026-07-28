// The virtual file tree (ARCHITECTURE.md §4 `nodes`, §8 `/api/nodes/*`). Every function here
// takes `ownerUserId` and only ever touches that user's own subtree — golden rule §2 #4: a node
// reference is meaningless without an authorization check, and members (admins included, for
// their own files) only ever see their own tree (DESIGN.md §2).
//
// Since spaces (DESIGN.md §3) every node also belongs to exactly one of the owner's spaces, and
// `parentId === null` means "at the root of that space" rather than "at the root of everything".
// A space id is authorized the same way a node id is: through the owner, never taken on trust.
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, nodes } from '@/db/schema';
import { ConflictError, ForbiddenError, NameTakenError, NotFoundError } from '@/lib/errors';
import { QUEUE_CHUNK_CLEANUP, enqueue } from '@/jobs/queue';
import { getSetting } from '@/services/settings';
import { checkRoomFor, getOwnedSpace } from '@/services/spaces';
import { collectStoredLocations } from '@/services/storage';

export type NodeRow = typeof nodes.$inferSelect;

/**
 * Either the module's `db` or a transaction opened on it.
 *
 * Structural rather than Drizzle's own transaction type, which is generic over the whole schema and
 * awkward to name: what a caller actually needs to promise is that these four verbs are available on
 * whatever it hands over. Used by the one function that must run inside somebody else's transaction
 * ({@link supersedeWithVersion}).
 */
export type TreeWriter = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete'>;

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
 *
 * **Versions are the second half of it** (DESIGN.md §4.7). A superseded copy of a file is a full
 * `nodes` row carrying `version_of_id`, and it is not in the tree either: it has the same name as the
 * file it belongs to, in the same folder, so a listing that forgot this would show `budget.xlsx` four
 * times and a collision check that forgot it would refuse every replace after the first. Both halves
 * live in one constant for exactly that reason — the failure mode of forgetting either is a query
 * that still runs and quietly answers wrongly.
 */
export const liveNodes = and(isNull(nodes.deletedAt), isNull(nodes.versionOfId));

/** Local spelling of {@link liveNodes}. Exported under the longer name for `src/services/nodeSearch.ts`
 * and `src/services/nodeCopy.ts`, which need the identical clause — sharing the constant across files is
 * the same argument as sharing it across queries within one. */
const live = liveNodes;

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

/**
 * The nearest free name of the same shape — `report.pdf` → `report (2).pdf` → `report (3).pdf`.
 *
 * Two callers, and they are the two places where refusing would be the wrong answer. **Keep both** on
 * upload (DESIGN.md §4.7) is a member saying "this is a different file that happens to share a name",
 * and **copy** (§4.8) has no other sensible behaviour at all — duplicating something in place is by
 * definition a name collision with itself.
 *
 * The suffix goes before the extension rather than after it, because a name whose extension has moved
 * stops opening in the right application, which is a worse outcome than an ugly name. Counting starts
 * at 2 (`report (2).pdf`), so the pair reads as "the first and the second" rather than the first and
 * the zeroth.
 */
export async function uniqueName(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
): Promise<string> {
  const dot = name.lastIndexOf('.');
  // A leading dot is the whole name of a dotfile, not an extension — `.gitignore` must not become
  // ` (2).gitignore`.
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';

  const siblings = await db
    .select({ name: nodes.name })
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.spaceId, spaceId), parentClause(parentId), live));
  const taken = new Set(siblings.map((s) => s.name.toLowerCase()));

  if (!taken.has(name.toLowerCase())) return name;
  // Bounded rather than a bare `while (true)`: a folder that somehow contained thousands of these
  // should give up with a refusal the member can read, not spin against the database.
  for (let n = 2; n <= 1000; n += 1) {
    const candidate = `${stem} (${n})${extension}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  throw new ConflictError(`There are too many copies of "${name}" here already.`);
}

export async function getOwnedNode(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const [node] = await db.select().from(nodes).where(and(eq(nodes.id, nodeId), live)).limit(1);
  if (!node || node.ownerUserId !== ownerUserId) throw new NotFoundError();
  return node;
}

/**
 * The same lookup, plus the versions of a file (DESIGN.md §4.7).
 *
 * Only the two read paths use it — download and preview (`src/routes/download.ts`) — because reading an
 * old version back is the entire point of keeping one, and the alternative (restore it, download it,
 * restore the newer one) makes a member mutate their tree to look at something. Authorization is
 * unchanged and is the part that matters: still `ownerUserId`, still a `404` for anything that isn't
 * theirs (golden rule §2 #4).
 *
 * Everything that *writes* keeps using {@link getOwnedNode}, so a version can never be renamed, moved,
 * trashed or replaced directly — it has no independent existence in the tree, and the only two things
 * that can happen to it are being restored and being purged.
 */
export async function getOwnedFileForRead(ownerUserId: string, nodeId: string): Promise<NodeRow> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), isNull(nodes.deletedAt)))
    .limit(1);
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
 * BFS over everything hanging off a node — fine at this app's scale (AGENTS.md §1: ~2-6 users).
 *
 * "Hanging off" is two edges, not one: a folder's **children** (`parent_id`) and a file's **versions**
 * (`version_of_id`, DESIGN.md §4.7). Both have to travel with the thing they belong to, or a trashed
 * file leaves its versions live and orphaned, a cross-space move leaves them in the old space, and a
 * purge collects the wrong set of Drive copies to release. One walk over both edges is what keeps those
 * three paths from each having to remember versions separately.
 *
 * `includeTrashed` exists for the two trash paths. Everywhere else wants the live subtree; restore and
 * purge want the subtree *as it was trashed*, whose rows all carry `deleted_at`, so filtering them out
 * would find nothing and restore a folder with none of its contents. Note it filters on `deleted_at`
 * alone rather than on {@link live} — a version is never "live" by that definition, and excluding it
 * here is exactly the bug this function exists to prevent.
 *
 * Exported for `src/services/nodeCopy.ts`, which needs the same walk to plan a folder copy.
 */
export async function collectDescendantIds(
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
          or(inArray(nodes.parentId, frontier), inArray(nodes.versionOfId, frontier)),
          includeTrashed ? undefined : isNull(nodes.deletedAt),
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
  // Walked for a file too, not just a folder: a file's versions hang off it (DESIGN.md §4.7) and a
  // cross-space move has to carry them, or they stay behind in the old space still counting against its
  // allowance while belonging to a file that is no longer in it.
  const descendants = await collectDescendantIds(ownerUserId, nodeId);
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
  // The two figures deliberately count different sets, and the difference is versions (DESIGN.md §4.7).
  // `fileCount` is what the member is deciding about, so a file with three older versions is **one**
  // file — counting four would make the trash misreport what is in it. `sizeBytes` is what the pool is
  // actually holding, so those versions' bytes are in it: they were charged against the allowance while
  // the file was live and they are released on the same purge, and quoting less here would promise back
  // space that emptying the trash returns more of.
  const totals = await db
    .select({
      rootId: nodes.trashedRootId,
      fileCount: sql<string>`count(*) filter (where ${nodes.type} = 'file' and ${nodes.state} <> 'error' and ${nodes.versionOfId} is null)`,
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

// ── Versions (DESIGN.md §4.7, ARCHITECTURE.md §3 "Replace") ─────────────────

/**
 * The previous contents of a file, newest first.
 *
 * Ordered by `created_at` — when that content was *uploaded* — rather than by when it was superseded.
 * They are the same order today, and `created_at` is the one that stays right if a version is ever
 * restored and superseded again.
 */
export async function listVersions(ownerUserId: string, nodeId: string): Promise<NodeRow[]> {
  await getOwnedNode(ownerUserId, nodeId);
  return db
    .select()
    .from(nodes)
    .where(and(eq(nodes.versionOfId, nodeId), eq(nodes.ownerUserId, ownerUserId), isNull(nodes.deletedAt)))
    .orderBy(desc(nodes.createdAt));
}

/**
 * How many versions each of these files has, for the listings that show the indicator.
 *
 * One grouped query for a whole folder rather than one per row — a folder of 200 files would otherwise
 * cost 200 round trips on a free-tier database to render a column (ARCHITECTURE.md §10). Files with no
 * versions are simply absent from the map rather than present as 0, so the caller's `?? 0` is the answer.
 */
export async function countVersionsFor(
  ownerUserId: string,
  nodeIds: string[],
): Promise<Map<string, number>> {
  if (nodeIds.length === 0) return new Map();
  const rows = await db
    .select({ versionOfId: nodes.versionOfId, count: sql<string>`count(*)` })
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerUserId, ownerUserId),
        inArray(nodes.versionOfId, nodeIds),
        isNull(nodes.deletedAt),
      ),
    )
    .groupBy(nodes.versionOfId);
  return new Map(rows.filter((r) => r.versionOfId !== null).map((r) => [r.versionOfId!, Number(r.count)]));
}

/**
 * Files the node that *was* there as a version of the one replacing it — the metadata half of a Replace
 * when versions are switched on (DESIGN.md §4.7).
 *
 * **Nothing on Drive moves and no chunk row is touched.** The superseded row keeps its own chunks, its
 * own size and its own mime type; the single thing that changes is that it now carries `version_of_id`,
 * which takes it out of {@link live} and puts it in the new file's version list. That is what makes a
 * version free to keep and instant to restore, and it is the same trick the trash uses one stamp over.
 *
 * The pointer names the **new** row, so the previous file's own versions have to be re-pointed onto it
 * as well or they would be stranded behind a row that is no longer in the tree. One statement, and it
 * is what keeps the chain one level deep — a version never has versions of its own.
 *
 * *A replace does change the file's node id, as it always has:* DESIGN.md §4.6 shipped Replace as
 * "the file that is there moves to the trash and the new one takes its place", which minted a new row
 * too. Versions change where the old row goes, not that there is a new one.
 *
 * **Takes a writer rather than opening its own transaction, and that is load-bearing.** The caller
 * (`src/services/upload.ts`) has to insert the replacement row and re-point this one *atomically*: for
 * the instant in between, two live siblings share one name, and ARCHITECTURE.md §4 records that
 * everything downstream — a later move, rename or restore into that folder — assumes that cannot happen.
 * A process killed inside that window would leave it permanently. So the transaction has to belong to
 * whoever also creates the new row.
 */
export async function supersedeWithVersion(
  writer: TreeWriter,
  ownerUserId: string,
  supersededId: string,
  replacementId: string,
): Promise<void> {
  await writer
    .update(nodes)
    .set({ versionOfId: replacementId, starredAt: null, updatedAt: new Date() })
    .where(and(eq(nodes.id, supersededId), eq(nodes.ownerUserId, ownerUserId)));
  await writer
    .update(nodes)
    .set({ versionOfId: replacementId })
    .where(and(eq(nodes.versionOfId, supersededId), eq(nodes.ownerUserId, ownerUserId)));
}

/**
 * Drops the versions of a file past the retention count, oldest first, and releases their Drive copies.
 *
 * The purge is real rather than a move to the trash: a version that has fallen off the end of the list
 * is not something the member is being offered any more, and putting it in the trash would give the
 * same bytes a second clock and a second screen. This is the only place versions cost anything to keep,
 * and it is what bounds `fileVersionsKept` to a real number of copies.
 */
export async function pruneVersions(ownerUserId: string, nodeId: string): Promise<number> {
  const kept = await getSetting('fileVersionsKept');
  const versions = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.versionOfId, nodeId), eq(nodes.ownerUserId, ownerUserId)))
    .orderBy(desc(nodes.createdAt));

  const surplus = versions.slice(kept);
  if (surplus.length === 0) return 0;

  const ids = surplus.map((v) => v.id);
  const locations = await collectStoredLocations(ids);
  await db.delete(nodes).where(and(inArray(nodes.id, ids), eq(nodes.ownerUserId, ownerUserId)));
  await scheduleChunkCleanup(locations);
  return ids.length;
}

/**
 * Puts an older version back as the current file, and keeps what was current as a version of it — so
 * restoring is itself undoable, and looking through history can never destroy anything.
 *
 * The three rows exchange pointers and nothing else: the version stops carrying `version_of_id` and so
 * re-enters the tree, the file that was current starts carrying it, and the *other* versions are
 * re-pointed at the row that is now current. No bytes move, exactly as
 * {@link supersedeWithVersion} doesn't move any.
 *
 * The restored row takes the **current** row's name and place, not its own. A file renamed or moved
 * after a version was made has versions that still carry the old name (a rename deliberately doesn't
 * touch them — they aren't in the tree to be renamed), and a restore that brought the old name back
 * would look like it had renamed the member's file behind their back.
 *
 * Refused while the current file is `pending`: its bytes are still arriving, and the row that would
 * become the version is not finished being what it is yet.
 */
export async function restoreVersion(
  ownerUserId: string,
  nodeId: string,
  versionId: string,
): Promise<NodeRow> {
  const current = await getOwnedNode(ownerUserId, nodeId);
  if (current.state === 'pending') {
    throw new ConflictError('This file is still being processed. Try again once it has finished.');
  }

  const [version] = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.id, versionId),
        eq(nodes.versionOfId, nodeId),
        eq(nodes.ownerUserId, ownerUserId),
        isNull(nodes.deletedAt),
      ),
    )
    .limit(1);
  if (!version) throw new NotFoundError();

  const now = new Date();
  const [restored] = await db.transaction(async (tx) => {
    // The other versions first, while `version_of_id` still names the outgoing current row — after the
    // next statement there would be no way to tell them apart from the row being demoted.
    await tx
      .update(nodes)
      .set({ versionOfId: versionId })
      .where(
        and(eq(nodes.versionOfId, nodeId), eq(nodes.ownerUserId, ownerUserId), ne(nodes.id, versionId)),
      );
    await tx
      .update(nodes)
      .set({ versionOfId: versionId, starredAt: null, updatedAt: now })
      .where(and(eq(nodes.id, nodeId), eq(nodes.ownerUserId, ownerUserId)));
    return tx
      .update(nodes)
      .set({
        versionOfId: null,
        name: current.name,
        parentId: current.parentId,
        spaceId: current.spaceId,
        starredAt: current.starredAt,
        updatedAt: now,
      })
      .where(and(eq(nodes.id, versionId), eq(nodes.ownerUserId, ownerUserId)))
      .returning();
  });

  return restored;
}

// ── Lenses and small tree operations (DESIGN.md §4.8) ───────────────────────

/**
 * Stars or unstars one of the member's own nodes.
 *
 * Folders can be starred as well as files: "the folder I am working out of" is at least as common a
 * thing to want back quickly as a single document, and the Starred lens is a list of nodes rather than a
 * list of files. A version cannot be starred — {@link getOwnedNode} can't reach one — and being
 * superseded clears the star, because what the member starred is the file, not that particular content.
 */
export async function setStarred(ownerUserId: string, nodeId: string, starred: boolean): Promise<NodeRow> {
  await getOwnedNode(ownerUserId, nodeId);
  const [updated] = await db
    .update(nodes)
    .set({ starredAt: starred ? new Date() : null })
    .where(and(eq(nodes.id, nodeId), eq(nodes.ownerUserId, ownerUserId)))
    .returning();
  return updated;
}

/**
 * Resolves a relative folder path, creating the levels that don't exist yet, and returns the leaf.
 *
 * This is what a **folder upload** needs (DESIGN.md §4.7): dropping a directory gives the browser a flat
 * list of files each carrying its own `a/b/c/file.txt`, and every one of them needs `a/b/c` to exist
 * before its bytes can be reserved. Doing it here rather than in the client is one round trip per
 * distinct folder instead of one per *level* per file, which at Neon's latency (ARCHITECTURE.md §10) is
 * the difference between a folder of 200 files uploading and appearing to hang.
 *
 * Idempotent by construction — an existing folder of that name is reused rather than refused, which is
 * also what makes a second drop of the same directory merge into it rather than failing. A **file**
 * already occupying one of the names is refused: continuing would mean creating a folder with the same
 * name as a file in the same place, which sibling-name uniqueness forbids anyway (ARCHITECTURE.md §4).
 */
export async function ensureFolderPath(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  path: string[],
): Promise<NodeRow | null> {
  await assertParentOwned(ownerUserId, spaceId, parentId);

  let currentId = parentId;
  let current: NodeRow | null = null;

  for (const segment of path) {
    const existing = await findNameCollision(ownerUserId, spaceId, currentId, segment);
    if (existing && existing.type === 'folder') {
      current = existing;
    } else if (existing) {
      throw new ConflictError(`"${segment}" is already a file here, so it can't also be a folder.`);
    } else {
      const [created] = await db
        .insert(nodes)
        .values({ ownerUserId, spaceId, parentId: currentId, name: segment, type: 'folder', state: 'ready' })
        .returning();
      current = created;
    }
    currentId = current.id;
  }

  return current;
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
