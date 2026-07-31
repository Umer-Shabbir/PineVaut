// /api/audit — what the admin did (ARCHITECTURE.md §8, src/services/audit.ts, DESIGN.md §4.12).
//
// Read-only, and that is the whole surface. There is no route here to write a row and there never should be:
// entries are written by the handler that performed the action, from the service that knows it succeeded, so
// a row cannot exist for something that did not happen. There is likewise no delete — an audit log an admin
// can edit is not one. It is bounded by age instead, by the housekeeping pass (`trimAuditLog`).
//
// Admin-only. Note that this does *not* run against Screens.md Screen 14's rule about what the admin's
// interface may reveal: that rule is about a member's files, and the subject of every row here is an action
// the admin themselves took. `src/services/audit.ts` states the constraint that keeps the two apart.
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession } from '@/auth/middleware';
import * as auditService from '@/services/audit';

export const auditRouter = Router();
auditRouter.use(requireSession, requireAdmin);

/**
 * Paged, with the same bounds `GET /api/nodes/search` uses and for the same reason: the caller picks the page
 * size, the server picks the ceiling. `coerce`, because these arrive as query strings.
 */
const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});

auditRouter.get('/', async (req, res, next) => {
  try {
    const { limit, offset } = listQuerySchema.parse(req.query);
    const { total, rows } = await auditService.listAdminActions(limit, offset);
    res.json({
      // `total` travels beside the page so the screen can say "50 of 214" rather than implying there are 50.
      total,
      limit,
      offset,
      entries: rows.map((row) => ({
        id: row.id,
        actorUserId: row.actorUserId,
        actorName: row.actorName,
        action: row.action,
        subject: row.subject,
        detail: row.detail,
        occurredAt: row.occurredAt.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});
