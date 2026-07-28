// The metadata half of an upload (ARCHITECTURE.md §3 "Write" steps 2-3): check the limits, record
// the node, open a job row. The bytes arrive over tus (src/routes/upload.ts) and the storage work
// happens on the queue (src/jobs/uploadProcessor.ts) — golden rule §2 #7 keeps both out of here.
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, jobs, nodes } from '@/db/schema';
import { ConflictError, QuotaExceededError } from '@/lib/errors';
import { applyUploadExpiry, uploadStore } from '@/lib/uploadStore';
import { QUEUE_UPLOAD, enqueue } from '@/jobs/queue';
import { assertNoNameCollision, assertParentOwned, trashNode } from '@/services/nodes';
import { getSetting } from '@/services/settings';
import { checkRoomFor } from '@/services/spaces';

export interface UploadReservation {
  node: typeof nodes.$inferSelect;
  job: typeof jobs.$inferSelect;
}

/**
 * What to do when a file of that name is already there.
 *
 * `reject` is the default and is what a fresh upload should get: the member is told, and the tray
 * offers Replace (`NameTakenError` carries what it needs to). `replace` is that button being pressed.
 */
export type UploadConflictPolicy = 'reject' | 'replace';

/**
 * Claims room for a file before a single byte is accepted (Screens.md Screen 6, "turned away before
 * a single byte uploads"). The node goes in as `pending`, which is what makes the claim real: the
 * used-bytes arithmetic in src/services/users.ts counts `pending` files, so two large uploads
 * started at once can't both be told there's room for them.
 *
 * **Sibling names are checked here now, and they were not before.** ARCHITECTURE.md §4 states that
 * sibling-name uniqueness is enforced in `src/services/nodes.ts` rather than by a database constraint
 * (a unique index can't group NULL `parent_id` as one root level) — and every path went through it
 * except this one, so uploading `budget.xlsx` twice quietly produced two files with one name in one
 * folder. Everything downstream assumes that can't happen: a move, a rename or a restore into that
 * folder then refuses against a name the member sees twice, and only one of the two is reachable by
 * name in the browser. The check belonged here from the start.
 *
 * Replacing trashes the existing file rather than deleting it (DESIGN.md §4.6), which is what makes
 * "update this file" a single action that is still undoable. It happens *before* the room check, on
 * purpose: the old copy keeps counting against the allowance until it is purged, so a member replacing
 * a 3 GB file inside a 5 GB allowance would otherwise be refused for needing 6 GB — and told to free
 * space that the very act they are performing is about to stop using.
 *
 * That means a replace can leave the member temporarily over their allowance, by the size of the file
 * they replaced, until they empty the trash or retention catches up. Deliberate: the alternative is
 * refusing an update that will obviously fit, and DESIGN.md §4.4 already permits over-allocation
 * elsewhere ("warn, don't block").
 */
export async function reserveUpload(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
  sizeBytes: number,
  mimeType: string | undefined,
  onConflict: UploadConflictPolicy = 'reject',
): Promise<UploadReservation> {
  await assertParentOwned(ownerUserId, spaceId, parentId);

  if (onConflict === 'replace') {
    await replaceExisting(ownerUserId, spaceId, parentId, name);
  } else {
    await assertNoNameCollision(ownerUserId, spaceId, parentId, name);
  }

  const room = await checkRoomFor(ownerUserId, spaceId, sizeBytes);
  if (!room.ok) throw new QuotaExceededError(sizeBytes, room.remainingBytes, room.scope);

  const [node] = await db
    .insert(nodes)
    .values({ ownerUserId, spaceId, parentId, name, type: 'file', sizeBytes, mimeType, state: 'pending' })
    .returning();

  const [job] = await db
    .insert(jobs)
    .values({ type: 'upload', nodeId: node.id, status: 'queued', progress: 0 })
    .returning();

  return { node, job };
}

/**
 * Clears the way for a replacing upload by putting whatever is in its place into the trash.
 *
 * Refuses to replace a **folder** with a file. That is not an update by any reading — it would trash a
 * whole subtree to make room for one file, and no upload dialog should be able to do that by accident.
 * Nothing to replace is fine and does nothing: a Replace that races another member's... own delete
 * should still upload rather than failing on the absence of the thing it was going to remove.
 */
async function replaceExisting(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
): Promise<void> {
  const [existing] = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerUserId, ownerUserId),
        eq(nodes.spaceId, spaceId),
        parentId === null ? isNull(nodes.parentId) : eq(nodes.parentId, parentId),
        isNull(nodes.deletedAt),
        sql`lower(${nodes.name}) = lower(${name})`,
      ),
    )
    .limit(1);

  if (!existing) return;
  if (existing.type === 'folder') {
    throw new ConflictError(`"${existing.name}" is a folder. Rename the file you are uploading.`);
  }
  await trashNode(ownerUserId, existing.id);
}

