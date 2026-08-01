// The metadata half of an upload (ARCHITECTURE.md §3 "Write" steps 2-3): check the limits, record
// the node, open a job row. The bytes arrive over tus (src/routes/upload.ts) and the storage work
// happens on the queue (src/jobs/uploadProcessor.ts) — golden rule §2 #7 keeps both out of here.
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { activityLog, jobs, nodes, users } from '@/db/schema';
import { ConflictError, NameTakenError, QuotaExceededError, UploadTooLargeError } from '@/lib/errors';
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

  /**
   * **The per-file ceiling, checked before anything else** (`users.max_upload_bytes`, DESIGN.md §4.12).
   *
   * First because it is the cheapest refusal and the one least worth doing work for: a file over the limit
   * is over it whatever the folder contains, whatever the allowance has left, and whatever is already
   * sitting there under that name — so resolving a name clash or trashing a previous version before finding
   * out would be doing destructive work for an upload that was never going to be accepted.
   *
   * Read from the row rather than taken from the caller, even though the tus hook already has it on
   * `req.authUser`: a limit enforced by whoever remembers to pass it is a limit with one code path away
   * from being bypassed, and this is the only place an upload is admitted.
   */
  const [owner] = await db
    .select({ maxUploadBytes: users.maxUploadBytes })
    .from(users)
    .where(eq(users.id, ownerUserId))
    .limit(1);
  if (owner?.maxUploadBytes !== null && owner?.maxUploadBytes !== undefined && sizeBytes > owner.maxUploadBytes) {
    throw new UploadTooLargeError(sizeBytes, owner.maxUploadBytes);
  }

  let existing = await findLiveSibling(ownerUserId, spaceId, parentId, name);

  /**
   * **A leftover `error` file is not something in the way.**
   *
   * Nothing produces one any more — a failed upload leaves no row at all (see {@link failUpload}) — but a
   * database migrated from before that change can still hold them, and each one holds a *name*, so a
   * re-upload of the same file would be refused against a row that represents something the member never
   * had. They are dropped rather than replaced or versioned: there is no content to keep and nothing to
   * undo. `reservation-sweep` clears the rest of them in the background ({@link sweepAbandonedUploads}).
   */
  if (existing?.type === 'file' && existing.state === 'error') {
    await removeUploadNode(existing.id);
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

  /**
   * **The room check and the reservation insert now share one lock, per member.**
   *
   * `used_bytes` is deliberately not a stored counter (ARCHITECTURE.md §4: "there's no second counter
   * that can drift from the tree itself") — it's always `SUM(nodes.size_bytes)` read fresh. That is
   * correct for one upload at a time, and wrong for two: `checkRoomFor` reading the sum and this
   * function's insert committing it were two separate round-trips, so several files dropped together
   * (a folder upload, or just a multi-select) could all read "room for this" before any of their inserts
   * were visible to the others, and all be admitted — oversubscribing the same allowance the check exists
   * to enforce.
   *
   * `pg_advisory_xact_lock` serializes concurrent reservations for the *same* member without taking a row
   * or table lock that would slow down anybody else's upload: it blocks only another call that asks for
   * this exact key, held for the lifetime of this transaction and released automatically on commit or
   * rollback. Keyed on the user id (hashed to a bigint, which is all a Postgres advisory lock takes) —
   * two different members uploading at once never wait on each other.
   */
  const { node, job } = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ownerUserId}))`);

    const room = await checkRoomFor(ownerUserId, spaceId, chargeableBytes);
    if (!room.ok) throw new QuotaExceededError(chargeableBytes, room.remainingBytes, room.scope);

    // One transaction, because for the instant between the insert and the supersede two live siblings
    // share one name — a state ARCHITECTURE.md §4 records everything downstream as assuming impossible.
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
      // `userId` as well as `nodeId`, because the node is what a failure takes away and the owner is
      // what keeps the row readable afterwards (ARCHITECTURE.md §4 `jobs`).
      .values({ type: 'upload', userId: ownerUserId, nodeId: inserted.id, status: 'queued', progress: 0 })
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
 * Removes a file node an upload never completed, along with anything it managed to store on the way.
 *
 * The one primitive behind every unsuccessful outcome (see {@link failUpload}): the row goes, its
 * `chunks` and `chunk_locations` go with it through the cascade, and any Drive copies are queued for
 * removal. Not a trash move — the trash is for things the member *had*, and asking somebody to delete a
 * file that was never stored would be asking them to tidy up after a failure.
 *
 * The stored-location sweep is belt-and-braces: a failed job rolls its own Drive writes back before it
 * reports (`src/jobs/uploadProcessor.ts`) and an abandoned reservation never had any. It costs one
 * indexed query, and the alternative is orphaned ciphertext that nothing will ever look for again.
 */
async function removeUploadNode(nodeId: string): Promise<void> {
  const locations = await collectStoredLocations([nodeId]);
  await db.delete(nodes).where(eq(nodes.id, nodeId));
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
  await removeUploadNode(nodeId);
}

/**
 * Releases reservations whose transfer never finished and never will (ARCHITECTURE.md §8
 * `reservation-sweep`). A member who closes their laptop mid-upload leaves a `pending` node behind that
 * no other path clears: the tus `DELETE` only fires when the client actively cancels, and the upload job
 * only fails once it has bytes to fail over. Until then the reservation keeps counting against that
 * member's allowance.
 *
 * *This used to mark them `error` rather than delete them,* on the argument that "leaving the row means
 * the member finds out ... instead of a file quietly vanishing". The row is now removed and only the job
 * row's failure survives — see {@link failUpload} for why that is the same promise kept in a place that
 * describes no file.
 *
 * It also **clears leftover `error` files**, which is a converger rather than a job of its own: nothing
 * writes that state any more, but a database migrated from before the change can hold rows that each
 * still occupy a name. After one pass there are none, and the query costs an index lookup.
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

  const leftoverErrors = await db
    .select({ nodeId: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.state, 'error'), eq(nodes.type, 'file')));
  for (const row of leftoverErrors) await removeUploadNode(row.nodeId);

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

  return stale.length + leftoverErrors.length;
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
 * Records a failed upload — and **keeps nothing about the file** (revised 2026-07-29).
 *
 * *This used to leave the node behind in `error`,* so the member could retry it from their tray, and
 * everything about that was defensible except what it left in the database: a row carrying the file's
 * name, size, type, space and folder, describing something that was never stored. It showed up in the
 * member's own folder listing as a file that isn't one, it held the name against a re-upload, and it was
 * a row that three separate mechanisms then existed to clean up. A file the vault does not have should
 * not be in the index of what the vault has.
 *
 * So the node goes, its chunk rows go with it, and any copies that reached Drive are queued for removal
 * ({@link removeUploadNode}). The reservation is released by the row ceasing to exist rather than by
 * `error` being excluded from the used-bytes sum, which is the same arithmetic reached more directly.
 *
 * **What survives is the failure, not the file.** One `jobs` row — type, status, a plain-language reason
 * and two timestamps, with `node_id` NULL and no name, size or destination — plus one `activity_log`
 * entry, which by design has never carried a file name (ARCHITECTURE.md §4). That is deliberate and it
 * is the point of §8's argument about the sweep: there is no email in this product, so an in-app trace is
 * the only way anybody ever learns an upload failed. Deleting *that* too would make a failed upload
 * indistinguishable from one that never happened.
 *
 * The activity entry is written with a **null** `nodeId` rather than relying on the `ON DELETE SET NULL`
 * that would eventually null it anyway: it is inserted in the same transaction that deletes the node, so
 * naming the node would be a foreign-key violation against a row that is already gone.
 */
export async function failUpload(
  nodeId: string,
  jobId: string,
  message: string,
  ownerUserId?: string,
): Promise<void> {
  // Read *before* the delete, exactly as `purgeNode` does and for the same reason: the `chunks` cascade
  // would otherwise take the only record of where the copies are. Usually empty — the upload processor
  // rolls its own Drive writes back before reporting, and a swept reservation never had any — but a job
  // that failed *after* committing its chunk map has real copies to release.
  const locations = await collectStoredLocations([nodeId]);

  await db.transaction(async (tx) => {
    // The job row is detached from the node before the delete, so the `ON DELETE SET NULL` doesn't have
    // to be relied on for the row that carries the reason (`jobs.user_id` is what keeps it authorizable
    // once it names no node — ARCHITECTURE.md §4).
    await tx
      .update(jobs)
      .set({ status: 'failed', error: message, nodeId: null, updatedAt: new Date() })
      .where(eq(jobs.id, jobId));
    if (ownerUserId) {
      await tx
        .insert(activityLog)
        .values({ userId: ownerUserId, nodeId: null, action: 'upload', status: 'failed', error: message });
    }
    await tx.delete(nodes).where(eq(nodes.id, nodeId));
  });

  // Outside the transaction, because it queues Drive work (golden rule §2 #7).
  await scheduleChunkCleanup(locations);
}
