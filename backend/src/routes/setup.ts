// /api/setup — the first-run checklist on the Overview (ARCHITECTURE.md §9 "Deployment run-through",
// src/services/setup.ts). Admin-only, read-only except for the two self-attested items, which are
// ordinary settings writes through the existing /api/settings surface (services/settings.ts
// `consentScreenPublished`, `masterKeyBackedUp`) — this route has no write of its own.
import { Router } from 'express';
import { requireAdmin, requireSession } from '@/auth/middleware';
import { getSetupChecklist } from '@/services/setup';

export const setupRouter = Router();

setupRouter.use(requireSession, requireAdmin);

setupRouter.get('/', async (_req, res, next) => {
  try {
    res.json(await getSetupChecklist());
  } catch (err) {
    next(err);
  }
});
