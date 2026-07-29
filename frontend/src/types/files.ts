export type NodeType = 'folder' | 'file';

/**
 * `pending` — the bytes are in, the server is still securing and replicating them (Screens.md
 * Screen 6 calls this the "working" phase). `error` — that finishing step failed; the row stays so
 * the member can see it and retry, but it holds nothing and counts against no allowance.
 */
/**
 * `error` is a **leftover**, not something the app produces.
 *
 * An unsuccessful upload leaves no row at all as of 2026-07-29 (ARCHITECTURE.md §3 "Write") — a file the
 * vault does not have is not in the index of what the vault has. A database migrated from before that
 * change can still hold rows in this state until the scheduled `reservation-sweep` clears them, which is
 * why the browser still renders one honestly rather than pretending it cannot happen.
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
  /** When the member starred it, or null (DESIGN.md §4.8). A date rather than a flag so Starred can sort. */
  starredAt: string | null;
  /**
   * Earlier versions of this file (DESIGN.md §4.7). Carried on the listing so a row offers "Version
   * history" only when there is history — a menu item that opens an empty dialog is how a feature stops
   * being trusted. Always 0 for a folder.
   */
  versionCount: number;
}

/** A search hit: the node plus the folder path it sits in, which is what makes a global result readable. */
export interface SearchHit extends FileNode {
  /** `Photos/Corfu 2024`, or `''` at the root of its space. */
  path: string;
}

export interface SearchResults {
  results: SearchHit[];
  /** Matches in total, so the UI can say "showing 50 of 214" rather than implying it found 50. */
  total: number;
}

/** The three read-only lenses over the same tree (DESIGN.md §4.8). */
export type LensKind = 'recent' | 'starred' | 'large';

/**
 * Everything the search panel can ask for. All optional: an empty filter set is a valid query — it is
 * what a lens on its own is.
 */
export interface SearchFilters {
  spaceId?: string;
  lens?: LensKind;
  name?: string;
  type?: NodeType;
  minBytes?: number;
  maxBytes?: number;
  /** ISO dates. Inclusive at both ends, on the node's modified date. */
  modifiedAfter?: string;
  modifiedBefore?: string;
  sort?: 'name' | 'modified' | 'size' | 'starred';
  direction?: SortDirection;
  limit?: number;
  offset?: number;
}

/** One superseded copy of a file (DESIGN.md §4.7). */
export interface FileVersion {
  id: string;
  sizeBytes: number | null;
  mimeType?: string;
  /** When this content was uploaded — what the member recognises it by. */
  createdAt: string;
  /** When it stopped being the current contents. */
  supersededAt: string;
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
