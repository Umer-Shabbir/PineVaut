// Covers file versions and the two other answers to a name collision (DESIGN.md §4.7,
// ARCHITECTURE.md §3 "Replace").
//
// These are on AGENTS.md §12's "test the risky parts" list for a specific reason: a version is a `nodes`
// row that is deliberately *not* in the tree, so every query in `src/services/nodes.ts` has to agree about
// excluding it. The failure mode of getting one wrong is not a crash — it is a listing that shows
// `budget.xlsx` four times, or a rename that is refused against a name nobody can see, or a purge that
// leaves ciphertext on the pooled Drives with nothing pointing at it. All three look like different bugs.
//
// Integration, against a real Postgres (ARCHITECTURE.md §9 "Running the tests"): it needs
// `TEST_DATABASE_URL`. The queue is not attached in tests, so `enqueue` returns null and the chunk
// cleanup a prune would schedule is a logged no-op — which is fine here, because what is being asserted
// is the row bookkeeping.
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { activityLog, jobs, nodes, spaces, user, users } from '@/db/schema';
import { ConflictError, NameTakenError, NotFoundError } from '@/lib/errors';
import { listJobsForUser } from '@/services/jobs';
import * as nodesService from '@/services/nodes';
import { invalidateSettingsCache, updateSettings, resetSetting } from '@/services/settings';
import { ensureStarterSpace } from '@/services/spaces';
import { failUpload, reserveUpload, sweepAbandonedUploads } from '@/services/upload';
import { generateSealedDataKey } from '@/services/userKeys';

const ownerId = `test-${randomUUID()}`;
const strangerId = `test-${randomUUID()}`;
const ownerIds = [ownerId, strangerId];

let spaceId = '';
let strangerSpaceId = '';

async function createTestUser(id: string, quotaBytes = 1_000_000): Promise<string> {
  await db.insert(user).values({
    id,
    name: 'Versions Test User',
    email: `${id}@pinevault.test`,
    emailVerified: false,
  });
  await db.insert(users).values({ id, role: 'member', quotaBytes, dataKeySealed: generateSealedDataKey() });
  return (await ensureStarterSpace(id)).id;
}

/** Reserves an upload and marks it `ready`, which is what the job runner would do on success. */
async function storeFile(name: string, sizeBytes = 10, onConflict?: 'reject' | 'replace' | 'keepBoth') {
  const { node } = await reserveUpload(ownerId, spaceId, null, name, sizeBytes, 'text/plain', onConflict);
  await db.update(nodes).set({ state: 'ready' }).where(eq(nodes.id, node.id));
  return { ...node, state: 'ready' as const };
}

beforeAll(async () => {
  spaceId = await createTestUser(ownerId);
  strangerSpaceId = await createTestUser(strangerId);
  await updateSettings({ fileVersionsKept: 3 }, ownerId);
});

afterEach(async () => {
  // Every test starts from an empty folder — these all operate on one name in one place, so a row left
  // behind would collide with the next test rather than fail it for its own reason.
  const owned = await db.select({ id: nodes.id }).from(nodes).where(inArray(nodes.ownerUserId, ownerIds));
  const nodeIds = owned.map((n) => n.id);
  if (nodeIds.length > 0) await db.delete(jobs).where(inArray(jobs.nodeId, nodeIds));
  await db.delete(nodes).where(inArray(nodes.ownerUserId, ownerIds));
});

afterAll(async () => {
  await resetSetting('fileVersionsKept');
  invalidateSettingsCache();
  await db.delete(activityLog).where(inArray(activityLog.userId, ownerIds));
  await db.delete(spaces).where(inArray(spaces.ownerUserId, ownerIds));
  await db.delete(users).where(inArray(users.id, ownerIds));
  await db.delete(user).where(inArray(user.id, ownerIds));
  await pool.end();
});

