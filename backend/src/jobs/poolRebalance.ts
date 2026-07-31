// The job runner's rebalance processor — the queue half of evening out how full the pooled Drives are
// (ARCHITECTURE.md §7 "rebalancing", DESIGN.md §4.12). Started by `beginPoolRebalance`
// (src/services/accounts.ts); moving bytes between Drives is exactly the work golden rule §2 #7 keeps out
// of an HTTP handler.
//
//   move a few copies from the fullest Drive to the emptiest → re-measure → come back if still uneven
//
// Modelled on src/jobs/accountEvacuation.ts, which is the job this most resembles: batched, idempotent,
// re-queues itself, and reports into a `jobs` row so a failure hours later is visible rather than silent.
// The difference is where it stops — an evacuation finishes when a Drive holds nothing, this finishes when
// the pool is inside its tolerance, and *that* is a moving target, which is why every pass re-measures.
import { AppError } from '@/lib/errors';
import type { PoolRebalanceJobData } from '@/jobs/queue';
import { QUEUE_POOL_REBALANCE, enqueue } from '@/jobs/queue';
import { completePoolJob, failPoolJob, isPoolJobStopped, markPoolJobActive } from '@/services/poolJobs';
import * as storage from '@/services/storage';

/** Plural without a second literal, as the housekeeping summaries do it. */
function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export async function processPoolRebalance(data: PoolRebalanceJobData): Promise<void> {
  const { jobId } = data;

  // Cooperative cancellation, checked before each pass rather than mid-move (src/services/poolJobs.ts).
  // Rebalancing is the one background job in this product that a household might genuinely want to stop
  // halfway — it spends Google bandwidth and nothing is wrong if it never finishes — so the ability to say
  // so has to be real. A pass in flight completes; nothing is left inconsistent by stopping between passes,
  // because every move is write-then-delete and complete on its own.
  if (await isPoolJobStopped(jobId)) {
    console.log('A pool rebalance was cancelled; no further copies will be moved.');
    return;
  }

  if (jobId) await markPoolJobActive(jobId);

  let report: storage.RebalanceReport;
  try {
    report = await storage.rebalancePool();
  } catch (err) {
    // Thrown on, so pg-boss retries with backoff — a Drive that momentarily stopped answering is exactly
    // what that is for. Nothing is half-done: a move writes the new copy before dropping the old, so a pass
    // killed in between leaves a chunk with one copy too many and the next pass simply finds the pool
    // slightly different from how it left it.
    const message = err instanceof AppError ? err.message : 'an unexpected error';
    console.warn(`A pool rebalance pass did not finish (${message}); it will be retried.`);
    if (jobId) {
      await failPoolJob(
        jobId,
        err instanceof AppError ? err.message : 'This pass could not finish. It will be retried automatically.',
      );
    }
    throw err;
  }

  if (report.moreToDo) {
    const queued = await enqueue(QUEUE_POOL_REBALANCE, { jobId });
    if (queued === null) {
      console.warn('Could not queue the next rebalance pass; the pool is left partly evened out.');
      if (jobId) {
        await failPoolJob(jobId, 'The background worker stopped part way, so the pool is only partly evened out.');
      }
      return;
    }
    if (jobId) {
      // Progress as the *closing* of the gap rather than as copies moved, because the number of copies a
      // rebalance will move is not known in advance — it depends on how large they turn out to be. The gap
      // is what the admin asked to be closed, so the gap is what the bar should be about.
      const closed = report.tolerancePercent / Math.max(report.spreadPercent, 1);
      await markPoolJobActive(jobId, Math.min(99, Math.round(closed * 100)));
    }
    return;
  }

  if (jobId) {
    await completePoolJob(
      jobId,
      report.moved === 0
        ? report.skipped > 0
          ? 'Nothing could be moved: the emptiest Drive already holds a copy of everything the fullest one has.'
          : 'The Drives were already evenly used, so nothing was moved.'
        : `Moved ${plural(report.moved, 'copy', 'copies')}; the Drives are now within ${report.spreadPercent}% of each other.`,
    );
  }
}
