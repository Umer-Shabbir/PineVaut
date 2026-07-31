// The job runner's account-evacuation processor — the queue half of taking a Drive out of the pool
// (Screens.md Screen 12, ARCHITECTURE.md §7 "rebuild"). Started by
// src/services/accounts.ts `beginAccountRemoval`; moving bytes between Drives is exactly the work
// golden rule §2 #7 keeps out of an HTTP handler.
//
//   re-replicate what this Drive holds → confirm it holds nothing → drop the row, revoke the grant
//
// The work itself belongs to src/services/storage.ts (allocation and the pool's books) and to
// src/services/accounts.ts (the row and the grant). This file is only the sequence and the decision
// to come back for another pass.
import { AppError } from '@/lib/errors';
import type { AccountEvacuationJobData } from '@/jobs/queue';
import { QUEUE_ACCOUNT_EVACUATION, enqueue } from '@/jobs/queue';
import * as accountsService from '@/services/accounts';
import { completePoolJob, failPoolJob, isPoolJobStopped, markPoolJobActive } from '@/services/poolJobs';
import * as storage from '@/services/storage';

export async function processAccountEvacuation(data: AccountEvacuationJobData): Promise<void> {
  const { googleAccountId, jobId } = data;

  /**
   * **Two reasons to stop before doing anything, and both are new.**
   *
   * An admin can now *call off* a departure — cancelling the job row puts the Drive back to `active`
   * (`src/services/jobs.ts`), and this is what makes that safe rather than nominal. Without the check the
   * next queued pass would carry on emptying a Drive nobody is removing any more and then delete it from the
   * pool, which is the worst possible outcome of pressing Cancel.
   *
   * The status check is the same guard from the other direction: a Drive that is no longer `leaving` is one
   * whose removal was called off or already finished, and either way this pass has nothing to do.
   */
  if (await isPoolJobStopped(jobId)) {
    console.log('An evacuation was called off before this pass ran; the Drive stays in the pool.');
    return;
  }

  const account = await accountsService.findAccountForEvacuation(googleAccountId);
  if (!account) {
    if (jobId) await completePoolJob(jobId, 'This Drive has already left the pool.');
    return;
  }
  if (account.status !== 'leaving') {
    if (jobId) await completePoolJob(jobId, 'The departure was called off, so nothing was moved.');
    return;
  }

  if (jobId) await markPoolJobActive(jobId);

  let remaining: number;
  try {
    remaining = await storage.evacuateAccountCopies(googleAccountId);
  } catch (err) {
    // Letting it throw is the point: pg-boss retries with exponential backoff, which is what a
    // transient Google failure or a pool that is momentarily full both need (ARCHITECTURE.md §2).
    // The Drive stays in the pool and keeps its copies until a pass gets through — nothing is lost by
    // waiting, and the admin can see it is still listed.
    //
    // The row is marked failed on the way past, which is the whole reason it exists: pg-boss's own retry
    // history is not something anybody in this product can look at, so without this the admin sees a Drive
    // that has said "leaving" for two days and no reason anywhere (ARCHITECTURE.md §8). A later pass that
    // succeeds moves the row back to active, so a failure is a report rather than a verdict.
    const message = err instanceof AppError ? err.message : 'an unexpected error';
    console.warn(`Evacuating a departing Drive did not finish (${message}); it will be retried.`);
    if (jobId) {
      await failPoolJob(
        jobId,
        err instanceof AppError
          ? err.message
          : 'This pass could not finish. It will be retried automatically.',
      );
    }
    throw err;
  }

  if (remaining > 0) {
    // Another batch to go. Re-queueing rather than looping keeps one pass short, so a free instance
    // being put to sleep mid-evacuation loses at most the batch in flight (ARCHITECTURE.md §9), and
    // the pass is idempotent so re-running it costs nothing.
    const queued = await enqueue(QUEUE_ACCOUNT_EVACUATION, { googleAccountId, jobId });
    if (queued === null) {
      console.warn('Could not queue the next evacuation pass for a departing Drive; it stays in the pool.');
      if (jobId) {
        await failPoolJob(jobId, 'The background worker stopped, so the rest of this Drive was not moved.');
      }
    }
    return;
  }

  await accountsService.finalizeAccountRemoval(googleAccountId);
  if (jobId) await completePoolJob(jobId, 'Every copy was rebuilt elsewhere and the Drive has left the pool.');
}
