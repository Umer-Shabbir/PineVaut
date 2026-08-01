// /api/nodes/* — browse tree, get/rename/move/delete nodes (ARCHITECTURE.md §8). Every route
// authorizes the node against the session (golden rule §2 #4) — enforced inside
// src/services/nodes.ts, not here; handlers stay thin (AGENTS.md §4).
//
// Listing and creating are scoped by `spaceId` (DESIGN.md §3): a node reference alone no longer
// says where in the member's own storage it sits. Reads of a single node still take just the id,
// because owning the node is the check that matters and the space comes back on the DTO.
import { Router } from 'express';
import { z } from 'zod';
import { denyWhenMaintenanceMode, denyWhenReadOnly, requireSession } from '@/auth/middleware';
import { BadRequestError } from '@/lib/errors';
import * as nodesService from '@/services/nodes';
import * as searchService from '@/services/nodeSearch';
import { copyNode } from '@/services/nodeCopy';
import type { NodeRow } from '@/services/nodes';

export const nodesRouter = Router();
nodesRouter.use(requireSession);

// Four routes on this router change what the pool is holding, and those four are the ones a read-only
// member is refused (`denyWhenReadOnly`, DESIGN.md §4.12): POST /:id/copy, POST /trash/empty,
// DELETE /:id (trash, and purge under ?permanent=true) and POST /bulk-delete.
//
// Named as a list rather than applied to the whole router, because the omissions are the decision:
// renaming, moving, creating a folder, starring, restoring from the trash and restoring a version all
// stay available. None of them can cost anybody a file, and a read-only mode that blocked organising a
// folder would be a different, worse feature. The fifth byte-changing route is the upload, which is not
// on this router and applies the same refusal by hand (src/routes/upload.ts).
//
// `denyWhenMaintenanceMode` sits beside `denyWhenReadOnly` on the same four routes — the household-wide
// sibling of the same refusal (`settings.maintenanceMode`, src/services/settings.ts), applying to every
// member including the admin.

function toDto(node: NodeRow, versionCount = 0) {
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
    /** Null when not starred, so the frontend needs no separate boolean (DESIGN.md §4.8). */
    starredAt: node.starredAt?.toISOString() ?? null,
    /**
     * How many earlier versions this file has (DESIGN.md §4.7). Carried on the listing so the row can
     * offer "Versions" only when there is something to show — a menu item that opens an empty dialog is
     * how a feature stops being trusted.
     */
    versionCount,
  };
}

/** Attaches version counts to a listing in one extra query rather than one per row. */
async function toDtos(ownerUserId: string, rows: NodeRow[]) {
  const files = rows.filter((n) => n.type === 'file').map((n) => n.id);
  const counts = await nodesService.countVersionsFor(ownerUserId, files);
  return rows.map((node) => toDto(node, counts.get(node.id) ?? 0));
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
    res.json({ nodes: await toDtos(req.authUser!.id, children) });
  } catch (err) {
    next(err);
  }
});

/**
 * Search and the three lenses (DESIGN.md §4.8, `src/services/nodeSearch.ts`).
 *
 * **Must stay above `GET /:id`**, like `/trash` below and for the same reason.
 *
 * A `lens` and the individual filters are deliberately the same endpoint: a lens *is* a filter set, and
 * two endpoints would mean two definitions of "recent" that could drift. Passing both is allowed — the
 * lens supplies the defaults and anything explicit overrides it, which is what "recent, but only images"
 * needs.
 */
