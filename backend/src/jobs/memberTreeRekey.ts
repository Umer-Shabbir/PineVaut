// The job runner's tree-transfer re-key processor (DESIGN.md §4.12 "Handing over a tree",
// ARCHITECTURE.md §6 "Per-user data keys"). Started by `transferMemberTree`
// (`src/services/members.ts`), which has already flipped `nodes.owner_user_id` to the recipient and
// stamped every moved node's `pending_rekey_from_user_id` with the departing member's id.
//
//   find nodes still marked pending → re-key every one of their chunks → clear the marker → repeat
//
// The work itself belongs to `src/services/storage.ts` (`rekeyMemberTree`, which knows how to open a
// chunk under one member's key and reseal it under another's); this file is only the sequence and the
// decision to come back for another pass, mirroring `src/jobs/accountEvacuation.ts`.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { jobs } from '@/db/schema';
import { AppError } from '@/lib/errors';
import type { MemberTreeRekeyJobData } from '@/jobs/queue';
import { QUEUE_MEMBER_TREE_REKEY, enqueue } from '@/jobs/queue';
import { rekeyMemberTree } from '@/services/storage';

export async function processMemberTreeRekey(data: MemberTreeRekeyJobData): Promise<void> {
  const { fromUserId, toUserId, jobId } = data;

  await db.update(jobs).set({ status: 'active', updatedAt: new Date() }).where(eq(jobs.id, jobId));

  let remaining: number;
  try {
    ({ remaining } = await rekeyMemberTree(fromUserId, toUserId));
  } catch (err) {
    // Left exactly as it was and retried, the same posture `accountEvacuation.ts` takes: a Drive that
    // briefly can't be reached, or a pool momentarily out of room for nothing here (re-keying overwrites
    // in place, so it never needs new capacity) is transient, and pg-boss's own backoff is what handles
    // it. The row is marked failed on the way past so an admin watching the dialog sees a reason rather
    // than a progress bar that silently stopped moving.
    const message = err instanceof AppError ? err.message : 'an unexpected error';
    console.warn(`Re-keying a transferred tree did not finish (${message}); it will be retried.`);
    await db
      .update(jobs)
      .set({
        error: err instanceof AppError ? err.message : 'This pass could not finish. It will be retried automatically.',
      })
      .where(eq(jobs.id, jobId));
    throw err;
  }

  if (remaining > 0) {
    // Another batch to go. Re-queueing rather than looping keeps one pass short, so an instance put back
    // to sleep mid-transfer (ARCHITECTURE.md §9) loses at most the batch in flight, and the pass is
    // idempotent per node — `rekeyMemberTree` only clears a node's marker once every one of its chunks is
    // confirmed re-sealed — so re-running it costs nothing.
    //
    // No percentage is recorded here, deliberately: `remaining` is a live count against a total that only
    // ever shrinks, and the caller (`getRekeyProgress` in `src/services/members.ts`) reads that count
    // directly rather than a derived percentage that would need the *original* total remembered somewhere
    // to mean anything. The dialog polling it shows "N files left" instead of a bar for exactly this
    // reason.
    const queued = await enqueue(QUEUE_MEMBER_TREE_REKEY, { fromUserId, toUserId, jobId });
    if (queued === null) {
      console.warn('Could not queue the next re-key pass for a transferred tree; it stays partially re-keyed.');
      await db
        .update(jobs)
        .set({ status: 'failed', error: 'The background worker stopped, so the rest of this transfer was not finished.' })
        .where(eq(jobs.id, jobId));
    }
    return;
  }

  await db
    .update(jobs)
    .set({ status: 'completed', progress: 100, error: 'Every transferred file is readable by its new owner.' })
    .where(eq(jobs.id, jobId));
}
