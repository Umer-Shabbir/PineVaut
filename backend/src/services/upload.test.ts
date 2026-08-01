// Covers quota enforcement (AGENTS.md §12) — the arithmetic that keeps a member from writing
// past their allowance against the shared pool (ARCHITECTURE.md §3 "Write" step 2), and past the
// cap they set on one of their own spaces (DESIGN.md §3).
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { jobs, nodes, spaces, user, users } from '@/db/schema';
import { QuotaExceededError } from '@/lib/errors';
import { reserveUpload } from '@/services/upload';
import { createSpace, ensureStarterSpace } from '@/services/spaces';
import { generateSealedDataKey } from '@/services/userKeys';

// Two members so the two limits can be tested independently: one runs out of account allowance,
// the other has plenty of it but caps a space. Sharing a member would let the first tests exhaust
// the account and mask which limit the second was actually reporting.
const tightOwnerId = `test-${randomUUID()}`;
const roomyOwnerId = `test-${randomUUID()}`;
const ownerIds = [tightOwnerId, roomyOwnerId];

const TIGHT_QUOTA_BYTES = 1000;
const ROOMY_QUOTA_BYTES = 1_000_000;
const SPACE_CAP_BYTES = 200;

let tightSpaceId = '';
/** Uncapped space belonging to the roomy member — the account allowance is the only limit. */
let roomyOpenSpaceId = '';
/** Capped far below that member's account allowance, so the space is what bites first. */
let roomyCappedSpaceId = '';

async function createTestUser(id: string, quotaBytes: number): Promise<string> {
  await db.insert(user).values({
    id,
    name: 'Quota Test User',
    email: `${id}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id, role: 'member', quotaBytes, dataKeySealed: generateSealedDataKey() });
  return (await ensureStarterSpace(id)).id;
}

beforeAll(async () => {
  tightSpaceId = await createTestUser(tightOwnerId, TIGHT_QUOTA_BYTES);
  roomyOpenSpaceId = await createTestUser(roomyOwnerId, ROOMY_QUOTA_BYTES);
  roomyCappedSpaceId = (await createSpace(roomyOwnerId, 'Small', SPACE_CAP_BYTES)).id;
});

afterAll(async () => {
  const testNodes = await db.select({ id: nodes.id }).from(nodes).where(inArray(nodes.ownerUserId, ownerIds));
  const nodeIds = testNodes.map((n) => n.id);
  if (nodeIds.length > 0) await db.delete(jobs).where(inArray(jobs.nodeId, nodeIds));
  await db.delete(nodes).where(inArray(nodes.ownerUserId, ownerIds));
  await db.delete(spaces).where(inArray(spaces.ownerUserId, ownerIds));
  await db.delete(users).where(inArray(users.id, ownerIds));
  await db.delete(user).where(inArray(user.id, ownerIds));
  await pool.end();
});

describe('upload service — account allowance', () => {
  it('accepts an upload within the remaining allowance', async () => {
    const { node, job } = await reserveUpload(
      tightOwnerId,
      tightSpaceId,
      null,
      'first.bin',
      400,
      'application/octet-stream',
    );
    expect(node.state).toBe('pending');
    expect(job.status).toBe('queued');
  });

  it('refuses an upload that would exceed the allowance, with the correct remaining bytes', async () => {
    // 400 already used above; 1000 - 400 = 600 remaining.
    await expect(reserveUpload(tightOwnerId, tightSpaceId, null, 'second.bin', 601, undefined)).rejects.toSatisfy(
      (err) => {
        expect(err).toBeInstanceOf(QuotaExceededError);
        expect((err as QuotaExceededError).details).toEqual({
          requiredBytes: 601,
          remainingBytes: 600,
          scope: 'account',
        });
        return true;
      },
    );
  });

  it('counts a still-pending upload, so two large ones cannot both be admitted', async () => {
    // Nothing has finished processing — the 400-byte reservation above is `pending` and counted.
    const { node } = await reserveUpload(tightOwnerId, tightSpaceId, null, 'third.bin', 600, undefined);
    expect(node.sizeBytes).toBe(600);
    await expect(
      reserveUpload(tightOwnerId, tightSpaceId, null, 'fourth.bin', 1, undefined),
    ).rejects.toBeInstanceOf(QuotaExceededError);
  });
});

describe('upload service — space allowance', () => {
  it('lets an uncapped space use the whole account allowance', async () => {
    const { node } = await reserveUpload(roomyOwnerId, roomyOpenSpaceId, null, 'big.bin', 500_000, undefined);
    expect(node.state).toBe('pending');
  });

  it('reports the space, not the account, when the space is the tighter limit', async () => {
    await expect(
      reserveUpload(roomyOwnerId, roomyCappedSpaceId, null, 'capped.bin', SPACE_CAP_BYTES + 1, undefined),
    ).rejects.toSatisfy((err) => {
      expect(err).toBeInstanceOf(QuotaExceededError);
      expect((err as QuotaExceededError).details).toEqual({
        requiredBytes: SPACE_CAP_BYTES + 1,
        remainingBytes: SPACE_CAP_BYTES,
        scope: 'space',
      });
      return true;
    });
  });

  it('accepts a file that exactly fills the space cap', async () => {
    const { node } = await reserveUpload(
      roomyOwnerId,
      roomyCappedSpaceId,
      null,
      'exact.bin',
      SPACE_CAP_BYTES,
      undefined,
    );
    expect(node.sizeBytes).toBe(SPACE_CAP_BYTES);
  });

  it("refuses another member's space id rather than leaking that it exists", async () => {
    await expect(
      reserveUpload(tightOwnerId, roomyOpenSpaceId, null, 'trespass.bin', 1, undefined),
    ).rejects.toThrow();
  });
});
