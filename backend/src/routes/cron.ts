// /api/cron/* — the one endpoint an external scheduler calls (ARCHITECTURE.md §9). There is no cron
// product involved: a free pinger (cron-job.org, a scheduled GitHub Actions workflow) hits this every
// few minutes, which both wakes an idle-slept instance and queues whatever maintenance is due.
//
// It is deliberately not part of the session-authenticated API. No user is behind it, so it
// authenticates on a shared secret instead — and because that is a weaker thing than a session, the
// handler does as little as possible: verify, enqueue, answer. All the actual work is on the queue
// (golden rule §2 #7), which also means a pinger with a short timeout can't half-run anything.
import { Router } from 'express';
import { config } from '@/lib/config';
import { verifyCronSecret } from '@/lib/cronAuth';
import { NotConfiguredError, UnauthorizedError } from '@/lib/errors';
import { HOUSEKEEPING_TASKS, QUEUE_HOUSEKEEPING, enqueue } from '@/jobs/queue';

export const cronRouter = Router();

/**
 * Queues the due maintenance (src/jobs/housekeeping.ts). Answers what it queued and nothing else — no
 * counts from the last run, no account names, nothing that would make this endpoint worth probing.
 */
cronRouter.post('/housekeeping', async (req, res, next) => {
  try {
    // A server without the secret set refuses outright rather than running unauthenticated. Reported
    // as "not configured" because that is what it is; the message names the variable, never a value
    // (AGENTS.md §2 #5).
    if (!config.cronSecret) {
      throw new NotConfiguredError('Scheduled housekeeping needs CRON_SECRET to be configured.');
    }

    if (!verifyCronSecret(req.header('authorization'), config.cronSecret)) {
      throw new UnauthorizedError('That is not a valid scheduling credential.');
    }

    const queued: string[] = [];
    for (const task of HOUSEKEEPING_TASKS) {
      if ((await enqueue(QUEUE_HOUSEKEEPING, { task })) !== null) queued.push(task);
    }

    // 202, not 200: nothing has been done yet by the time this answers, only scheduled. An empty list
    // means the job runner isn't attached — worth the pinger seeing rather than a bare success.
    res.status(202).json({ queued });
  } catch (err) {
    next(err);
  }
});
