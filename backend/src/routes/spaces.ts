// /api/spaces/* — a member's own named subdivisions of their allowance (DESIGN.md §3,
// ARCHITECTURE.md §8). Member-facing by definition: a space belongs to whoever is logged in, and
// there is no admin view of anyone's spaces (the admin sets the total, not how it's divided —
// DESIGN.md §4.4). Handlers stay thin; every check lives in src/services/spaces.ts.
import { Router } from 'express';
import { z } from 'zod';
import { requireSession } from '@/auth/middleware';
import * as spacesService from '@/services/spaces';
import type { SpaceSummary } from '@/services/spaces';

export const spacesRouter = Router();
spacesRouter.use(requireSession);

function toDto(space: SpaceSummary) {
  return {
    id: space.id,
    name: space.name,
    allowanceBytes: space.allowanceBytes,
    usedBytes: space.usedBytes,
    itemCount: space.itemCount,
    createdAt: space.createdAt.toISOString(),
  };
}

spacesRouter.get('/', async (req, res, next) => {
  try {
    // A member always has somewhere to put files, even if their account predates spaces or a
    // create failed halfway (src/services/spaces.ts). Browsing must never land on "no spaces".
    await spacesService.ensureStarterSpace(req.authUser!.id);
    const spaces = await spacesService.listSpaces(req.authUser!.id);
    res.json({ spaces: spaces.map(toDto) });
  } catch (err) {
    next(err);
  }
});

// `allowanceBytes: null` is meaningful and different from omitting it — it's how a member says
// "no sub-limit on this one" (ARCHITECTURE.md §4 `spaces`).
const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  allowanceBytes: z.number().int().positive().nullable().default(null),
});

spacesRouter.post('/', async (req, res, next) => {
  try {
    const body = createSchema.parse(req.body);
    const created = await spacesService.createSpace(req.authUser!.id, body.name, body.allowanceBytes);
    const [summary] = (await spacesService.listSpaces(req.authUser!.id)).filter((s) => s.id === created.id);
    res.status(201).json({ space: toDto(summary) });
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.uuid() });

const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    allowanceBytes: z.number().int().positive().nullable().optional(),
  })
  .refine((body) => body.name !== undefined || body.allowanceBytes !== undefined, {
    message: 'Provide a name and/or an allowance.',
  });

spacesRouter.patch('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const body = patchSchema.parse(req.body);
    await spacesService.updateSpace(req.authUser!.id, id, body);
    const [summary] = (await spacesService.listSpaces(req.authUser!.id)).filter((s) => s.id === id);
    res.json({ space: toDto(summary) });
  } catch (err) {
    next(err);
  }
});

spacesRouter.delete('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    await spacesService.deleteSpace(req.authUser!.id, id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