/** Hands the received bytes to the job runner. Called once tus reports the transfer complete. */
export async function queueUploadProcessing(
  nodeId: string,
  jobId: string,
  tusUploadId: string,
): Promise<void> {
  const queued = await enqueue(QUEUE_UPLOAD, { nodeId, jobId, tusUploadId });
  if (queued === null) {
    await failUpload(nodeId, jobId, "This server isn't processing uploads right now.");
  }
}

/** Drops a reservation whose transfer never happened, so the claimed bytes go back. */
export async function abandonReservation(nodeId: string): Promise<void> {
  await db.delete(nodes).where(eq(nodes.id, nodeId));
}

/**
 * Releases reservations whose transfer never finished and never will (ARCHITECTURE.md §8 "Expiring
 * abandoned reservations"). A member who closes their laptop mid-upload leaves a `pending` node behind
 * that no other path clears: the tus `DELETE` only fires when the client actively cancels, and the
 * upload job only fails once it has bytes to fail over. Until then the reservation keeps counting
 * against that member's allowance.
 *
 * Marked failed rather than deleted, for the same reason a failed job is: `error` nodes are excluded
 * from the used-bytes sum so the allowance comes back either way, and leaving the row means the member
 * finds out — in their tray and in the activity panel's persistent error mark (Screens.md Screen 6,
 * Screen 8) — instead of a file quietly vanishing. There is no email in this product, so an in-app
 * trace is the only way anyone ever learns.
 *
 * Also drops the half-written file from the scratch disk, whose bytes are plaintext
 * (ARCHITECTURE.md §9) and so should not outlive the reservation they belonged to.
 */
export async function sweepAbandonedUploads(maxAgeMs?: number): Promise<number> {
  // The caller can pin the window (the tests do); otherwise it is the admin's setting. Resolved here
  // rather than as a default parameter so the value is read per sweep instead of once at module load.
  const window = maxAgeMs ?? (await getSetting('uploadExpiryMs'));
  const cutoff = new Date(Date.now() - window);

  const stale = await db
    .select({ nodeId: nodes.id, ownerUserId: nodes.ownerUserId, jobId: jobs.id })
    .from(nodes)
    .leftJoin(jobs, eq(jobs.nodeId, nodes.id))
    .where(and(eq(nodes.state, 'pending'), lt(nodes.createdAt, cutoff)));

  for (const row of stale) {
    if (row.jobId) {
      await failUpload(
        row.nodeId,
        row.jobId,
        "This upload didn't finish — the connection stopped before all of the file arrived.",
        row.ownerUserId,
      );
    } else {
      // No job row means the reservation never got as far as one; nothing to report against, so the
      // row is simply given back.
      await abandonReservation(row.nodeId);
    }
  }

  // The store only removes transfers that are genuinely incomplete (`size !== offset`), so a finished
  // upload waiting on the queue is never touched. Called on the datastore rather than through
  // `tusServer.cleanUpExpiredUploads()`, which is the same call one layer up, so a job processor
  // doesn't have to import a route module.
  //
  // The store keeps its own copy of the window and it has to agree with the one the rows were selected
  // against, or the scratch file outlives the reservation it belonged to — and those bytes are
  // plaintext (ARCHITECTURE.md §9).
  try {
    applyUploadExpiry(window);
    await uploadStore.deleteExpired();
  } catch {
    console.warn('Could not clear expired upload scratch files; they will be retried next sweep.');
  }

  return stale.length;
}

export async function markUploadActive(jobId: string, progress: number): Promise<void> {
  await db.update(jobs).set({ status: 'active', progress, updatedAt: new Date() }).where(eq(jobs.id, jobId));
}

export async function markUploadProgress(jobId: string, progress: number): Promise<void> {
  await db.update(jobs).set({ progress, updatedAt: new Date() }).where(eq(jobs.id, jobId));
}

export async function completeUpload(nodeId: string, jobId: string, ownerUserId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(nodes).set({ state: 'ready', updatedAt: new Date() }).where(eq(nodes.id, nodeId));
    await tx
      .update(jobs)
      .set({ status: 'completed', progress: 100, error: null, updatedAt: new Date() })
      .where(eq(jobs.id, jobId));
    // ARCHITECTURE.md §4 called `upload` entries "a natural extension point for whenever the job
    // runner ... can mark an upload actually done or failed". This is that point.
    await tx.insert(activityLog).values({ userId: ownerUserId, nodeId, action: 'upload', status: 'done' });
  });
}

/**
 * Records a failed upload. The node is left behind in `error` rather than deleted so the member can
 * retry it from their tray (Screens.md Screen 6) — and `error` files are excluded from the
 * used-bytes sum, so the reservation it was holding is released either way.
 */
export async function failUpload(
  nodeId: string,
  jobId: string,
  message: string,
  ownerUserId?: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(nodes).set({ state: 'error', updatedAt: new Date() }).where(eq(nodes.id, nodeId));
    await tx.update(jobs).set({ status: 'failed', error: message, updatedAt: new Date() }).where(eq(jobs.id, jobId));
    if (ownerUserId) {
      await tx
        .insert(activityLog)
        .values({ userId: ownerUserId, nodeId, action: 'upload', status: 'failed', error: message });
    }
  });
}
