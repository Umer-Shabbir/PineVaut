// /api/nodes/* — browse tree, get/rename/move/delete nodes (ARCHITECTURE.md §8). Every route
// authorizes the node against the session (golden rule §2 #4) — enforced inside
// src/services/nodes.ts, not here; handlers stay thin (AGENTS.md §4).
//
// Listing and creating are scoped by `spaceId` (DESIGN.md §3): a node reference alone no longer
// says where in the member's own storage it sits. Reads of a single node still take just the id,
// because owning the node is the check that matters and the space comes back on the DTO.
import { Router } from 'express';
import { z } from 'zod';
import { requireSession } from '@/auth/middleware';
import { BadRequestError } from '@/lib/errors';
import * as nodesService from '@/services/nodes';
import type { NodeRow } from '@/services/nodes';

export const nodesRouter = Router();
nodesRouter.use(requireSession);

function toDto(node: NodeRow) {
  return {
    id: node.id,
    parentId: node.parentId,
    spaceId: node.spaceId,
    name: node.name,
    type: node.type,
    sizeBytes: node.sizeBytes,
    state: node.state,
    modifiedAt: node.updatedAt.toISOString(),
    mimeType: node.mimeType ?? undefined,
  };
}

const listQuerySchema = z.object({
  spaceId: z.uuid(),
  parentId: z.uuid().optional(),
  /** Ask for every folder in the space instead of one level — the move dialog's picker. */
  foldersOnly: z.enum(['true', 'false']).optional(),
});

nodesRouter.get('/', async (req, res, next) => {
  try {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new BadRequestError('A valid spaceId is required.');
    const { spaceId, parentId, foldersOnly } = parsed.data;

    const children =
      foldersOnly === 'true'
        ? await nodesService.listFolders(req.authUser!.id, spaceId)
        : await nodesService.listChildren(req.authUser!.id, spaceId, parentId ?? null);
    res.json({ nodes: children.map(toDto) });
  } catch (err) {
    next(err);
  }
});

/**
 * The member's trash (DESIGN.md §4.6).
 *
 * **Must stay above `GET /:id`.** Express matches in registration order, and below it `/trash` would
 * be read as a node id and rejected as a malformed uuid — the same ordering constraint
 * `GET /api/accounts/pool-health` carries, and the same reason.
 */
nodesRouter.get('/trash', async (req, res, next) => {
  try {
    const entries = await nodesService.listTrash(req.authUser!.id);
    res.json({
      trash: entries.map((entry) => ({
        node: toDto(entry.node),
        deletedAt: (entry.node.deletedAt ?? new Date()).toISOString(),
        fileCount: entry.fileCount,
        sizeBytes: entry.sizeBytes,
        purgeAfter: entry.purgeAfter,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/** Purges everything in the member's own trash. The only bulk irreversible act they have. */
nodesRouter.post('/trash/empty', async (req, res, next) => {
  try {
    res.json({ purged: await nodesService.emptyTrash(req.authUser!.id) });
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.uuid() });

nodesRouter.get('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const node = await nodesService.getOwnedNode(req.authUser!.id, id);
    res.json({ node: toDto(node) });
  } catch (err) {
    next(err);
  }
});

nodesRouter.get('/:id/breadcrumb', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const chain = await nodesService.getBreadcrumb(req.authUser!.id, id);
    res.json({ breadcrumb: chain.map((n) => ({ id: n.id, label: n.name })) });
  } catch (err) {
    next(err);
  }
});

const createFolderSchema = z.object({
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  name: z.string().trim().min(1).max(255),
});

nodesRouter.post('/', async (req, res, next) => {
  try {
    const body = createFolderSchema.parse(req.body);
    const node = await nodesService.createFolder(req.authUser!.id, body.spaceId, body.parentId, body.name);
    res.status(201).json({ node: toDto(node) });
  } catch (err) {
    next(err);
  }
});

// A move names its destination space explicitly. Omitting it means "stay where you are", which
// keeps a plain rename-and-reparent from silently relocating a file between spaces.
const patchNodeSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    parentId: z.uuid().nullable().optional(),
    spaceId: z.uuid().optional(),
  })
  .refine((body) => body.name !== undefined || body.parentId !== undefined || body.spaceId !== undefined, {
    message: 'Provide name, parentId and/or spaceId.',
  });

nodesRouter.patch('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const body = patchNodeSchema.parse(req.body);

    let node = await nodesService.getOwnedNode(req.authUser!.id, id);
    if (body.parentId !== undefined || body.spaceId !== undefined) {
      node = await nodesService.moveNode(
        req.authUser!.id,
        id,
        body.spaceId ?? node.spaceId,
        body.parentId !== undefined ? body.parentId : node.parentId,
      );
    }
    if (body.name !== undefined) {
      node = await nodesService.renameNode(req.authUser!.id, id, body.name);
    }
    res.json({ node: toDto(node) });
  } catch (err) {
    next(err);
  }
});

/**
 * Delete means **move to the trash** now (DESIGN.md §4.6), which is why this stays `DELETE /:id` with
 * the same `204`: it is what the member asked for, and the frontend needs no new verb for the ordinary
 * case. `?permanent=true` is the second act, and it only ever applies to something already in the
 * trash — `purgeNode` refuses a live node outright rather than treating the flag as a shortcut past
 * the safety net.
 */
const deleteQuerySchema = z.object({ permanent: z.enum(['true', 'false']).optional() });

nodesRouter.delete('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { permanent } = deleteQuerySchema.parse(req.query);

    if (permanent === 'true') await nodesService.purgeNode(req.authUser!.id, id);
    else await nodesService.trashNode(req.authUser!.id, id);

    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

nodesRouter.post('/:id/restore', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const node = await nodesService.restoreNode(req.authUser!.id, id);
    res.json({ node: toDto(node) });
  } catch (err) {
    next(err);
  }
});

const bulkMoveSchema = z.object({
  ids: z.array(z.uuid()).min(1),
  targetSpaceId: z.uuid(),
  targetParentId: z.uuid().nullable(),
});

nodesRouter.post('/bulk-move', async (req, res, next) => {
  try {
    const body = bulkMoveSchema.parse(req.body);
    const moved = await nodesService.bulkMove(
      req.authUser!.id,
      body.ids,
      body.targetSpaceId,
      body.targetParentId,
    );
    res.json({ nodes: moved.map(toDto) });
  } catch (err) {
    next(err);
  }
});

const bulkDeleteSchema = z.object({ ids: z.array(z.uuid()).min(1) });

// Keeps its name: from the member's side this is still "delete these", and it goes where a single
// delete goes — the trash. There is deliberately no bulk *permanent* delete; emptying the trash is the
// one bulk irreversible act, and it is reached from the screen that shows what is about to go.
nodesRouter.post('/bulk-delete', async (req, res, next) => {
  try {
    const body = bulkDeleteSchema.parse(req.body);
    await nodesService.bulkTrash(req.authUser!.id, body.ids);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
