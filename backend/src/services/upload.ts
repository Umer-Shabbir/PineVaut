// The metadata half of an upload (ARCHITECTURE.md §3 "Write" steps 2-3): check the limits, record
// the node, open a job row. The bytes arrive over tus (src/routes/upload.ts) and the storage work
// happens on the queue (src/jobs/uploadProcessor.ts) — golden rule §2 #7 keeps both out of here.
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, jobs, nodes } from '@/db/schema';
import { ConflictError, NameTakenError, NotFoundError, QuotaExceededError } from '@/lib/errors';
import { applyUploadExpiry, uploadStore } from '@/lib/uploadStore';
import { QUEUE_UPLOAD, enqueue } from '@/jobs/queue';
import {
  assertParentOwned,
  pruneVersions,
  scheduleChunkCleanup,
  supersedeWithVersion,
  trashNode,
  uniqueName,
} from '@/services/nodes';
import { getSetting } from '@/services/settings';
import { checkRoomFor } from '@/services/spaces';
import { collectStoredLocations } from '@/services/storage';

export interface UploadReservation {
  node: typeof nodes.$inferSelect;
  job: typeof jobs.$inferSelect;
}

/**
 * What to do when a file of that name is already there.
 *
 * `reject` is the default and is what a fresh upload should get: the member is told, and the tray offers
 * the other two as buttons (`NameTakenError` carries what it needs to). `replace` updates the file in
 * place, keeping what was there as a version (DESIGN.md §4.7) — or trashing it, when versions are
 * switched off. `keepBoth` is the answer when it isn't an update at all: the new file lands beside the
 * old one under a disambiguated name, and nothing is superseded.
 *
 * Neither destructive option is ever the default, and neither is reachable by omitting a field: a client
 * cannot replace something it never mentioned.
 */
export type UploadConflictPolicy = 'reject' | 'replace' | 'keepBoth';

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
 * Replacing keeps the file that was there rather than destroying it (DESIGN.md §4.6, §4.7), which is
 * what makes "update this file" a single action that is still undoable. Where it keeps it depends on
 * `fileVersionsKept`: at 1 or more the previous contents become a **version** of the new file, attached
 * to it and restorable from its own list; at 0 it goes to the **trash**, which is what §4.6 originally
 * shipped and what a household that prefers one clock to two can keep.
 *
 * **A replace is measured against the allowance as the difference, not the whole file.** DESIGN.md §4.6
 * says an update that will obviously fit must not be refused with instructions to free space that the
 * very act being performed is about to stop using — and that was not previously true: the old copy keeps
 * counting either way (trashed files and versions both do), so replacing a 3 GB file inside a 5 GB
 * allowance was refused for needing 6 GB. Only the growth is charged now, so the documented behaviour
 * and the code agree.
 *
 * That does mean a replace can leave the member temporarily over their allowance, by the size of what
 * they replaced, until it is purged or falls off the end of the version list. Deliberate, and stated in
 * §4.6: the alternative is refusing an obvious update, and §4.4 already permits over-allocation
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

  let existing = await findLiveSibling(ownerUserId, spaceId, parentId, name);

  /**
   * **A retry never has to fight the failure it is retrying.**
   *
   * A failed upload deliberately leaves its node behind in `error` so the member can find out and retry
   * it from their tray (this file's `failUpload`, Screens.md Screen 6) — but that row also holds the
   * *name*, so the retry collided with it and was refused, which made the one button the row exists to
   * offer the one button that could not work. An `error` file holds nothing by construction (a failed
   * job takes its Drive writes back before reporting, `src/jobs/uploadProcessor.ts`), so it is dropped
   * outright rather than replaced or versioned: there is no content to keep and nothing to undo.
   */
  if (existing?.type === 'file' && existing.state === 'error') {
    await discardFailedUpload(ownerUserId, existing.id);
    existing = null;
  }

  let finalName = name;
  let superseded: typeof nodes.$inferSelect | null = null;

  if (existing) {
    if (onConflict === 'reject') {
      throw new NameTakenError(name, existing.id, existing.type === 'file');
    }
    if (existing.type === 'folder') {
      // Neither answer makes sense against a folder. Replacing it would trash a whole subtree to make
      // room for one file (DESIGN.md §4.6 refuses exactly this), and keeping both would put a file and a
      // folder of one name in one place, which sibling-name uniqueness forbids.
      throw new ConflictError(`"${existing.name}" is a folder. Rename the file you are uploading.`);
    }
    if (onConflict === 'keepBoth') {
      finalName = await uniqueName(ownerUserId, spaceId, parentId, name);
    } else {
      superseded = existing;
    }
  }

  const versionsKept = superseded ? await getSetting('fileVersionsKept') : 0;
  if (superseded && versionsKept === 0) {
    // §4.6's original behaviour, unchanged: the previous file goes to the trash and frees its name
    // before anything new is written.
    await trashNode(ownerUserId, superseded.id);
    superseded = null;
  }

  const chargeableBytes = superseded ? Math.max(sizeBytes - (superseded.sizeBytes ?? 0), 0) : sizeBytes;
  const room = await checkRoomFor(ownerUserId, spaceId, chargeableBytes);
  if (!room.ok) throw new QuotaExceededError(chargeableBytes, room.remainingBytes, room.scope);

  // One transaction, because for the instant between the insert and the supersede two live siblings
  // share one name — a state ARCHITECTURE.md §4 records everything downstream as assuming impossible.
  const { node, job } = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(nodes)
      .values({
        ownerUserId,
        spaceId,
        parentId,
        name: finalName,
        type: 'file',
        sizeBytes,
        mimeType,
        state: 'pending',
      })
      .returning();

    if (superseded) await supersedeWithVersion(tx, ownerUserId, superseded.id, inserted.id);

    const [openedJob] = await tx
      .insert(jobs)
      .values({ type: 'upload', nodeId: inserted.id, status: 'queued', progress: 0 })
      .returning();

    return { node: inserted, job: openedJob };
  });

  // Outside the transaction on purpose: dropping a version past the retention count queues Drive
  // cleanup, and a queue call belongs nowhere inside a database transaction (golden rule §2 #7).
  if (superseded) await pruneVersions(ownerUserId, node.id);

  return { node, job };
}

