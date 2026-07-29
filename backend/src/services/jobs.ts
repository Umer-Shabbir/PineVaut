// Job status mirror for the UI progress view (ARCHITECTURE.md §4 `jobs`, §8 `/api/jobs/*`,
// Screens.md Screen 8 activity panel).
//
// *This file used to scope to the session by joining through `jobs.node_id`*, on the reasoning that
// "`jobs` has no direct owner column". It has one now (migration `0010`), and the reason is not tidiness:
// a **failed upload leaves no node** (ARCHITECTURE.md §3 "Write" — nothing about a file the vault does not
// have is kept), so an inner join through the node made the row carrying the reason for the failure
// unreachable at the exact moment it was the only thing left to read. The join is still here for the
// *name*, and it is a left join for the same reason.
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { jobs, nodes } from '@/db/schema';
import { NotFoundError } from '@/lib/errors';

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
