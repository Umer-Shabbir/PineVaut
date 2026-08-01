// Job status mirror for the UI progress view (ARCHITECTURE.md §4 `jobs`, §8 `/api/jobs/*`,
// Screens.md Screen 8 activity panel).
//
// *This file used to scope to the session by joining through `jobs.node_id`*, on the reasoning that
// "`jobs` has no direct owner column". It has one now (migration `0010`), and the reason is not tidiness:
// a **failed upload leaves no node** (ARCHITECTURE.md §3 "Write" — nothing about a file the vault does not
// have is kept), so an inner join through the node made the row carrying the reason for the failure
// unreachable at the exact moment it was the only thing left to read. The join is still here for the
// *name*, and it is a left join for the same reason.
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { jobs, nodes, user, users } from '@/db/schema';
import { ConflictError, NotFoundError } from '@/lib/errors';
import {
  beginAccountRemoval,
  beginPoolRebalance,
  callOffAccountRemoval,
  findAccountByEmail,
} from '@/services/accounts';
import { POOL_JOB_TYPES, failPoolJob } from '@/services/poolJobs';
import { failUpload } from '@/services/upload';

const jobColumns = {
  id: jobs.id,
  type: jobs.type,
  nodeId: jobs.nodeId,
  /** Null once the job names no node — a failed upload, or a node deleted while its job was queued. */
  nodeName: nodes.name,
  status: jobs.status,
  progress: jobs.progress,
  error: jobs.error,
  createdAt: jobs.createdAt,
  updatedAt: jobs.updatedAt,
} as const;

export function listJobsForUser(ownerUserId: string) {
  return db
    .select(jobColumns)
    .from(jobs)
    .leftJoin(nodes, eq(jobs.nodeId, nodes.id))
    .where(eq(jobs.userId, ownerUserId))
    .orderBy(desc(jobs.updatedAt));
}

export async function getJobForUser(ownerUserId: string, jobId: string) {
  const [job] = await db
    .select(jobColumns)
    .from(jobs)
    .leftJoin(nodes, eq(jobs.nodeId, nodes.id))
    .where(and(eq(jobs.id, jobId), eq(jobs.userId, ownerUserId)))
    .limit(1);
  if (!job) throw new NotFoundError('Job not found.');
  return job;
}

// ── The admin's pool-wide view of the queue (ARCHITECTURE.md §8, DESIGN.md §4.12) ──

export type JobStatusFilter = 'queued' | 'active' | 'failed' | 'completed' | 'unfinished';

export interface AdminJobRow {
  id: string;
  type: string;
  /** What it is about, when that is a Drive or the pool. **Never a file name** — see below. */
  subject: string | null;
  /** Whose upload or copy it is, by display name. Null for a job that belongs to the pool. */
  ownerName: string | null;
  status: 'queued' | 'active' | 'completed' | 'failed';
  progress: number | null;
  /** The reason it failed, or the sentence a finished pool job left behind (`completePoolJob`). */
  message: string | null;
  createdAt: Date;
  updatedAt: Date;
  canCancel: boolean;
  canRetry: boolean;
  /** Why not, when it cannot be retried — so the row can say so instead of offering a dead button. */
  retryUnavailableReason: string | null;
}

/**
 * Every job in the system, newest first (`GET /api/jobs/all`, admin-only).
 *
 * **What this deliberately does not carry, and why it is a security property rather than an omission.**
 * `/api/jobs` joins `nodes` to give the member their own file's name in their own tray. This route does the
 * same query across *everybody* and does not select that column. Screens.md Screen 14 forbids the admin's
 * interface from revealing what a member has stored — "not their names, not their types, not their folder
 * structure, not a count" — and a pool-wide queue listing every upload by filename is precisely that,
 * arriving through a different door. So an upload row says who it belongs to and how it is going, and
 * nothing about the file. `jobs.subject` exists to name the things that *aren't* somebody's file (§4).
 *
 * The one figure that does leak past that rule is *how many* uploads a member has in flight, which is
 * unavoidable in a queue view and is transient rather than a count of what they hold.
 */
export async function listAllJobs(filter?: JobStatusFilter, limit = 100): Promise<AdminJobRow[]> {
  const statuses: ('queued' | 'active' | 'completed' | 'failed')[] =
    filter === 'unfinished'
      ? ['queued', 'active']
      : filter === undefined
        ? ['queued', 'active', 'completed', 'failed']
        : [filter];

  const rows = await db
    .select({
      id: jobs.id,
      type: jobs.type,
      subject: jobs.subject,
      ownerName: user.name,
      status: jobs.status,
      progress: jobs.progress,
      message: jobs.error,
      createdAt: jobs.createdAt,
      updatedAt: jobs.updatedAt,
    })
    .from(jobs)
    .leftJoin(users, eq(users.id, jobs.userId))
    .leftJoin(user, eq(user.id, users.id))
    .where(inArray(jobs.status, statuses))
    .orderBy(desc(jobs.updatedAt))
    .limit(limit);

  return rows.map((row) => {
    const retry = retryability(row.type, row.status);
    return {
      ...row,
      canCancel: row.status === 'queued' || row.status === 'active',
      canRetry: retry === null,
      retryUnavailableReason: retry,
    };
  });
}