describe('replace — the previous file becomes a version', () => {
  it('keeps the old contents attached to the new file and out of the tree', async () => {
    const first = await storeFile('budget.xlsx', 100);
    const second = await storeFile('budget.xlsx', 140, 'replace');

    // The one property everything else depends on: the folder shows one file, not two.
    const listed = await nodesService.listChildren(ownerId, spaceId, null);
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(second.id);

    const versions = await nodesService.listVersions(ownerId, second.id);
    expect(versions.map((v) => v.id)).toEqual([first.id]);
    expect(versions[0].sizeBytes).toBe(100);
  });

  it('does not treat a version as taking the name', async () => {
    // This is the collision check forgetting `version_of_id IS NULL`, which would refuse every replace
    // after the first — and refuse a rename onto a name only a version holds.
    await storeFile('notes.txt');
    const second = await storeFile('notes.txt', 20, 'replace');
    const third = await storeFile('notes.txt', 30, 'replace');

    const versions = await nodesService.listVersions(ownerId, third.id);
    expect(versions).toHaveLength(2);
    expect(versions.map((v) => v.id)).toContain(second.id);
  });

  it('re-points the older versions onto the newest file rather than stranding them', async () => {
    const first = await storeFile('doc.md');
    const second = await storeFile('doc.md', 20, 'replace');
    const third = await storeFile('doc.md', 30, 'replace');

    // Left un-repointed, `first` would still name `second` — a row behind something no longer in the tree,
    // invisible in every list and never purged with the file it belongs to.
    const versions = await nodesService.listVersions(ownerId, third.id);
    expect(versions.map((v) => v.id).sort()).toEqual([first.id, second.id].sort());
  });

  it('keeps only as many versions as the setting allows, oldest dropped first', async () => {
    await updateSettings({ fileVersionsKept: 2 }, ownerId);
    try {
      const first = await storeFile('rolling.txt', 10);
      await storeFile('rolling.txt', 20, 'replace');
      await storeFile('rolling.txt', 30, 'replace');
      const newest = await storeFile('rolling.txt', 40, 'replace');

      const versions = await nodesService.listVersions(ownerId, newest.id);
      expect(versions).toHaveLength(2);
      // The oldest is gone for good — a version past the retention count is purged, not trashed, so it
      // does not get a second clock in a second screen.
      expect(versions.map((v) => v.id)).not.toContain(first.id);
      const [orphan] = await db.select().from(nodes).where(eq(nodes.id, first.id));
      expect(orphan).toBeUndefined();
    } finally {
      await updateSettings({ fileVersionsKept: 3 }, ownerId);
    }
  });

  it('falls back to the trash when versions are switched off', async () => {
    await updateSettings({ fileVersionsKept: 0 }, ownerId);
    try {
      const first = await storeFile('legacy.txt', 10);
      const second = await storeFile('legacy.txt', 20, 'replace');

      // DESIGN.md §4.6's original behaviour, exactly: the previous file is in the trash and has no
      // version relationship to the new one.
      expect(await nodesService.listVersions(ownerId, second.id)).toHaveLength(0);
      const [old] = await db.select().from(nodes).where(eq(nodes.id, first.id));
      expect(old.deletedAt).not.toBeNull();
      expect(old.versionOfId).toBeNull();
    } finally {
      await updateSettings({ fileVersionsKept: 3 }, ownerId);
    }
  });

  it('charges only the growth against the allowance', async () => {
    // DESIGN.md §4.6 promises an update that will obviously fit is not refused. The replaced file keeps
    // counting (as a version or in the trash), so charging the whole new size would refuse a 900-byte
    // file replacing a 900-byte one inside a 1000-byte allowance.
    const tightId = `test-${randomUUID()}`;
    ownerIds.push(tightId);
    await db.insert(user).values({
      id: tightId,
      name: 'Tight',
      email: `${tightId}@pinevault.test`,
      emailVerified: false,
    });
    await db.insert(users).values({ id: tightId, role: 'member', quotaBytes: 1000, dataKeySealed: generateSealedDataKey() });
    const tightSpace = (await ensureStarterSpace(tightId)).id;

    const { node: original } = await reserveUpload(tightId, tightSpace, null, 'big.bin', 900, undefined);
    await db.update(nodes).set({ state: 'ready' }).where(eq(nodes.id, original.id));

    // 900 of 1000 used; a fresh 900-byte upload must be refused...
    await expect(
      reserveUpload(tightId, tightSpace, null, 'other.bin', 900, undefined),
    ).rejects.toThrow();
    // ...but replacing the 900-byte file with another 900-byte file needs no extra room at all.
    const { node: replacement } = await reserveUpload(
      tightId,
      tightSpace,
      null,
      'big.bin',
      900,
      undefined,
      'replace',
    );
    expect(replacement.id).not.toBe(original.id);
  });

  it('refuses to replace a folder with a file', async () => {
    await nodesService.createFolder(ownerId, spaceId, null, 'Reports');
    await expect(
      reserveUpload(ownerId, spaceId, null, 'Reports', 10, undefined, 'replace'),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

describe('keep both', () => {
  it('lands the new file beside the old one under a disambiguated name', async () => {
    const first = await storeFile('photo.jpg');
    const second = await storeFile('photo.jpg', 20, 'keepBoth');

    expect(second.name).toBe('photo (2).jpg');
    const listed = await nodesService.listChildren(ownerId, spaceId, null);
    expect(listed.map((n) => n.name).sort()).toEqual(['photo (2).jpg', 'photo.jpg']);
    // Nothing was superseded and nothing was trashed.
    expect(await nodesService.listVersions(ownerId, second.id)).toHaveLength(0);
    const [original] = await db.select().from(nodes).where(eq(nodes.id, first.id));
    expect(original.deletedAt).toBeNull();
  });

  it('keeps the suffix before the extension and counts upward', async () => {
    await storeFile('photo.jpg');
    await storeFile('photo.jpg', 20, 'keepBoth');
    const third = await storeFile('photo.jpg', 30, 'keepBoth');
    expect(third.name).toBe('photo (3).jpg');
  });

  it('treats a leading dot as a name rather than an extension', async () => {
    await storeFile('.gitignore');
    const second = await storeFile('.gitignore', 20, 'keepBoth');
    expect(second.name).toBe('.gitignore (2)');
  });

  it('still refuses by default, so nothing happens without the member asking', async () => {
    await storeFile('invoice.pdf');
    await expect(reserveUpload(ownerId, spaceId, null, 'invoice.pdf', 10, undefined)).rejects.toBeInstanceOf(
      NameTakenError,
    );
  });
});

/**
 * An unsuccessful upload leaves nothing about the file (ARCHITECTURE.md §3 "Write", DESIGN.md §4.7).
 *
 * On AGENTS.md §12's "test the risky parts" list for the same reason versions are: what is being asserted
 * is the *absence* of rows, and the failure mode is silent. A row left behind is a file in the member's
 * folder that the vault does not have, holding a name against the re-upload of the real one.
 */
describe('an upload that fails', () => {
  it('removes the node and keeps only the reason, naming no file', async () => {
    const { node, job } = await reserveUpload(ownerId, spaceId, null, 'flaky.bin', 50, undefined);
    await failUpload(node.id, job.id, 'The pool had nowhere to put it.', ownerId);

    expect(await db.select().from(nodes).where(eq(nodes.id, node.id))).toHaveLength(0);
    // Nothing in the trash either — the member never had it, so there is nothing to change their mind about.
    expect(await nodesService.listTrash(ownerId)).toHaveLength(0);

    const [failed] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe('The pool had nowhere to put it.');
    // The two halves of the promise: the reason survives, and it points at no file.
    expect(failed.nodeId).toBeNull();
    // And it stays readable, which is the whole reason `jobs.user_id` exists (migration `0010`).
    expect((await listJobsForUser(ownerId)).map((j) => j.id)).toContain(job.id);
    expect((await listJobsForUser(strangerId)).map((j) => j.id)).not.toContain(job.id);

    const entries = await db.select().from(activityLog).where(eq(activityLog.userId, ownerId));
    const upload = entries.find((e) => e.action === 'upload' && e.status === 'failed');
    expect(upload?.nodeId).toBeNull();
  });

  it('frees the name at once, so the same file can simply be sent again', async () => {
    const { node, job } = await reserveUpload(ownerId, spaceId, null, 'again.bin', 50, undefined);
    await failUpload(node.id, job.id, 'Something went wrong.', ownerId);

    // No `NameTakenError`, and no Replace to press: there is nothing in the way to replace.
    const { node: retried } = await reserveUpload(ownerId, spaceId, null, 'again.bin', 50, undefined);
    expect(retried.state).toBe('pending');
  });

  it('gives an abandoned reservation back rather than parking it in the folder', async () => {
    const { node } = await reserveUpload(ownerId, spaceId, null, 'abandoned.bin', 50, undefined);
    await db.update(nodes).set({ createdAt: new Date(Date.now() - 60_000) }).where(eq(nodes.id, node.id));

    expect(await sweepAbandonedUploads(1_000)).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(nodes).where(eq(nodes.id, node.id))).toHaveLength(0);
  });

  it('clears an `error` row left over from before this behaviour changed', async () => {
    // Nothing writes that state any more; a database migrated from before the change can still hold rows
    // in it, and each one occupies a name. The sweep is the converger — see `sweepAbandonedUploads`.
    const { node } = await reserveUpload(ownerId, spaceId, null, 'legacy.bin', 50, undefined);
    await db.update(nodes).set({ state: 'error' }).where(eq(nodes.id, node.id));

    await sweepAbandonedUploads(1_000);
    expect(await db.select().from(nodes).where(eq(nodes.id, node.id))).toHaveLength(0);
  });

  it('lets a retry take the name back from a leftover `error` row', async () => {
    const { node: failed } = await reserveUpload(ownerId, spaceId, null, 'stale.bin', 50, undefined);
    await db.update(nodes).set({ state: 'error' }).where(eq(nodes.id, failed.id));

    const { node: retried } = await reserveUpload(ownerId, spaceId, null, 'stale.bin', 50, undefined);
    expect(retried.id).not.toBe(failed.id);
    expect(await db.select().from(nodes).where(eq(nodes.id, failed.id))).toHaveLength(0);
  });
});

describe('restoring a version', () => {
  it('swaps which row is current and keeps the other as a version', async () => {
    const first = await storeFile('swap.txt', 100);
    const second = await storeFile('swap.txt', 200, 'replace');

    const restored = await nodesService.restoreVersion(ownerId, second.id, first.id);
    expect(restored.id).toBe(first.id);
    expect(restored.sizeBytes).toBe(100);

    const listed = await nodesService.listChildren(ownerId, spaceId, null);
    expect(listed.map((n) => n.id)).toEqual([first.id]);
    // Restoring is itself undoable: what was current is now the version.
    expect((await nodesService.listVersions(ownerId, first.id)).map((v) => v.id)).toEqual([second.id]);
  });

  it('takes the current name and place, not the version’s own', async () => {
    const first = await storeFile('before.txt', 100);
    const second = await storeFile('before.txt', 200, 'replace');
    await nodesService.renameNode(ownerId, second.id, 'after.txt');

    const restored = await nodesService.restoreVersion(ownerId, second.id, first.id);
    // A restore that brought `before.txt` back would look like it renamed the member's file behind them.
    expect(restored.name).toBe('after.txt');
  });

  it('re-points the other versions at the row that is now current', async () => {
    const first = await storeFile('chain.txt', 10);
    const second = await storeFile('chain.txt', 20, 'replace');
    const third = await storeFile('chain.txt', 30, 'replace');

    await nodesService.restoreVersion(ownerId, third.id, first.id);
    const versions = await nodesService.listVersions(ownerId, first.id);
    expect(versions.map((v) => v.id).sort()).toEqual([second.id, third.id].sort());
  });

  it('refuses a version id that belongs to a different file, and one from another member', async () => {
    const a = await storeFile('a.txt', 10);
    await storeFile('a.txt', 20, 'replace');
    const other = await storeFile('b.txt', 10);
    const current = (await nodesService.listChildren(ownerId, spaceId, null)).find((n) => n.name === 'a.txt')!;

    await expect(nodesService.restoreVersion(ownerId, current.id, other.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(nodesService.restoreVersion(strangerId, current.id, a.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('versions and the rest of the tree', () => {
  it('cannot be reached by id through anything that writes', async () => {
    const first = await storeFile('locked.txt', 10);
    const second = await storeFile('locked.txt', 20, 'replace');
    void second;

    // Golden rule §2 #4 is about *which* node as much as whose: a rename, move or delete addressed at a
    // version would operate on content the member believes is history.
    await expect(nodesService.getOwnedNode(ownerId, first.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(nodesService.renameNode(ownerId, first.id, 'sneaky.txt')).rejects.toBeInstanceOf(NotFoundError);
    await expect(nodesService.trashNode(ownerId, first.id)).rejects.toBeInstanceOf(NotFoundError);
    // ...but the read path used by download and preview can, which is what makes a version worth keeping.
    expect((await nodesService.getOwnedFileForRead(ownerId, first.id)).id).toBe(first.id);
    await expect(nodesService.getOwnedFileForRead(strangerId, first.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('travels with its file into the trash and back', async () => {
    const first = await storeFile('travel.txt', 10);
    const second = await storeFile('travel.txt', 20, 'replace');

    await nodesService.trashNode(ownerId, second.id);
    const [versionRow] = await db.select().from(nodes).where(eq(nodes.id, first.id));
    // Left live, a version would be a row hanging off a trashed file — and its bytes would go missing from
    // the figure the Trash screen quotes.
    expect(versionRow.deletedAt).not.toBeNull();
    expect(versionRow.trashedRootId).toBe(second.id);

    const entries = await nodesService.listTrash(ownerId);
    expect(entries).toHaveLength(1);
    // One file, both sets of bytes: the count is what the member is deciding about, the size is what the
    // pool is really holding.
    expect(entries[0].fileCount).toBe(1);
    expect(entries[0].sizeBytes).toBe(30);

    await nodesService.restoreNode(ownerId, second.id);
    const [back] = await db.select().from(nodes).where(eq(nodes.id, first.id));
    expect(back.deletedAt).toBeNull();
    expect(back.versionOfId).toBe(second.id);
  });

  it('goes with its file on a purge rather than being left behind', async () => {
    const first = await storeFile('purge.txt', 10);
    const second = await storeFile('purge.txt', 20, 'replace');

    await nodesService.trashNode(ownerId, second.id);
    await nodesService.purgeNode(ownerId, second.id);

    // `version_of_id` is ON DELETE CASCADE precisely so this cannot become an orphan holding ciphertext
    // on the pooled Drives with nothing pointing at it.
    expect(await db.select().from(nodes).where(inArray(nodes.id, [first.id, second.id]))).toHaveLength(0);
  });

  it('follows its file into another space, so the space it left stops being charged for it', async () => {
    const [archive] = await db
      .insert(spaces)
      .values({ ownerUserId: ownerId, name: `Archive ${randomUUID()}`, allowanceBytes: null })
      .returning();

    const first = await storeFile('moving.txt', 10);
    const second = await storeFile('moving.txt', 20, 'replace');

    await nodesService.moveNode(ownerId, second.id, archive.id, null);
    const [versionRow] = await db.select().from(nodes).where(eq(nodes.id, first.id));
    expect(versionRow.spaceId).toBe(archive.id);

    await db.delete(nodes).where(inArray(nodes.id, [first.id, second.id]));
    await db.delete(spaces).where(eq(spaces.id, archive.id));
  });

  it('is not counted as a starrable or listable node', async () => {
    const first = await storeFile('star.txt', 10);
    const second = await storeFile('star.txt', 20, 'replace');

    await expect(nodesService.setStarred(ownerId, first.id, true)).rejects.toBeInstanceOf(NotFoundError);
    const starred = await nodesService.setStarred(ownerId, second.id, true);
    expect(starred.starredAt).not.toBeNull();

    // Being superseded clears the star: what the member starred was the file, not that content.
    const third = await storeFile('star.txt', 30, 'replace');
    const [demoted] = await db.select().from(nodes).where(eq(nodes.id, second.id));
    expect(demoted.starredAt).toBeNull();
    void third;
  });

  it('reports how many versions a file has, in one query for a whole listing', async () => {
    await storeFile('counted.txt', 10);
    const current = await storeFile('counted.txt', 20, 'replace');
    await storeFile('plain.txt', 10);

    const listed = await nodesService.listChildren(ownerId, spaceId, null);
    const counts = await nodesService.countVersionsFor(
      ownerId,
      listed.map((n) => n.id),
    );
    expect(counts.get(current.id)).toBe(1);
    expect(counts.get(listed.find((n) => n.name === 'plain.txt')!.id)).toBeUndefined();
  });
});

describe('folder paths for a folder upload', () => {
  it('creates the levels that are missing and reuses the ones that are not', async () => {
    const leaf = await nodesService.ensureFolderPath(ownerId, spaceId, null, ['Photos', '2024', 'Corfu']);
    expect(leaf?.name).toBe('Corfu');

    // Idempotent: a second drop of the same directory merges rather than failing or duplicating.
    const again = await nodesService.ensureFolderPath(ownerId, spaceId, null, ['Photos', '2024', 'Corfu']);
    expect(again?.id).toBe(leaf?.id);

    const roots = await nodesService.listChildren(ownerId, spaceId, null);
    expect(roots.filter((n) => n.name === 'Photos')).toHaveLength(1);
  });

  it('matches an existing folder case-insensitively, as sibling naming always has', async () => {
    const first = await nodesService.ensureFolderPath(ownerId, spaceId, null, ['Photos']);
    const second = await nodesService.ensureFolderPath(ownerId, spaceId, null, ['photos']);
    expect(second?.id).toBe(first?.id);
  });

  it('refuses when a file already holds one of the names', async () => {
    await storeFile('Photos');
    await expect(
      nodesService.ensureFolderPath(ownerId, spaceId, null, ['Photos', '2024']),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("refuses another member's space", async () => {
    await expect(
      nodesService.ensureFolderPath(ownerId, strangerSpaceId, null, ['Sneaky']),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('unique names', () => {
  it('returns the name unchanged when nothing holds it', async () => {
    expect(await nodesService.uniqueName(ownerId, spaceId, null, 'free.txt')).toBe('free.txt');
  });

  it('ignores trashed and superseded rows when looking for a free name', async () => {
    const trashed = await storeFile('recycled.txt');
    await nodesService.trashNode(ownerId, trashed.id);
    // The name is genuinely free again — a trashed file does not hold one, which is what the Replace flow
    // depends on (ARCHITECTURE.md §3 "Delete").
    expect(await nodesService.uniqueName(ownerId, spaceId, null, 'recycled.txt')).toBe('recycled.txt');

    const live = await db
      .select()
      .from(nodes)
      .where(and(eq(nodes.ownerUserId, ownerId), isNull(nodes.deletedAt)));
    expect(live).toHaveLength(0);
  });
});
