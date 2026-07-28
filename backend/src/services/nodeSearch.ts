// Search over a member's own tree, and the read-only lenses built on the same query
// (DESIGN.md §4.8, ARCHITECTURE.md §8 `GET /api/nodes/search`).
//
// **Why this can exist at all is a security-model fact, not a convenience.** File *metadata* — names,
// sizes, types, dates — is plaintext in Postgres under Model 2 (ARCHITECTURE.md §6), so matching on it
// is an ordinary indexed query. Under Model 3 it could not be: §6 lists "no server-side previews/search"
// among that model's costs, and this file is one of the two features that would have to go. Recorded
// here so the constraint is remembered at the place that would have to be deleted rather than only in
// the doc that predicts it.
//
// Every query is scoped to `ownerUserId` and passes through the same `live` clause the rest of the tree
// uses, so a search can never surface another member's node, a trashed one, or a superseded version
// (golden rule §2 #4). A space id is authorized through the owner exactly as everywhere else — an
// unowned one resolves to NotFound, never to a filtered-empty result.
import { and, asc, desc, eq, gte, ilike, isNotNull, lte, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { nodes } from '@/db/schema';
import { liveNodes, type NodeRow } from '@/services/nodes';
import { getOwnedSpace } from '@/services/spaces';

export type SearchSort = 'name' | 'modified' | 'size' | 'starred';
export type SearchDirection = 'asc' | 'desc';

export interface SearchQuery {
  /** One space, or every space the member owns when omitted — a global search is the point (§4.8). */
  spaceId?: string;
  /** Substring of the name, case-insensitive. */
  name?: string;
  type?: 'file' | 'folder';
  minBytes?: number;
  maxBytes?: number;
  modifiedAfter?: Date;
  modifiedBefore?: Date;
  /** Only starred nodes — the Starred lens is this filter and nothing else. */
  starred?: boolean;
  sort?: SearchSort;
  direction?: SearchDirection;
  limit?: number;
  offset?: number;
}

export interface SearchHit {
  node: NodeRow;
  /**
   * The folder path this sits in, without the node's own name — `Photos/2024/Corfu`, or `''` at the root
   * of its space. A global search that only gave names would be unusable: two `IMG_0431.jpg` results
   * would be indistinguishable, and there would be no way to tell which one to open.
   */
  path: string;
}

export interface SearchResults {
  hits: SearchHit[];
  /** Matches in total, so the UI can say "showing 50 of 214" rather than implying it found 50. */
  total: number;
}

/** Hard ceiling on one page, whatever the caller asks for. */
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

/**
 * Escapes the two characters that mean something to `LIKE`, plus the escape character itself.
 *
 * Without this, searching for `report_2024` matches `report-2024` and `reportX2024` (`_` is any single
 * character), and a search for `%` matches the member's entire tree. Neither is a security problem — the
 * results are all their own rows — but both are wrong answers, and the `%` case looks like the filter
 * being ignored.
 */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function buildFilters(ownerUserId: string, query: SearchQuery): SQL[] {
  const filters: SQL[] = [eq(nodes.ownerUserId, ownerUserId)];
  const liveClause = liveNodes;
  if (liveClause) filters.push(liveClause);

  if (query.spaceId) filters.push(eq(nodes.spaceId, query.spaceId));
  if (query.name) filters.push(ilike(nodes.name, `%${escapeLike(query.name)}%`));
  if (query.type) filters.push(eq(nodes.type, query.type));
  if (query.starred) filters.push(isNotNull(nodes.starredAt));

  // A size filter is inherently about files: a folder's `size_bytes` is null, so `>= 0` would drop every
  // folder from the results with nothing saying why. Asking for a size range is asking about files, and
  // saying so explicitly is clearer than letting a NULL comparison decide it.
  if (query.minBytes !== undefined) {
    filters.push(eq(nodes.type, 'file'), gte(nodes.sizeBytes, query.minBytes));
  }
  if (query.maxBytes !== undefined) {
    filters.push(eq(nodes.type, 'file'), lte(nodes.sizeBytes, query.maxBytes));
  }

  if (query.modifiedAfter) filters.push(gte(nodes.updatedAt, query.modifiedAfter));
  if (query.modifiedBefore) filters.push(lte(nodes.updatedAt, query.modifiedBefore));

  return filters;
}

function orderFor(query: SearchQuery) {
  const direction = query.direction ?? (query.sort === 'name' ? 'asc' : 'desc');
  const wrap = direction === 'asc' ? asc : desc;
  switch (query.sort) {
    case 'size':
      return [wrap(nodes.sizeBytes), asc(nodes.name)];
    case 'starred':
      return [wrap(nodes.starredAt), asc(nodes.name)];
    case 'name':
      return [wrap(nodes.name)];
    default:
      // "Recent" is this, and it is also the sensible default for a name search: of two files called
      // `invoice.pdf`, the one touched this morning is almost always the one being looked for.
      return [wrap(nodes.updatedAt), asc(nodes.name)];
  }
}

/**
 * One page of matches, plus the total.
 *
 * The count is a second query rather than a window function, because the two want different things: the
 * page needs the rows and the total needs no rows at all, and a `count(*) over ()` on every row of a
 * large result is the more expensive of the two on a free-tier database.
 */
export async function searchNodes(ownerUserId: string, query: SearchQuery): Promise<SearchResults> {
  if (query.spaceId) await getOwnedSpace(ownerUserId, query.spaceId);

  const filters = buildFilters(ownerUserId, query);
  const limit = Math.min(query.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
  const offset = Math.max(query.offset ?? 0, 0);

  const rows = await db
    .select()
    .from(nodes)
    .where(and(...filters))
    .orderBy(...orderFor(query))
    .limit(limit)
    .offset(offset);

  const [totals] = await db
    .select({ total: sql<string>`count(*)` })
    .from(nodes)
    .where(and(...filters));

  return { hits: await withPaths(ownerUserId, rows), total: Number(totals?.total ?? 0) };
}

/**
 * Attaches each hit's folder path.
 *
 * One query for every folder the member owns, then the paths are walked in memory. That is deliberately
 * the crude version: at this app's scale (AGENTS.md §1, ~2-6 users) a household's whole folder list is a
 * few hundred short rows, and the alternative — a recursive CTE per result, or a round trip per ancestor
 * — costs far more than it saves against a database with Neon's latency (ARCHITECTURE.md §10).
 *
 * Only ever the *requesting member's* folders, so a path can't be assembled through someone else's row
 * even if a parent id somehow pointed at one.
 */
async function withPaths(ownerUserId: string, rows: NodeRow[]): Promise<SearchHit[]> {
  if (rows.length === 0) return [];

  const folders = await db
    .select({ id: nodes.id, name: nodes.name, parentId: nodes.parentId })
    .from(nodes)
    .where(and(eq(nodes.ownerUserId, ownerUserId), eq(nodes.type, 'folder')));
  const byId = new Map(folders.map((f) => [f.id, f]));

  return rows.map((node) => {
    const segments: string[] = [];
    // Bounded by the number of folders: a cycle in `parent_id` is impossible through the API (moveNode
    // refuses one) but a walk that trusted the data could hang, and a loop that cannot is free.
    for (let id = node.parentId, hops = 0; id !== null && hops <= byId.size; hops += 1) {
      const folder = byId.get(id);
      if (!folder) break;
      segments.unshift(folder.name);
      id = folder.parentId;
    }
    return { node, path: segments.join('/') };
  });
}

/**
 * The three lenses, as one query each over the same tree (DESIGN.md §4.8).
 *
 * They are not new storage and not a new concept — `recent` is "sort by modified", `starred` is "where
 * starred", `large` is "sort by size, files only". Named here rather than left to the frontend to
 * assemble so the definition of "recent" lives on one side of the boundary (AGENTS.md §2 #10) and every
 * client agrees what the lens means.
 */
export type LensKind = 'recent' | 'starred' | 'large';

export function lensQuery(kind: LensKind, spaceId?: string): SearchQuery {
  switch (kind) {
    case 'starred':
      return { spaceId, starred: true, sort: 'starred', direction: 'desc' };
    case 'large':
      return { spaceId, type: 'file', sort: 'size', direction: 'desc' };
    default:
      return { spaceId, sort: 'modified', direction: 'desc' };
  }
}

