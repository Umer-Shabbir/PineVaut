// /api/reports/* — the storage report (ARCHITECTURE.md §8, src/services/storageReport.ts, DESIGN.md §4.12).
//
// Admin-only, and read-only: every figure it returns is either sampled by the `capacity-refresh` housekeeping
// task or derived from rows that already exist (`activity_log`, `chunk_locations.placed_ms`). Nothing here
// triggers work — asking for a report must never cost a Drive call, or an admin refreshing a chart would be
// spending the household's Google quota (AGENTS.md §2 #8).
//
// It carries no file names and no per-member figures at all: the series are per *Drive*, and the upload rate
// is a pool-wide count. Screens.md Screen 14's rule holds by construction rather than by filtering.
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession } from '@/auth/middleware';
import * as storageReport from '@/services/storageReport';

export const reportsRouter = Router();
reportsRouter.use(requireSession, requireAdmin);

/**
 * The window, in days. Bounded at a year because that is what `trimStorageSamples` keeps — asking for more
 * would return a period the data cannot cover and read as "nothing happened before then".
 */
const windowQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

reportsRouter.get('/storage', async (req, res, next) => {
  try {
    const { days } = windowQuerySchema.parse(req.query);
    res.json(await storageReport.getStorageReport(days));
  } catch (err) {
    next(err);
  }
});