/**
 * Why a job cannot be retried, or null when it can — the rule the screen renders and the route enforces,
 * written once.
 *
 * **The honest answer for an upload is "never", and saying so is the feature.** DESIGN.md §4.11 settled that
 * a failed upload leaves nothing at all: no node, no name, and no bytes on the scratch disk (which is
 * ephemeral on this tier anyway, ARCHITECTURE.md §9). There is genuinely nothing left to retry *from* — so
 * the row says the member has to choose the file again, exactly as Screen 6's own conditional Retry does for
 * the same reason. A Retry button that could not work would be worse than none.
 *
 * A **copy** is the same shape for the same reason: `failUpload` deletes the destination row and detaches
 * the job, so which file was being copied where is no longer recorded anywhere.
 *
 * The two pool jobs *can* be retried, because both are re-derivable from the pool as it is now rather than
 * from anything the failed attempt was holding — which is also why "retry" for them means "measure again and
 * carry on", not "replay".
 */
export function retryability(type: string, status: string): string | null {
  if (status !== 'failed') return 'Only a job that has failed can be retried.';
  if (type === 'upload') return 'Nothing was stored, so there is nothing to retry. The member can upload the file again.';
  if (type === 'copy') return 'Nothing was stored, so there is nothing to retry. The copy can be started again from the file.';
  if (!(POOL_JOB_TYPES as readonly string[]).includes(type)) return "This kind of job can't be restarted.";
  return null;
}

async function requireJob(jobId: string) {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * Stops a job (`POST /api/jobs/:id/cancel`, admin-only).
 *
 * **What "cancel" honestly means differs by kind, and both are stated rather than smoothed over.**
 *
 * For an **upload or a copy** it is immediate and complete: the reservation is released and the destination
 * row goes, through the same `failUpload` the member's own cancel uses — so the member's allowance comes back
 * and nothing about a file the vault does not have is left in the index (§3 "Write").
 *
 * For a **pool job** it is cooperative (`src/services/poolJobs.ts`). pg-boss cannot interrupt a handler part
 * way through a Drive upload, so the row is marked and the processor stops before its next batch. The pass in
 * flight finishes, which is a few copies. Cancelling an **evacuation** also calls off the departure and puts
 * the Drive back in the pool — otherwise the next queued pass would carry on emptying a Drive nobody is
 * removing and then delete it, which is the worst available reading of a Cancel button.
 */
export async function cancelJob(jobId: string): Promise<{ type: string; subject: string | null }> {
  const job = await requireJob(jobId);
  if (job.status !== 'queued' && job.status !== 'active') {
    throw new ConflictError('That job has already finished.');
  }

  if ((POOL_JOB_TYPES as readonly string[]).includes(job.type)) {
    await failPoolJob(jobId, 'Cancelled by an admin.');
    if (job.type === 'account-evacuation' && job.subject) {
      const account = await findAccountByEmail(job.subject);
      if (account) await callOffAccountRemoval(account.id);
    }
    return { type: job.type, subject: job.subject };
  }

  if (job.nodeId) {
    await failUpload(job.nodeId, jobId, 'Cancelled by an admin.');
  } else {
    // No node to release — a row whose node has already gone. Marking it is all that is left, and it is
    // still worth doing so the queue view stops showing it as work in progress.
    await db.update(jobs).set({ status: 'failed', error: 'Cancelled by an admin.', updatedAt: new Date() }).where(eq(jobs.id, jobId));
  }
  return { type: job.type, subject: job.subject };
}

/**
 * Starts a failed pool job again (`POST /api/jobs/:id/retry`, admin-only).
 *
 * Not a replay: both pool jobs re-measure the pool as it is now, which is the only correct thing to do hours
 * after a failure. Retrying an **evacuation** goes back through `beginAccountRemoval`, which is the same
 * route the Accounts screen's "Continue removing" takes and carries the same preflight — so a retry against
 * a pool that has since filled up is refused with the reason rather than queued to fail again.
 *
 * Refused with {@link retryability}'s sentence for everything else, so the API and the screen agree about
 * what is possible.
 */
export async function retryJob(jobId: string): Promise<{ type: string; subject: string | null }> {
  const job = await requireJob(jobId);
  const reason = retryability(job.type, job.status);
  if (reason) throw new ConflictError(reason);

  if (job.type === 'pool-rebalance') {
    await beginPoolRebalance();
    return { type: job.type, subject: job.subject };
  }

  // account-evacuation
  if (!job.subject) throw new ConflictError("This job doesn't say which Drive it was for, so it can't be restarted.");
  const account = await findAccountByEmail(job.subject);
  if (!account) throw new ConflictError('That Drive is no longer in the pool, so its departure is already finished.');
  if (account.status !== 'leaving') {
    throw new ConflictError('That Drive is no longer leaving the pool. Remove it again from the Accounts screen if you still want to.');
  }
  await beginAccountRemoval(account.id);
  return { type: job.type, subject: job.subject };
}

/**
 * How many jobs are unfinished or failed right now — the two counts the admin nav and the Overview want
 * without loading the list.
 *
 * `queued` and `active` are collapsed into one figure on purpose: from an admin's side "something is
 * happening" is one fact, and which pg-boss poller has picked it up yet is not a distinction worth a badge.
 */
export async function countJobAttention(): Promise<{ unfinished: number; failed: number; poolFailed: number }> {
  const [row] = await db
    .select({
      unfinished: sql<string>`count(*) filter (where ${jobs.status} in ('queued', 'active'))`,
      failed: sql<string>`count(*) filter (where ${jobs.status} = 'failed')`,
      poolFailed: sql<string>`count(*) filter (where ${jobs.status} = 'failed' and ${jobs.userId} is null)`,
    })
    .from(jobs);
  return {
    unfinished: Number(row?.unfinished ?? 0),
    failed: Number(row?.failed ?? 0),
    poolFailed: Number(row?.poolFailed ?? 0),
  };
}
