// Covers search and the three lenses (src/services/nodeSearch.ts, DESIGN.md §4.8).
//
// The risky part here is not the filtering, it is the **scoping** (AGENTS.md §12): a search is the one
// query in the app that deliberately does not start from a node id or a folder, so if it forgot
// `owner_user_id` it would be a way to read every name, size and date in the household — exactly the
// cross-member disclosure golden rule §2 #4 exists to prevent. It also has to exclude trashed rows and
// versions, or it surfaces things the member believes are gone or historical.
//
// Integration, against a real Postgres (ARCHITECTURE.md §9 "Running the tests"): needs
// `TEST_DATABASE_URL`.
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { activityLog, jobs, nodes, spaces, user, users } from '@/db/schema';
import { NotFoundError } from '@/lib/errors';
import * as nodesService from '@/services/nodes';
import { lensQuery, searchNodes } from '@/services/nodeSearch';
import { ensureStarterSpace } from '@/services/spaces';
import { reserveUpload } from '@/services/upload';
import { generateSealedDataKey } from '@/services/userKeys';

const ownerId = `test-${randomUUID()}`;
const strangerId = `test-${randomUUID()}`;
const ownerIds = [ownerId, strangerId];

let spaceId = '';
let otherSpaceId = '';
let strangerSpaceId = '';

/** Names chosen so each filter has something it alone matches. */
const ids: Record<string, string> = {};

