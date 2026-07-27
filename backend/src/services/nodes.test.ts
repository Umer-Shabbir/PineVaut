// Covers the risky parts of the file tree (AGENTS.md §12): cross-user authorization (golden
// rule §2 #4), cross-space authorization, sibling name collisions, and move-into-own-descendant
// prevention. Runs against the real dev database (no local Postgres/mocking layer in this
// project — ARCHITECTURE.md §9).
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { activityLog, nodes, spaces, user, users } from '@/db/schema';
import { ConflictError, NotFoundError } from '@/lib/errors';
import * as nodesService from '@/services/nodes';
import { ensureStarterSpace } from '@/services/spaces';

const ownerAId = `test-${randomUUID()}`;
const ownerBId = `test-${randomUUID()}`;

let spaceA = '';
let spaceB = '';
/** A second space belonging to owner A — the "move between my own spaces" case. */
let spaceA2 = '';

async function createTestUser(id: string): Promise<string> {
  await db.insert(user).values({
    id,
    name: 'Test User',
    email: `${id}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id, role: 'member', quotaBytes: 1_000_000 });
  const space = await ensureStarterSpace(id);
  return space.id;
}

beforeAll(async () => {
  spaceA = await createTestUser(ownerAId);
  spaceB = await createTestUser(ownerBId);
  const [second] = await db
    .insert(spaces)
    .values({ ownerUserId: ownerAId, name: 'Archive', allowanceBytes: null })
    .returning();
  spaceA2 = second.id;
});

afterAll(async () => {
  await db.delete(activityLog).where(inArray(activityLog.userId, [ownerAId, ownerBId]));
  await db.delete(nodes).where(inArray(nodes.ownerUserId, [ownerAId, ownerBId]));
  await db.delete(spaces).where(inArray(spaces.ownerUserId, [ownerAId, ownerBId]));
  await db.delete(users).where(inArray(users.id, [ownerAId, ownerBId]));
  await db.delete(user).where(inArray(user.id, [ownerAId, ownerBId]));
  await pool.end();
});

describe('nodes service — authorization', () => {
  it("throws NotFoundError when a different owner reads someone else's node", async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Owner A folder');
    await expect(nodesService.getOwnedNode(ownerBId, folder.id)).rejects.toBeInstanceOf(NotFoundError);
    // The rightful owner can still read it.
    const fetched = await nodesService.getOwnedNode(ownerAId, folder.id);
    expect(fetched.id).toBe(folder.id);
  });

  it("throws ForbiddenError-shaped rejection when creating under someone else's folder", async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Another owner A folder');
    await expect(nodesService.createFolder(ownerBId, spaceB, folder.id, 'Sneaky subfolder')).rejects.toThrow();
  });

  it("refuses another member's space id outright", async () => {
    await expect(nodesService.listChildren(ownerBId, spaceA, null)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses a parent folder that lives in a different space', async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Wrong-space parent');
    await expect(
      nodesService.createFolder(ownerAId, spaceA2, folder.id, 'Child across spaces'),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('nodes service — sibling name collisions', () => {
  it('rejects creating two siblings with the same name (case-insensitive)', async () => {
    await nodesService.createFolder(ownerAId, spaceA, null, 'Duplicate Name');
    await expect(nodesService.createFolder(ownerAId, spaceA, null, 'duplicate name')).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('allows the same name under a different parent', async () => {
    const parent = await nodesService.createFolder(ownerAId, spaceA, null, 'Parent for dup test');
    const child = await nodesService.createFolder(ownerAId, spaceA, parent.id, 'Duplicate Name');
    expect(child.name).toBe('Duplicate Name');
  });

  it('allows the same name at the root of a different space', async () => {
    const sameName = await nodesService.createFolder(ownerAId, spaceA2, null, 'Duplicate Name');
    expect(sameName.spaceId).toBe(spaceA2);
  });
});

describe('nodes service — move safety', () => {
  it('refuses to move a folder into its own subfolder', async () => {
    const root = await nodesService.createFolder(ownerAId, spaceA, null, 'Move root');
    const child = await nodesService.createFolder(ownerAId, spaceA, root.id, 'Move child');
    await expect(nodesService.moveNode(ownerAId, root.id, spaceA, child.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it('refuses to move a folder into itself', async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Self move');
    await expect(nodesService.moveNode(ownerAId, folder.id, spaceA, folder.id)).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('carries a whole subtree across when a folder moves to another space', async () => {
    const root = await nodesService.createFolder(ownerAId, spaceA, null, 'Cross-space root');
    const child = await nodesService.createFolder(ownerAId, spaceA, root.id, 'Cross-space child');
    const grandchild = await nodesService.createFolder(ownerAId, spaceA, child.id, 'Cross-space grandchild');

    await nodesService.moveNode(ownerAId, root.id, spaceA2, null);

    for (const id of [root.id, child.id, grandchild.id]) {
      const moved = await nodesService.getOwnedNode(ownerAId, id);
      expect(moved.spaceId).toBe(spaceA2);
    }
  });

  it("refuses to move into another member's space", async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Not yours to take');
    await expect(nodesService.moveNode(ownerAId, folder.id, spaceB, null)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('nodes service — delete records activity', () => {
  it('records a delete activity_log entry for the acting owner', async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'To be deleted');
    await nodesService.deleteNode(ownerAId, folder.id);
    await expect(nodesService.getOwnedNode(ownerAId, folder.id)).rejects.toBeInstanceOf(NotFoundError);

    const entries = await db.select().from(activityLog).where(eq(activityLog.userId, ownerAId));
    expect(entries.some((e) => e.action === 'delete' && e.status === 'done')).toBe(true);
  });
});
