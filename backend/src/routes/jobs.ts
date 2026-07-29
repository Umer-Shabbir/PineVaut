// /api/jobs/* — job status/progress for the UI (ARCHITECTURE.md §8, Screens.md Screen 8). Scoped
// to the current user's own nodes (src/services/jobs.ts) — jobs will mostly sit at 'queued'
// until the job runner (out of scope) exists to process them.
import { Router } from 'express';
import { z } from 'zod';
import { requireSession } from '@/auth/middleware';
import * as jobsService from '@/services/jobs';

export const jobsRouter = Router();
jobsRouter.use(requireSession);

function toDto(job: { id: string; type: string; nodeId: string | null; nodeName: string | null; status: string; progress: number | null; error: string | null; createdAt: Date; updatedAt: Date }) {
  return {
    id: job.id,
    type: job.type,
    nodeId: job.nodeId,
    nodeName: job.nodeName,
    status: job.status,
    progress: job.progress,
    error: job.error,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

jobsRouter.get('/', async (req, res, next) => {
  try {
    const rows = await jobsService.listJobsForUser(req.authUser!.id);
    res.json({ jobs: rows.map(toDto) });
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.uuid() });

jobsRouter.get('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const job = await jobsService.getJobForUser(req.authUser!.id, id);
    res.json({ job: toDto(job) });
  } catch (err) {
    next(err);
  }
});
