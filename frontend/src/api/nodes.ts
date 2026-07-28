// /api/nodes/* (ARCHITECTURE.md §8) — browse tree, create/rename/move/delete nodes.
// Listing and creating are scoped to a space (DESIGN.md §3): `parentId: null` means the root of
// that space, not the root of everything the member owns.
import { api } from '@/api/client';
import type {
  BreadcrumbItem,
  FileNode,
  FileVersion,
  SearchFilters,
  SearchResults,
  TrashEntry,
} from '@/types/files';

export function listNodes(spaceId: string, parentId: string | null): Promise<FileNode[]> {
  const params = new URLSearchParams({ spaceId });
  if (parentId) params.set('parentId', parentId);
  return api.get<{ nodes: FileNode[] }>(`/nodes?${params.toString()}`).then((res) => res.nodes);
}

export function getNode(id: string): Promise<FileNode> {
  return api.get<{ node: FileNode }>(`/nodes/${id}`).then((res) => res.node);
}

export function getBreadcrumb(id: string): Promise<BreadcrumbItem[]> {
  return api.get<{ breadcrumb: BreadcrumbItem[] }>(`/nodes/${id}/breadcrumb`).then((res) => res.breadcrumb);
}

export function createFolder(spaceId: string, parentId: string | null, name: string): Promise<FileNode> {
  return api.post<{ node: FileNode }>('/nodes', { spaceId, parentId, name }).then((res) => res.node);
}

export function renameNode(id: string, name: string): Promise<FileNode> {
  return api.patch<{ node: FileNode }>(`/nodes/${id}`, { name }).then((res) => res.node);
}

export function moveNode(id: string, spaceId: string, parentId: string | null): Promise<FileNode> {
  return api.patch<{ node: FileNode }>(`/nodes/${id}`, { spaceId, parentId }).then((res) => res.node);
}

/**
 * Deleting means **moving to the trash** now (DESIGN.md §4.6). Same call, same route — from the
 * member's side this is still "delete this", and it is what they asked for; the difference is that it
 * can be undone until the retention window closes.
 */
export function deleteNode(id: string): Promise<void> {
  return api.delete(`/nodes/${id}`);
}

export function listTrash(): Promise<TrashEntry[]> {
  return api.get<{ trash: TrashEntry[] }>('/nodes/trash').then((res) => res.trash);
}

export function restoreNode(id: string): Promise<FileNode> {
  return api.post<{ node: FileNode }>(`/nodes/${id}/restore`).then((res) => res.node);
}

/** The irreversible one. Only ever valid for something already in the trash. */
export function purgeNode(id: string): Promise<void> {
  return api.delete(`/nodes/${id}?permanent=true`);
}

export function emptyTrash(): Promise<number> {
  return api.post<{ purged: number }>('/nodes/trash/empty').then((res) => res.purged);
}

export function bulkMove(
  ids: string[],
  targetSpaceId: string,
  targetParentId: string | null,
): Promise<FileNode[]> {
  return api
    .post<{ nodes: FileNode[] }>('/nodes/bulk-move', { ids, targetSpaceId, targetParentId })
    .then((res) => res.nodes);
}

export function bulkDelete(ids: string[]): Promise<void> {
  return api.post('/nodes/bulk-delete', { ids });
}

/**
 * Every folder in one space, flat. The backend answers this in a single query (`foldersOnly=true`)
 * rather than the breadth-first walk this used to do — MoveDialog's picker needs the whole tree at
 * once, and one round trip beats one per level on a free-tier database (ARCHITECTURE.md §10).
 */
export function listAllFolders(spaceId: string): Promise<FileNode[]> {
  const params = new URLSearchParams({ spaceId, foldersOnly: 'true' });
  return api.get<{ nodes: FileNode[] }>(`/nodes?${params.toString()}`).then((res) => res.nodes);
}

/**
 * Search across the member's own tree, and the three lenses (DESIGN.md §4.8).
 *
 * One endpoint for both because a lens *is* a filter set — passing `lens` supplies the defaults and any
 * explicit filter overrides it, so "recent, but only images" is one call rather than a second concept.
 * Omitting `spaceId` searches every space the member owns, which is what makes it a *global* search.
 */
export function searchNodes(filters: SearchFilters): Promise<SearchResults> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    // Empty strings are dropped rather than sent: `name=` would be a filter the server has to decide the
    // meaning of, and "no filter" is what the caller meant.
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return api.get<SearchResults>(`/nodes/search?${params.toString()}`);
}

export function listVersions(id: string): Promise<FileVersion[]> {
  return api.get<{ versions: FileVersion[] }>(`/nodes/${id}/versions`).then((res) => res.versions);
}

/**
 * Puts an older version back as the current file. What was current becomes a version of it, so this is
 * itself undoable — looking through history can never destroy anything (DESIGN.md §4.7).
 */
export function restoreVersion(id: string, versionId: string): Promise<FileNode> {
  return api
    .post<{ node: FileNode }>(`/nodes/${id}/versions/${versionId}/restore`)
    .then((res) => res.node);
}

export interface CopyOutcome {
  node: FileNode;
  /** Files queued for copying — the bytes are still on their way when this returns. */
  files: number;
  /** Files left out because a failed upload left them holding nothing. */
  skipped: number;
}

/**
 * Copies a node. Omitting the destination duplicates it where it is, which is the common case.
 *
 * The reply is `202`: the rows exist but the bytes do not. A copy is a queued re-upload — it spends the
 * space twice, and the new file is `pending` until the queue has moved it (DESIGN.md §4.8).
 */
export function copyNode(
  id: string,
  destination?: { targetSpaceId?: string; targetParentId?: string | null },
): Promise<CopyOutcome> {
  return api.post<CopyOutcome>(`/nodes/${id}/copy`, destination ?? {});
}

export function setStarred(id: string, starred: boolean): Promise<FileNode> {
  return api.post<{ node: FileNode }>(`/nodes/${id}/star`, { starred }).then((res) => res.node);
}

/**
 * Resolves a relative folder path, creating what's missing — what a folder drop needs before it can
 * upload anything (DESIGN.md §4.7). Idempotent, so dropping the same directory twice merges into it.
 */
export function ensureFolderPath(
  spaceId: string,
  parentId: string | null,
  path: string[],
): Promise<FileNode> {
  return api
    .post<{ node: FileNode }>('/nodes/folder-path', { spaceId, parentId, path })
    .then((res) => res.node);
}

/**
 * Drops a node left behind by a failed upload.
 *
 * Distinct from {@link deleteNode}, which trashes: a failed upload is a record that something didn't
 * happen rather than something the member has, so it goes without a stop in the Trash.
 */
export function discardFailedUpload(id: string): Promise<void> {
  return api.post(`/nodes/${id}/discard`);
}
