// Job status mirror for the UI progress view (ARCHITECTURE.md §4 `jobs`, §8 `/api/jobs/*`,
// Screens.md Screen 8 activity panel). `jobs` has no direct owner column, so scoping to the
// current user goes through the node it belongs to (golden rule §2 #4 — never return another
// user's job).
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { jobs, nodes } from '@/db/schema';
import { NotFoundError } from '@/lib/errors';

const jobColumns = {
  id: jobs.id,
  type: jobs.type,
  nodeId: jobs.nodeId,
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
    .innerJoin(nodes, eq(jobs.nodeId, nodes.id))
    .where(eq(nodes.ownerUserId, ownerUserId))
    .orderBy(desc(jobs.updatedAt));
}

export async function getJobForUser(ownerUserId: string, jobId: string) {
  const [job] = await db
    .select(jobColumns)
    .from(jobs)
    .innerJoin(nodes, eq(jobs.nodeId, nodes.id))
    .where(and(eq(jobs.id, jobId), eq(nodes.ownerUserId, ownerUserId)))
    .limit(1);
  if (!job) throw new NotFoundError('Job not found.');
  return job;
}