const searchQuerySchema = z.object({
  spaceId: z.uuid().optional(),
  lens: z.enum(['recent', 'starred', 'large']).optional(),
  name: z.string().trim().max(255).optional(),
  type: z.enum(['file', 'folder']).optional(),
  minBytes: z.coerce.number().int().min(0).optional(),
  maxBytes: z.coerce.number().int().min(0).optional(),
  modifiedAfter: z.coerce.date().optional(),
  modifiedBefore: z.coerce.date().optional(),
  starred: z.enum(['true', 'false']).optional(),
  sort: z.enum(['name', 'modified', 'size', 'starred']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

nodesRouter.get('/search', async (req, res, next) => {
  try {
    const q = searchQuerySchema.parse(req.query);
    const base = q.lens ? searchService.lensQuery(q.lens, q.spaceId) : {};

    const results = await searchService.searchNodes(req.authUser!.id, {
      ...base,
      spaceId: q.spaceId ?? base.spaceId,
      name: q.name || undefined,
      type: q.type ?? base.type,
      minBytes: q.minBytes,
      maxBytes: q.maxBytes,
      modifiedAfter: q.modifiedAfter,
      modifiedBefore: q.modifiedBefore,
      starred: q.starred === 'true' ? true : base.starred,
      sort: q.sort ?? base.sort,
      direction: q.direction ?? base.direction,
      limit: q.limit,
      offset: q.offset,
    });

    const counts = await nodesService.countVersionsFor(
      req.authUser!.id,
      results.hits.filter((h) => h.node.type === 'file').map((h) => h.node.id),
    );
    res.json({
      total: results.total,
      results: results.hits.map((hit) => ({
        ...toDto(hit.node, counts.get(hit.node.id) ?? 0),
        path: hit.path,
      })),
    });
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
nodesRouter.post('/trash/empty', denyWhenReadOnly, denyWhenMaintenanceMode, async (req, res, next) => {
  try {
    res.json({ purged: await nodesService.emptyTrash(req.authUser!.id) });
  } catch (err) {
    next(err);
  }
});

/**
 * Resolves a relative folder path, creating what doesn't exist — what a **folder upload** needs
 * (DESIGN.md §4.7). Above `GET /:id` and `POST /` alike so the literal path segment wins.
 */
const folderPathSchema = z.object({
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  path: z.array(z.string().trim().min(1).max(255)).min(1).max(32),
});

nodesRouter.post('/folder-path', async (req, res, next) => {
  try {
    const body = folderPathSchema.parse(req.body);
    const node = await nodesService.ensureFolderPath(
      req.authUser!.id,
      body.spaceId,
      body.parentId,
      body.path,
    );
    // `null` is unreachable for a non-empty path, which the schema requires; narrowed rather than
    // asserted so a future caller passing `[]` gets an answer instead of a crash.
    res.json({ node: node ? toDto(node) : null });
  } catch (err) {
    next(err);
  }
});

const idParamSchema = z.object({ id: z.uuid() });

nodesRouter.get('/:id', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const node = await nodesService.getOwnedNode(req.authUser!.id, id);
    const counts = await nodesService.countVersionsFor(req.authUser!.id, node.type === 'file' ? [id] : []);
    res.json({ node: toDto(node, counts.get(id) ?? 0) });
  } catch (err) {
    next(err);
  }
});

// ── Versions (DESIGN.md §4.7) ───────────────────────────────────────────────

nodesRouter.get('/:id/versions', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const versions = await nodesService.listVersions(req.authUser!.id, id);
    res.json({
      versions: versions.map((version) => ({
        id: version.id,
        sizeBytes: version.sizeBytes,
        mimeType: version.mimeType ?? undefined,
        /** When this content was uploaded — what the member recognises it by. */
        createdAt: version.createdAt.toISOString(),
        /** When it stopped being the current contents. */
        supersededAt: version.updatedAt.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});

const versionParamsSchema = z.object({ id: z.uuid(), versionId: z.uuid() });

nodesRouter.post('/:id/versions/:versionId/restore', async (req, res, next) => {
  try {
    const { id, versionId } = versionParamsSchema.parse(req.params);
    const node = await nodesService.restoreVersion(req.authUser!.id, id, versionId);
    res.json({ node: toDto(node) });
  } catch (err) {
    next(err);
  }
});

/**
 * Copies a node (DESIGN.md §4.8). Answers `202`, not `201`: the rows exist by the time this returns but
 * the bytes do not — a copy is a queued re-upload (`src/services/nodeCopy.ts`), so the file it names is
 * `pending` and the member watches it finish in the activity panel exactly as they would an upload.
 */
const copySchema = z.object({
  targetSpaceId: z.uuid().optional(),
  targetParentId: z.uuid().nullable().optional(),
});

nodesRouter.post('/:id/copy', denyWhenReadOnly, denyWhenMaintenanceMode, async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const body = copySchema.parse(req.body);
    const source = await nodesService.getOwnedNode(req.authUser!.id, id);

    // Omitting both means "duplicate it where it is", which is the common case and the one that would be
    // most annoying to have to spell out.
    const outcome = await copyNode(
      req.authUser!.id,
      id,
      body.targetSpaceId ?? source.spaceId,
      body.targetParentId !== undefined ? body.targetParentId : source.parentId,
    );
    res.status(202).json({ node: toDto(outcome.node), files: outcome.files, skipped: outcome.skipped });
  } catch (err) {
    next(err);
  }
});

const starSchema = z.object({ starred: z.boolean() });

nodesRouter.post('/:id/star', async (req, res, next) => {
  try {
    const { id } = idParamSchema.parse(req.params);
    const { starred } = starSchema.parse(req.body);
    const node = await nodesService.setStarred(req.authUser!.id, id, starred);
    res.json({ node: toDto(node) });
  } catch (err) {
    next(err);
  }
});

/*
 * `POST /:id/discard` was here until 2026-07-29, and it is gone rather than kept because the state it
 * operated on can no longer exist. It removed a node left behind in `error` by a failed upload; a failed
 * upload now leaves no node at all (`src/services/upload.ts` `failUpload`, ARCHITECTURE.md §3 "Write"),
 * so there is nothing for a member to discard. Leftovers in a database migrated from before that change
 * are cleared by `reservation-sweep` (§8) rather than by a route nothing would call.
 */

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

nodesRouter.delete('/:id', denyWhenReadOnly, denyWhenMaintenanceMode, async (req, res, next) => {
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
nodesRouter.post('/bulk-delete', denyWhenReadOnly, denyWhenMaintenanceMode, async (req, res, next) => {
  try {
    const body = bulkDeleteSchema.parse(req.body);
    await nodesService.bulkTrash(req.authUser!.id, body.ids);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
