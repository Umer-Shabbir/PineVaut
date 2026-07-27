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
import * as storage from '@/services/storage';

export async function processAccountEvacuation(data: AccountEvacuationJobData): Promise<void> {
  const { googleAccountId } = data;

  let remaining: number;
  try {
    remaining = await storage.evacuateAccountCopies(googleAccountId);
  } catch (err) {
    // Letting it throw is the point: pg-boss retries with exponential backoff, which is what a
    // transient Google failure or a pool that is momentarily full both need (ARCHITECTURE.md §2).
    // The Drive stays in the pool and keeps its copies until a pass gets through — nothing is lost by
    // waiting, and the admin can see it is still listed.
    const message = err instanceof AppError ? err.message : 'an unexpected error';
    console.warn(`Evacuating a departing Drive did not finish (${message}); it will be retried.`);
    throw err;
  }

  if (remaining > 0) {
    // Another batch to go. Re-queueing rather than looping keeps one pass short, so a free instance
    // being put to sleep mid-evacuation loses at most the batch in flight (ARCHITECTURE.md §9), and
    // the pass is idempotent so re-running it costs nothing.
    const queued = await enqueue(QUEUE_ACCOUNT_EVACUATION, { googleAccountId });
    if (queued === null) {
      console.warn('Could not queue the next evacuation pass for a departing Drive; it stays in the pool.');
    }
    return;
  }

  await accountsService.finalizeAccountRemoval(googleAccountId);
}