/** The live sibling of that name, if there is one. Case-insensitive, as sibling naming has always been. */
async function findLiveSibling(
  ownerUserId: string,
  spaceId: string,
  parentId: string | null,
  name: string,
): Promise<typeof nodes.$inferSelect | null> {
  const [existing] = await db
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.ownerUserId, ownerUserId),
        eq(nodes.spaceId, spaceId),
        parentId === null ? isNull(nodes.parentId) : eq(nodes.parentId, parentId),
        isNull(nodes.deletedAt),
        isNull(nodes.versionOfId),
        sql`lower(${nodes.name}) = lower(${name})`,
      ),
    )
    .limit(1);
  return existing ?? null;
}

/**
 * Removes a node left behind by a failed upload, along with anything it somehow managed to store.
 *
 * Not a trash move: an `error` node is not something the member had, it is a record that something they
 * tried did not happen, and putting it in the trash would ask them to delete it a second time. The
 * stored-location sweep is belt-and-braces — a failed job rolls its own Drive writes back before it
 * reports (`src/jobs/uploadProcessor.ts`), and a swept reservation never had any — but collecting them
 * costs one indexed query and the alternative is orphaned ciphertext nothing will ever look for.
 *
 * Exported because the upload tray offers it as "remove" beside "retry" (Screens.md Screen 6).
 */
export async function discardFailedUpload(ownerUserId: string, nodeId: string): Promise<void> {
  const [node] = await db
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), eq(nodes.ownerUserId, ownerUserId)))
    .limit(1);
  if (!node) throw new NotFoundError();
  if (node.type !== 'file' || node.state !== 'error') {
    throw new ConflictError('That upload did not fail, so it has to be deleted the ordinary way.');
  }

  const locations = await collectStoredLocations([nodeId]);
  await db.delete(nodes).where(and(eq(nodes.id, nodeId), eq(nodes.ownerUserId, ownerUserId)));
  await scheduleChunkCleanup(locations);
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
