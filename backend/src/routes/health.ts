// GET /api/health — no session, by necessity (src/services/health.ts explains why). Answers 200 when
// every check passes and 503 otherwise, the conventional shape a load balancer's or host's own health
// check already thresholds on without reading the body — the body is for a human or a monitor that
// wants to know *which* check failed.
import { Router } from 'express';
import { getHealthReport } from '@/services/health';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  try {
    const report = await getHealthReport();
    res.status(report.ok ? 200 : 503).json(report);
  } catch {
    // getHealthReport's own checks already catch what they can; this is the backstop for anything that
    // slips past it (AGENTS.md §12 "fail safe") — still no internals in the body.
    res.status(503).json({ ok: false, checks: {} });
  }
});
