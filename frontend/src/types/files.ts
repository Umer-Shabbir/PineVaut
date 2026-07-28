export type NodeType = 'folder' | 'file';

/**
 * `pending` — the bytes are in, the server is still securing and replicating them (Screens.md
 * Screen 6 calls this the "working" phase). `error` — that finishing step failed; the row stays so
 * the member can see it and retry, but it holds nothing and counts against no allowance.
 */
export type NodeState = 'pending' | 'ready' | 'error';

export interface FileNode {
  id: string;
  parentId: string | null;
  /** Which of the member's own spaces this lives in (DESIGN.md §3). */
  spaceId: string;
  name: string;
  type: NodeType;
  /** null for folders — folders don't carry a size of their own. */
  sizeBytes: number | null;
  state: NodeState;
  modifiedAt: string;
  mimeType?: string;
}

/**
 * One thing the member deleted, as the trash lists it (DESIGN.md §4.6).
 *
 * One entry per *act*, not per row: a folder deleted with fifty files in it is one thing they did and
 * one thing they can undo, so the server returns only the trash roots and rolls the contents up into
 * the two figures below.
 */
export interface TrashEntry {
  node: FileNode;
  deletedAt: string;
  /** Files inside it, itself included if it is one. */
  fileCount: number;
  /** What it is still holding — and still being charged for, until it is purged. */
  sizeBytes: number;
  /** When maintenance will remove it for good, from the household's retention setting. */
  purgeAfter: string;
}

export type SortField = 'name' | 'sizeBytes' | 'modifiedAt';
export type SortDirection = 'asc' | 'desc';

export interface BreadcrumbItem {
  id: string | null;
  label: string;
}
