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

nodesRouter.delete('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    await nodesService.deleteNode(req.authUser!.id, id);
    res.status(204).end();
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

nodesRouter.post('/bulk-delete', async (req, res, next) => {
  try {
    const body = bulkDeleteSchema.parse(req.body);
    await nodesService.bulkDelete(req.authUser!.id, body.ids);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
