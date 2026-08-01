// Covers the rules that make spaces safe to hand a member (AGENTS.md §12): cross-member
// authorization (golden rule §2 #4), the "capped spaces can't promise more than the admin gave
// you" invariant, and the deletion guards that stop a member losing files by tidying up
// (DESIGN.md §3, §5).
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { nodes, spaces, user, users } from '@/db/schema';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { createFolder } from '@/services/nodes';
import * as spacesService from '@/services/spaces';
import { generateSealedDataKey } from '@/services/userKeys';

const ownerId = `test-${randomUUID()}`;
const otherOwnerId = `test-${randomUUID()}`;
const ownerIds = [ownerId, otherOwnerId];

const QUOTA_BYTES = 1000;

let starterSpaceId = '';

async function createTestUser(id: string): Promise<void> {
  await db.insert(user).values({
    id,
    name: 'Spaces Test User',
    email: `${id}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id, role: 'member', quotaBytes: QUOTA_BYTES, dataKeySealed: generateSealedDataKey() });
}

beforeAll(async () => {
  await createTestUser(ownerId);
  await createTestUser(otherOwnerId);
  starterSpaceId = (await spacesService.ensureStarterSpace(ownerId)).id;
  await spacesService.ensureStarterSpace(otherOwnerId);
});

afterAll(async () => {
  await db.delete(nodes).where(inArray(nodes.ownerUserId, ownerIds));
  await db.delete(spaces).where(inArray(spaces.ownerUserId, ownerIds));
  await db.delete(users).where(inArray(users.id, ownerIds));
  await db.delete(user).where(inArray(user.id, ownerIds));
  await pool.end();
});

describe('spaces service — authorization', () => {
  it("hides another member's space behind the same 404 as one that doesn't exist", async () => {
    await expect(spacesService.getOwnedSpace(otherOwnerId, starterSpaceId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('only ever lists the caller’s own spaces', async () => {
    const mine = await spacesService.listSpaces(ownerId);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((s) => s.id !== undefined)).toBe(true);
    const theirs = await spacesService.listSpaces(otherOwnerId);
    expect(theirs.map((s) => s.id)).not.toContain(starterSpaceId);
  });
});

describe('spaces service — starter space', () => {
  it('is idempotent: a second call returns the same space rather than a duplicate', async () => {
    const again = await spacesService.ensureStarterSpace(ownerId);
    expect(again.id).toBe(starterSpaceId);
  });

  it('starts uncapped, which is the pre-spaces behaviour', async () => {
    const [starter] = (await spacesService.listSpaces(ownerId)).filter((s) => s.id === starterSpaceId);
    expect(starter.allowanceBytes).toBeNull();
  });
});

describe('spaces service — allowance invariant', () => {
  it('refuses a cap that would promise more room than the admin allowed', async () => {
    await expect(spacesService.createSpace(ownerId, 'Too big', QUOTA_BYTES + 1)).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('lets capped spaces add up to exactly the allowance, but not past it', async () => {
    const half = await spacesService.createSpace(ownerId, 'Half', QUOTA_BYTES / 2);
    const rest = await spacesService.createSpace(ownerId, 'Rest', QUOTA_BYTES / 2);
    expect(rest.allowanceBytes).toBe(QUOTA_BYTES / 2);
    await expect(spacesService.createSpace(ownerId, 'One too many', 1)).rejects.toBeInstanceOf(ConflictError);

    // The space being edited is excluded from the sum, so re-saving its own cap is not a conflict.
    const resaved = await spacesService.updateSpace(ownerId, half.id, { allowanceBytes: QUOTA_BYTES / 2 });
    expect(resaved.allowanceBytes).toBe(QUOTA_BYTES / 2);
  });

  it('rejects a duplicate name case-insensitively', async () => {
    await expect(spacesService.createSpace(ownerId, 'half', null)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('spaces service — deletion guards', () => {
  it('refuses to delete a space that still holds something', async () => {
    const space = await spacesService.createSpace(ownerId, 'Has contents', null);
    await createFolder(ownerId, space.id, null, 'Something inside');
    await expect(spacesService.deleteSpace(ownerId, space.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it('deletes an empty space', async () => {
    const space = await spacesService.createSpace(ownerId, 'Disposable', null);
    await spacesService.deleteSpace(ownerId, space.id);
    await expect(spacesService.getOwnedSpace(ownerId, space.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses to delete a member’s only space', async () => {
    const [only] = await spacesService.listSpaces(otherOwnerId);
    await expect(spacesService.deleteSpace(otherOwnerId, only.id)).rejects.toBeInstanceOf(ConflictError);
  });
});
