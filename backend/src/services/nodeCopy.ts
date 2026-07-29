// Copying a file or a folder (DESIGN.md §4.8 "Copy", ARCHITECTURE.md §3 "Copy").
//
// **A copy is a re-upload, and that is a deliberate decision rather than an oversight** (decided with
// the user, 2026-07-28). Under ARCHITECTURE.md §4 a `chunks` row belongs to exactly one node, and §6
// derives each chunk's key from that chunk's own id — so two files can never point at one blob on Drive,
// and there is no cheap copy available without introducing chunk refcounting. Refcounting was
// considered and refused for now: it would rewrite the purge path, the evacuation, the integrity scan,
// `key-rewrap` and the metadata backup envelope, for a feature a household uses occasionally. The cost
// of this shape is honest and stated in the UI — a copy spends the bytes twice, against the allowance
// and against the pool. Deduplication by checksum is the other half of that same decision and is
// recorded as an open question in DESIGN.md §7.
//
// So the metadata is planned here, synchronously, and the bytes are moved by the queue
// (`src/jobs/nodeCopy.ts`) — golden rule §2 #7. The destination file nodes go in as `pending`, which is
// what makes the quota claim real, exactly as an upload's reservation does (§3 "Write" step 3).
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { jobs, nodes } from '@/db/schema';
import { ConflictError, QuotaExceededError } from '@/lib/errors';
import { QUEUE_NODE_COPY, enqueue } from '@/jobs/queue';
import {
  assertParentOwned,
  getOwnedNode,
  liveNodes,
  uniqueName,
  type NodeRow,
} from '@/services/nodes';
import { checkRoomFor } from '@/services/spaces';
import { failUpload } from '@/services/upload';

export interface CopyOutcome {
  /** The node that was created — a folder, or a `pending` file whose bytes are on the way. */
  node: NodeRow;
  /** Files queued for copying. Zero for an empty folder, which is a complete copy of nothing. */
  files: number;
  /**
   * Files left out because they hold nothing to copy — nodes left in `error` by an upload that never
   * finished (`src/services/upload.ts`). Reported rather than skipped silently: a folder copy that
   * quietly came out one file short would look like data loss.
   */
  skipped: number;
}

/** One level of the source subtree, following `parent_id` only. */
async function childrenOf(ownerUserId: string, parentIds: string[]): Promise<NodeRow[]> {
  if (parentIds.length === 0) return [];
  return db
    .select()
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), inArray(nodes.parentId, parentIds), liveNodes));
}

/**
 * The source subtree as rows, parents before children.
 *
 * **Versions are deliberately not included** (DESIGN.md §4.7). A copy is of the file as it is now — that
 * is what "duplicate this" means — and carrying twenty superseded versions across would multiply the
 * cost of an already expensive operation for history nobody asked for. The copy starts its own history.
 */
async function collectSourceRows(ownerUserId: string, root: NodeRow): Promise<NodeRow[]> {
  const rows = [root];
  let frontier = [root.id];
  while (frontier.length > 0) {
    const children = await childrenOf(ownerUserId, frontier);
    if (children.length === 0) break;
    rows.push(...children);
    frontier = children.filter((c) => c.type === 'folder').map((c) => c.id);
  }
  return rows;
}

/**
 * Plans a copy and queues the byte work.
 *
 * The name is always disambiguated rather than refused ({@link uniqueName}) — duplicating something in
 * place is by definition a collision with itself, so `report.pdf` becomes `report (2).pdf`. A copy is
 * never destructive, so there is nothing a refusal would be protecting.
 *
 * Refused up front, before a single row is written, in the three cases where carrying on would produce
 * something wrong rather than something imperfect: copying a folder into itself, copying a file whose
 * own bytes have not finished arriving, and a destination without room. The last one uses the same
 * two-limit check as an upload, so the refusal names whichever of the member's allowance and the space's
 * own limit actually ran out (`src/services/spaces.ts`).
 */
