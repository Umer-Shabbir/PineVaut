// /api/nodes/* (ARCHITECTURE.md §8) — browse tree, create/rename/move/delete nodes.
// Listing and creating are scoped to a space (DESIGN.md §3): `parentId: null` means the root of
// that space, not the root of everything the member owns.
import { api } from '@/api/client';
import type { BreadcrumbItem, FileNode } from '@/types/files';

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

export function deleteNode(id: string): Promise<void> {
  return api.delete(`/nodes/${id}`);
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