async function createTestUser(id: string): Promise<string> {
  await db.insert(user).values({
    id,
    name: 'Search Test User',
    email: `${id}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id, role: 'member', quotaBytes: 100_000_000, dataKeySealed: generateSealedDataKey() });
  return (await ensureStarterSpace(id)).id;
}

async function storeFile(
  owner: string,
  space: string,
  parentId: string | null,
  name: string,
  sizeBytes: number,
  modifiedAt?: Date,
): Promise<string> {
  const { node } = await reserveUpload(owner, space, parentId, name, sizeBytes, 'text/plain');
  await db
    .update(nodes)
    .set({ state: 'ready', ...(modifiedAt ? { updatedAt: modifiedAt } : {}) })
    .where(eq(nodes.id, node.id));
  return node.id;
}

beforeAll(async () => {
  spaceId = await createTestUser(ownerId);
  strangerSpaceId = await createTestUser(strangerId);
  const [second] = await db
    .insert(spaces)
    .values({ ownerUserId: ownerId, name: `Archive ${randomUUID()}`, allowanceBytes: null })
    .returning();
  otherSpaceId = second.id;

  const photos = await nodesService.createFolder(ownerId, spaceId, null, 'Photos');
  const corfu = await nodesService.createFolder(ownerId, spaceId, photos.id, 'Corfu 2024');
  ids.photos = photos.id;
  ids.corfu = corfu.id;

  ids.small = await storeFile(ownerId, spaceId, corfu.id, 'beach.jpg', 500, new Date('2026-01-05T10:00:00Z'));
  ids.large = await storeFile(ownerId, spaceId, corfu.id, 'sunset.jpg', 5_000_000, new Date('2026-03-10T10:00:00Z'));
  ids.root = await storeFile(ownerId, spaceId, null, 'shopping list.txt', 200, new Date('2026-06-01T10:00:00Z'));
  ids.other = await storeFile(ownerId, otherSpaceId, null, 'beach notes.txt', 300, new Date('2026-02-01T10:00:00Z'));

  // Deliberately similar names in another member's tree — a search that forgot the owner would find these.
  await storeFile(strangerId, strangerSpaceId, null, 'beach.jpg', 700);

  ids.trashed = await storeFile(ownerId, spaceId, null, 'deleted beach.txt', 100);
  await nodesService.trashNode(ownerId, ids.trashed);

  ids.versionedCurrent = await storeFile(ownerId, spaceId, null, 'beach diary.txt', 100);
  const replacement = await reserveUpload(
    ownerId,
    spaceId,
    null,
    'beach diary.txt',
    150,
    'text/plain',
    'replace',
  );
  await db.update(nodes).set({ state: 'ready' }).where(eq(nodes.id, replacement.node.id));
  ids.versionedNew = replacement.node.id;

  await nodesService.setStarred(ownerId, ids.large, true);
});

afterAll(async () => {
  const owned = await db.select({ id: nodes.id }).from(nodes).where(inArray(nodes.ownerUserId, ownerIds));
  const nodeIds = owned.map((n) => n.id);
  if (nodeIds.length > 0) await db.delete(jobs).where(inArray(jobs.nodeId, nodeIds));
  await db.delete(activityLog).where(inArray(activityLog.userId, ownerIds));
  await db.delete(nodes).where(inArray(nodes.ownerUserId, ownerIds));
  await db.delete(spaces).where(inArray(spaces.ownerUserId, ownerIds));
  await db.delete(users).where(inArray(users.id, ownerIds));
  await db.delete(user).where(inArray(user.id, ownerIds));
  await pool.end();
});

function idsOf(results: Awaited<ReturnType<typeof searchNodes>>): string[] {
  return results.hits.map((h) => h.node.id);
}

describe('search — scoping', () => {
  it("never returns another member's node, however well the name matches", async () => {
    const mine = await searchNodes(ownerId, { name: 'beach' });
    const theirs = await searchNodes(strangerId, { name: 'beach' });

    expect(idsOf(mine)).toContain(ids.small);
    expect(idsOf(theirs)).not.toContain(ids.small);
    expect(idsOf(theirs)).toHaveLength(1);
  });

  it("refuses another member's space id rather than quietly returning nothing", async () => {
    // Returning an empty list would be a subtler failure: it would answer the question "does that space
    // exist" with a 200 (src/lib/errors.ts on the 404 both classes share).
    await expect(searchNodes(ownerId, { spaceId: strangerSpaceId })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('searches every space of the member’s when no space is named, and one when it is', async () => {
    const global = await searchNodes(ownerId, { name: 'beach' });
    expect(idsOf(global)).toContain(ids.other);

    const scoped = await searchNodes(ownerId, { spaceId, name: 'beach' });
    expect(idsOf(scoped)).not.toContain(ids.other);
    expect(idsOf(scoped)).toContain(ids.small);
  });

  it('excludes trashed rows and superseded versions', async () => {
    const results = await searchNodes(ownerId, { name: 'beach' });
    expect(idsOf(results)).not.toContain(ids.trashed);
    // The version is the row that was current before the replace; the file itself is still a hit.
    expect(idsOf(results)).not.toContain(ids.versionedCurrent);
    expect(idsOf(results)).toContain(ids.versionedNew);
  });
});

describe('search — filters', () => {
  it('matches a name case-insensitively, anywhere in it', async () => {
    const results = await searchNodes(ownerId, { spaceId, name: 'BEACH' });
    expect(idsOf(results)).toContain(ids.small);
  });

  it('treats LIKE wildcards in the query as literal characters', async () => {
    // `%` unescaped matches the member's whole tree, which reads as the filter being ignored; `_` matches
    // any single character, so `shopping_list` would match `shopping list` by accident.
    const percent = await searchNodes(ownerId, { spaceId, name: '%' });
    expect(percent.total).toBe(0);
    const underscore = await searchNodes(ownerId, { spaceId, name: 'shopping_list' });
    expect(underscore.total).toBe(0);
    const literal = await searchNodes(ownerId, { spaceId, name: 'shopping list' });
    expect(idsOf(literal)).toContain(ids.root);
  });

  it('filters by type', async () => {
    const folders = await searchNodes(ownerId, { spaceId, type: 'folder' });
    expect(idsOf(folders)).toContain(ids.photos);
    expect(idsOf(folders)).not.toContain(ids.small);
  });

  it('filters by size range, and only ever returns files', async () => {
    const big = await searchNodes(ownerId, { spaceId, minBytes: 1_000_000 });
    expect(idsOf(big)).toEqual([ids.large]);

    const small = await searchNodes(ownerId, { spaceId, maxBytes: 1000 });
    expect(idsOf(small)).toContain(ids.small);
    expect(idsOf(small)).not.toContain(ids.large);
    // A folder has a null size, so asking about size cannot sensibly include one.
    expect(idsOf(small)).not.toContain(ids.photos);
  });

  it('filters by modified date range', async () => {
    const spring = await searchNodes(ownerId, {
      spaceId,
      modifiedAfter: new Date('2026-02-01T00:00:00Z'),
      modifiedBefore: new Date('2026-04-01T00:00:00Z'),
    });
    expect(idsOf(spring)).toContain(ids.large);
    expect(idsOf(spring)).not.toContain(ids.small);
  });

  it('reports the total separately from the page', async () => {
    const page = await searchNodes(ownerId, { spaceId, limit: 1 });
    expect(page.hits).toHaveLength(1);
    // "Showing 1 of 6" is a different sentence from "found 1", and only one of them is true.
    expect(page.total).toBeGreaterThan(1);
  });

  it('caps the page size however much is asked for', async () => {
    const page = await searchNodes(ownerId, { spaceId, limit: 5000 });
    expect(page.hits.length).toBeLessThanOrEqual(200);
  });
});

describe('search — paths', () => {
  it('gives each hit the folder path it sits in, so two same-named files can be told apart', async () => {
    const results = await searchNodes(ownerId, { spaceId, name: 'beach.jpg' });
    const hit = results.hits.find((h) => h.node.id === ids.small);
    expect(hit?.path).toBe('Photos/Corfu 2024');
  });

  it('gives an empty path at the root of a space', async () => {
    const results = await searchNodes(ownerId, { spaceId, name: 'shopping' });
    expect(results.hits[0]?.path).toBe('');
  });
});

describe('lenses', () => {
  it('recent sorts by when it was last modified, newest first', async () => {
    const results = await searchNodes(ownerId, lensQuery('recent', spaceId));
    const positions = idsOf(results);
    expect(positions.indexOf(ids.root)).toBeLessThan(positions.indexOf(ids.large));
    expect(positions.indexOf(ids.large)).toBeLessThan(positions.indexOf(ids.small));
  });

  it('starred returns only starred nodes', async () => {
    const results = await searchNodes(ownerId, lensQuery('starred', spaceId));
    expect(idsOf(results)).toEqual([ids.large]);
  });

  it('large returns files biggest first and no folders', async () => {
    const results = await searchNodes(ownerId, lensQuery('large', spaceId));
    expect(idsOf(results)[0]).toBe(ids.large);
    expect(idsOf(results)).not.toContain(ids.photos);
  });

  it('is a filter set, so an explicit filter can narrow a lens', async () => {
    const results = await searchNodes(ownerId, { ...lensQuery('recent', spaceId), name: 'sunset' });
    expect(idsOf(results)).toEqual([ids.large]);
  });
});
