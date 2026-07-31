// The `jobs` rows for work that belongs to the pool rather than to a member (ARCHITECTURE.md §4 `jobs`,
// §8 "the admin jobs view", DESIGN.md §4.12).
//
// **What this closes.** Two kinds of consequential background work had no row anywhere: emptying a departing
// Drive, and evening out the pool. An evacuation can fail hours after an admin pressed the button — a Drive
// that stopped answering, a pool that filled up in between — and the only trace was the Drive still showing
// a `leaving` pill, with no reason, no timestamp and nothing to press. That is the same silent-failure shape
// ARCHITECTURE.md §8 spent a whole section closing for the scheduled maintenance, left open one queue over.
//
// A **separate module from `src/services/jobs.ts`**, which is the admin's read-and-act side of the same
// table. That file has to import `accounts` and `upload` to cancel and retry things; the services that
// *open* these rows are `accounts` itself and the two processors. Putting both halves in one file would make
// the import graph cyclic, which AGENTS.md §4 keeps it from being.
//
// `user_id` is deliberately left NULL on every row here — that is what makes a job pool-level rather than
// somebody's, and it is how the member-facing `/api/jobs` (scoped to `jobs.user_id`) keeps not showing them.
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { jobs } from '@/db/schema';

/** The two job types that are about the pool. Neither ever carries a member's file name (schema.ts). */
export const POOL_JOB_TYPES = ['account-evacuation', 'pool-rebalance'] as const;
export type PoolJobType = (typeof POOL_JOB_TYPES)[number];

/**
 * Opens a row for a pool job and returns its id, for the caller to carry in the queue payload.
 *
 * `subject` is a label the admin already sees — a pooled Drive's address, or "the pool". Never a file name:
 * this row is read on a pool-wide screen, and Screens.md Screen 14's rule about what the admin's interface
 * may reveal about a member applies to every admin surface, not only that page.
 */
export async function openPoolJob(type: PoolJobType, subject: string): Promise<string> {
  const [row] = await db
    .insert(jobs)
    .values({ type, subject, status: 'queued', progress: 0 })
    .returning({ id: jobs.id });
  return row.id;
}

/** Marks a pass as running and records how far it has got, where that means anything. */
export async function markPoolJobActive(jobId: string, progress: number | null = null): Promise<void> {
  await db.update(jobs).set({ status: 'active', progress, updatedAt: new Date() }).where(eq(jobs.id, jobId));
}

export async function completePoolJob(jobId: string, summary: string): Promise<void> {
  await db
    .update(jobs)
    // The summary goes in `error` because that is the only free-text column on the row, and it is where
    // both the member's tray and the admin's list already look for the sentence about how a job ended. A
    // second column for "the good version of the same sentence" would be two places to read one fact.
    .set({ status: 'completed', progress: 100, error: summary, updatedAt: new Date() })
    .where(eq(jobs.id, jobId));
}

export async function failPoolJob(jobId: string, message: string): Promise<void> {
  await db.update(jobs).set({ status: 'failed', error: message, updatedAt: new Date() }).where(eq(jobs.id, jobId));
}

/**
 * Whether an admin has called this job off.
 *
 * **Cancellation here is cooperative, and it has to be.** pg-boss has no way to interrupt a handler that is
 * part way through an 8 MiB Drive upload, and pretending otherwise — marking a row cancelled while the work
 * carried on moving copies between Drives — would be the worst kind of lie for this particular pair of jobs:
 * an evacuation that keeps going ends by *deleting the Drive from the pool*.
 *
 * So both processors ask this before each pass and stop when the answer is yes. The pass already in flight
 * finishes, which is a few copies and a few seconds, and the admin is told that rather than promised an
 * instant stop.
 *
 * A row that has *gone* counts as cancelled, which is the fail-safe direction: whatever removed it, carrying
 * on writing progress to nothing is not better than stopping (AGENTS.md §12).
 */
export async function isPoolJobStopped(jobId: string | undefined): Promise<boolean> {
  // No row was opened at all — a payload enqueued before these rows existed, which must keep working rather
  // than being read as cancelled.
  if (!jobId) return false;
  const [row] = await db
    .select({ status: jobs.status })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, ['queued', 'active'])))
    .limit(1);
  return !row;
}
