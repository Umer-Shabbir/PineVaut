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
import { generateSealedDataKey } from '@/services/userKeys';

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
  await db.insert(users).values({ id, role: 'member', quotaBytes: 1_000_000, dataKeySealed: generateSealedDataKey() });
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
    await nodesService.trashNode(ownerAId, folder.id);
    await expect(nodesService.getOwnedNode(ownerAId, folder.id)).rejects.toBeInstanceOf(NotFoundError);

    const entries = await db.select().from(activityLog).where(eq(activityLog.userId, ownerAId));
    expect(entries.some((e) => e.action === 'delete' && e.status === 'done')).toBe(true);
  });
});

/**
 * Trash (DESIGN.md §4.6). The property under the most scrutiny is that a trashed node is **gone from
 * every ordinary path** — not merely hidden from the listing. A rename, a move or a download that can
 * still reach it by id would be operating on something the member believes they deleted, and that is
 * golden rule §2 #4 about *which* node rather than whose.
 */
describe('nodes service — trash, restore and purge', () => {
  it('hides a trashed node from listing and from every id-based path, but keeps it restorable', async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Trash me');
    await nodesService.trashNode(ownerAId, folder.id);

    const listed = await nodesService.listChildren(ownerAId, spaceA, null);
    expect(listed.some((n) => n.id === folder.id)).toBe(false);

    // Every one of these resolves through getOwnedNode, which must not see a trashed row.
    await expect(nodesService.getOwnedNode(ownerAId, folder.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(nodesService.renameNode(ownerAId, folder.id, 'Renamed')).rejects.toBeInstanceOf(NotFoundError);
    await expect(nodesService.moveNode(ownerAId, folder.id, spaceA2, null)).rejects.toBeInstanceOf(NotFoundError);

    const trash = await nodesService.listTrash(ownerAId);
    expect(trash.some((entry) => entry.node.id === folder.id)).toBe(true);

    await nodesService.restoreNode(ownerAId, folder.id);
    expect((await nodesService.getOwnedNode(ownerAId, folder.id)).id).toBe(folder.id);
  });

  it('takes a folder’s whole subtree down and brings all of it back', async () => {
    const root = await nodesService.createFolder(ownerAId, spaceA, null, 'Subtree root');
    const child = await nodesService.createFolder(ownerAId, spaceA, root.id, 'Subtree child');
    const grandchild = await nodesService.createFolder(ownerAId, spaceA, child.id, 'Subtree grandchild');

    await nodesService.trashNode(ownerAId, root.id);
    for (const id of [root.id, child.id, grandchild.id]) {
      await expect(nodesService.getOwnedNode(ownerAId, id)).rejects.toBeInstanceOf(NotFoundError);
    }

    // One entry for the whole delete, not three — the trash lists acts, not rows.
    const trash = await nodesService.listTrash(ownerAId);
    const roots = trash.filter((e) => [root.id, child.id, grandchild.id].includes(e.node.id));
    expect(roots).toHaveLength(1);
    expect(roots[0].node.id).toBe(root.id);

    await nodesService.restoreNode(ownerAId, root.id);
    for (const id of [root.id, child.id, grandchild.id]) {
      expect((await nodesService.getOwnedNode(ownerAId, id)).id).toBe(id);
    }
  });

  it('frees the name immediately, so the same name can be used again while the old one waits', async () => {
    const first = await nodesService.createFolder(ownerAId, spaceA, null, 'Reused name');
    await nodesService.trashNode(ownerAId, first.id);

    // The collision check must ignore trashed siblings, or Replace would refuse the very upload it
    // just made room for.
    const second = await nodesService.createFolder(ownerAId, spaceA, null, 'Reused name');
    expect(second.id).not.toBe(first.id);

    // And restoring the first now has to be refused rather than producing two of one name.
    await expect(nodesService.restoreNode(ownerAId, first.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it('refuses to restore into a folder that is itself in the trash', async () => {
    const parent = await nodesService.createFolder(ownerAId, spaceA, null, 'Parent in trash');
    const child = await nodesService.createFolder(ownerAId, spaceA, parent.id, 'Child in trash');

    // Trash the child on its own first, so it is its own trash root, then trash the parent over it.
    await nodesService.trashNode(ownerAId, child.id);
    await nodesService.trashNode(ownerAId, parent.id);

    await expect(nodesService.restoreNode(ownerAId, child.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("won't let one member reach another's trash", async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'A private delete');
    await nodesService.trashNode(ownerAId, folder.id);

    await expect(nodesService.restoreNode(ownerBId, folder.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(nodesService.purgeNode(ownerBId, folder.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await nodesService.listTrash(ownerBId)).not.toContainEqual(
      expect.objectContaining({ node: expect.objectContaining({ id: folder.id }) }),
    );
  });

  it('refuses to purge something that is not in the trash — the safety net has no shortcut past it', async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Still live');
    await expect(nodesService.purgeNode(ownerAId, folder.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await nodesService.getOwnedNode(ownerAId, folder.id)).id).toBe(folder.id);
  });

  it('purges for good, and only then', async () => {
    const folder = await nodesService.createFolder(ownerAId, spaceA, null, 'Purge me');
    await nodesService.trashNode(ownerAId, folder.id);
    await nodesService.purgeNode(ownerAId, folder.id);

    const rows = await db.select().from(nodes).where(eq(nodes.id, folder.id));
    expect(rows).toHaveLength(0);
    expect((await nodesService.listTrash(ownerAId)).some((e) => e.node.id === folder.id)).toBe(false);
  });
});
