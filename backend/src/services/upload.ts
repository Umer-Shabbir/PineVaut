// The metadata half of an upload (ARCHITECTURE.md §3 "Write" steps 2-3): check the limits, record
// the node, open a job row. The bytes arrive over tus (src/routes/upload.ts) and the storage work
// happens on the queue (src/jobs/uploadProcessor.ts) — golden rule §2 #7 keeps both out of here.
import { and, eq, lt } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, jobs, nodes } from '@/db/schema';
import { QuotaExceededError } from '@/lib/errors';
import { UPLOAD_EXPIRY_MS, uploadStore } from '@/lib/uploadStore';
import { QUEUE_UPLOAD, enqueue } from '@/jobs/queue';
import { assertParentOwned } from '@/services/nodes';
import { checkRoomFor } from '@/services/spaces';

export interface UploadReservation {
  node: typeof nodes.$inferSelect;
  job: typeof jobs.$inferSelect;
}

/**
 * Claims room for a file before a single byte is accepted (Screens.md Screen 6, "turned away before
 * a single byte uploads"). The node goes in as `pending`, which is what makes the claim real: the
 * used-bytes arithmetic in src/services/users.ts counts `pending` files, so two large uploads
 * started at once can't both be told there's room for them.
 */
export async function reserveUpload(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
  sizeBytes: number,
  mimeType: string | undefined,
): Promise<UploadReservation> {
  await assertParentOwned(ownerUserId, spaceId, parentId);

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
export async function sweepAbandonedUploads(maxAgeMs: number = UPLOAD_EXPIRY_MS): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeMs);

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
  try {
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
