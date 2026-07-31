// /api/jobs/* — job status/progress for the UI (ARCHITECTURE.md §8, Screens.md Screen 8). Scoped
// to the current user's own nodes (src/services/jobs.ts) — jobs will mostly sit at 'queued'
// until the job runner (out of scope) exists to process them.
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession } from '@/auth/middleware';
import { recordAdminAction } from '@/services/audit';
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

/**
 * The admin's pool-wide view of the queue, and the two things they can do to a row
 * (ARCHITECTURE.md §8, DESIGN.md §4.12).
 *
 * A sub-router mounted with `requireAdmin` rather than four checks written out, and registered **above**
 * `GET /:id` for the same Express ordering reason `/api/accounts/pool-health` carries: below it, `/all` would
 * be read as a job id and rejected as a malformed uuid.
 *
 * *Why this exists at all.* `/api/jobs` has always served the uploading member's own tray. There was no
 * pool-wide view, so a failed evacuation had no interface anywhere beyond the Drive keeping its `leaving`
 * pill — the same silent-failure shape §8 spent a whole section closing for the scheduled maintenance, left
 * open one queue over.
 *
 * **It carries no file names**, and that is a rule rather than an oversight: see `listAllJobs`.
 */
const adminJobsRouter = Router();
adminJobsRouter.use(requireAdmin);

const listQuerySchema = z.object({
  status: z.enum(['queued', 'active', 'failed', 'completed', 'unfinished']).optional(),
});

adminJobsRouter.get('/all', async (req, res, next) => {
  try {
    const { status } = listQuerySchema.parse(req.query);
    const rows = await jobsService.listAllJobs(status);
    res.json({
      jobs: rows.map((job) => ({
        id: job.id,
        type: job.type,
        subject: job.subject,
        ownerName: job.ownerName,
        status: job.status,
        progress: job.progress,
        message: job.message,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
        canCancel: job.canCancel,
        canRetry: job.canRetry,
        retryUnavailableReason: job.retryUnavailableReason,
      })),
      counts: await jobsService.countJobAttention(),
    });
  } catch (err) {
    next(err);
  }
});

adminJobsRouter.post('/:id/cancel', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const cancelled = await jobsService.cancelJob(id);
    await recordAdminAction(req.authUser!, {
      action: 'job.cancelled',
      subject: cancelled.subject ?? cancelled.type,
      detail:
        cancelled.type === 'account-evacuation'
          ? 'The departure was called off and the Drive stays in the pool.'
          : 'The job was stopped. A pass already running finishes on its own.',
    });
    res.status(202).json({ status: 'cancelled' });
  } catch (err) {
    next(err);
  }
});

adminJobsRouter.post('/:id/retry', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const retried = await jobsService.retryJob(id);
    await recordAdminAction(req.authUser!, {
      action: 'job.retried',
      subject: retried.subject ?? retried.type,
      detail: 'It was started again, measuring the pool as it is now rather than replaying the failed attempt.',
    });
    res.status(202).json({ status: 'queued' });
  } catch (err) {
    next(err);
  }
});

jobsRouter.use(adminJobsRouter);

jobsRouter.get('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const job = await jobsService.getJobForUser(req.authUser!.id, id);
    res.json({ job: toDto(job) });
  } catch (err) {
    next(err);
  }
});