export async function copyNode(
  ownerUserId: string,
  nodeId: string,
  targetSpaceId: string,
  targetParentId: string | null,
): Promise<CopyOutcome> {
  const source = await getOwnedNode(ownerUserId, nodeId);
  await assertParentOwned(ownerUserId, targetSpaceId, targetParentId);

  const sourceRows = await collectSourceRows(ownerUserId, source);
  const sourceIds = new Set(sourceRows.map((r) => r.id));
  if (targetParentId !== null && sourceIds.has(targetParentId)) {
    throw new ConflictError("Can't copy a folder into itself.");
  }

  const files = sourceRows.filter((r) => r.type === 'file');
  if (files.some((f) => f.state === 'pending')) {
    throw new ConflictError('Something in here is still being uploaded. Try again once it has finished.');
  }
  const copyable = files.filter((f) => f.state === 'ready');
  const skipped = files.length - copyable.length;
  if (source.type === 'file' && copyable.length === 0) {
    throw new ConflictError("This file didn't finish uploading, so there is nothing to copy.");
  }

  const bytes = copyable.reduce((total, f) => total + (f.sizeBytes ?? 0), 0);
  if (bytes > 0) {
    const room = await checkRoomFor(ownerUserId, targetSpaceId, bytes);
    if (!room.ok) throw new QuotaExceededError(bytes, room.remainingBytes, room.scope);
  }

  const name = await uniqueName(ownerUserId, targetSpaceId, targetParentId, source.name);

  // Written in one transaction so a copy is either wholly planned or not at all: a folder tree that
  // existed with half its files missing would look to the member like a finished copy that lost things.
  const { root, queued } = await db.transaction(async (tx) => {
    /** source node id → the id of the row created for it. */
    const created = new Map<string, string>();
    const pending: { sourceNodeId: string; targetNodeId: string; jobId: string }[] = [];
    let rootRow: NodeRow | null = null;

    for (const row of sourceRows) {
      if (row.type === 'file' && row.state !== 'ready') continue;

      const parentId = row.id === source.id ? targetParentId : (created.get(row.parentId ?? '') ?? null);
      // A file whose folder was skipped cannot be placed. Unreachable today (only `error` files are
      // skipped and a folder is never one), but silently re-rooting it at the top would be the wrong
      // recovery if that ever changed.
      if (row.id !== source.id && parentId === null && row.parentId !== null) continue;

      const [inserted] = await tx
        .insert(nodes)
        .values({
          ownerUserId,
          spaceId: targetSpaceId,
          parentId,
          name: row.id === source.id ? name : row.name,
          type: row.type,
          sizeBytes: row.sizeBytes,
          mimeType: row.mimeType,
          // A folder is finished the moment it exists; a file is waiting for its bytes.
          state: row.type === 'folder' ? 'ready' : 'pending',
        })
        .returning();

      created.set(row.id, inserted.id);
      if (row.id === source.id) rootRow = inserted;

      if (row.type === 'file') {
        const [job] = await tx
          .insert(jobs)
          // `userId` as well as `nodeId`: a copy that fails takes its node with it, and the owner is what
          // keeps the row that says so readable (ARCHITECTURE.md §4 `jobs`).
          .values({ type: 'copy', userId: ownerUserId, nodeId: inserted.id, status: 'queued', progress: 0 })
          .returning();
        pending.push({ sourceNodeId: row.id, targetNodeId: inserted.id, jobId: job.id });
      }
    }

    return { root: rootRow!, queued: pending };
  });

  for (const item of queued) {
    const enqueued = await enqueue(QUEUE_NODE_COPY, { ...item, ownerUserId });
    if (enqueued === null) {
      /**
       * Same posture as an upload with no runner attached, which is why it is the same call
       * (`src/services/upload.ts` `failUpload`) rather than the same shape written out again — the two
       * diverging is exactly what a copied-out posture invites.
       *
       * *It used to mark the destination row `error` and leave it there,* and the reason that stopped being
       * right is the reason it stopped being right for an upload (ARCHITECTURE.md §3 "Write"): the row
       * describes a file the vault does not have, in a folder the member is looking at, holding a name.
       * A copy the queue never accepted stored nothing at all.
       *
       * No `ownerUserId` is passed, so no `activity_log` entry is written — deliberately, because that
       * table's `action` is `upload | delete` and recording a failed copy as a failed upload would put a
       * wrong fact on the admin's per-member history (§4). The job row carries the reason, which is what
       * the member's own tray reads.
       */
      await failUpload(item.targetNodeId, item.jobId, "This server isn't copying files right now.");
    }
  }

  return { node: root, files: queued.length, skipped };
}

/**
 * Everything a copy job needs about its source, resolved at the moment it runs rather than captured in
 * the job payload — a file deleted between planning and running must be discovered, not assumed.
 */
export async function loadCopySource(ownerUserId: string, sourceNodeId: string): Promise<NodeRow | null> {
  const [row] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, sourceNodeId), eq(nodes.ownerUserId, ownerUserId), liveNodes))
    .limit(1);
  return row ?? null;
}
