// Covers the metadata dump (src/services/metadataBackup.ts, ARCHITECTURE.md §6, §9).
//
// Two properties earn a test, and both are about what a restore would find rather than about the happy path:
//
//   1. **It contains what a vault cannot be rebuilt without** — the chunk's nonce and key label above all,
//      because those exist nowhere else and no amount of ciphertext on Drive substitutes for them (§6 "The
//      database is the other half of the key").
//   2. **It contains no credentials.** No password hashes, no sessions. That is a deliberate exclusion, and
//      the kind that quietly stops being true when somebody adds a table to the dump — so it is asserted.
//
// Plus the ordering property a restore depends on: a child node can never appear before its parent, or the
// insert fails against a foreign key that is not deferrable.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/drive/client', () => ({
  uploadChunk: vi.fn(),
  uploadBackupFile: vi.fn(),
  downloadChunk: vi.fn(),
  deleteChunk: vi.fn(async () => {}),
  deleteAppFile: vi.fn(async () => {}),
  listAppFiles: vi.fn(async () => []),
  checkChunkPresence: vi.fn(),
  revokeGrant: vi.fn(async () => {}),
  checkGrant: vi.fn(),
  setDriveRetryAttempts: vi.fn(),
  DRIVE_SCOPES: ['https://www.googleapis.com/auth/drive.file'],
  buildConsentUrl: vi.fn(),
  exchangeConsentCode: vi.fn(),
  readDriveSnapshot: vi.fn(),
}));

const { db, pool } = await import('@/db');
const { chunks, nodes, users } = await import('@/db/schema');
const { openBackup } = await import('@/lib/backupCrypto');
const { sealChunk } = await import('@/lib/chunkCrypto');
const { removeTestOwner } = await import('@/lib/testFixtures');
const backup = await import('@/services/metadataBackup');
const spacesService = await import('@/services/spaces');

const emailLabel = `test-backup-${randomUUID()}`;
const ONE_GIB = 1024 ** 3;
const SECRET_PASSWORD = 'not-in-the-backup-1';

/** Better Auth mints the id, so it carries no `test-` prefix — the teardown works off this. */
let ownerId = '';
let spaceId = '';
let folderId = '';
let fileId = '';
let chunkNonce = '';

beforeAll(async () => {
  // A real signed-up account, so there genuinely *is* an argon2 hash in the database for the exclusion
  // assertion below to be about something.
  const { auth } = await import('@/auth');
  const created = await auth.api.signUpEmail({
    body: { email: `${emailLabel}@pinevault.test`, password: SECRET_PASSWORD, name: 'Backup Test User' },
  });
  const realId = created.user.id;
  ownerId = realId;

  spaceId = (await spacesService.ensureStarterSpace(realId)).id;

  const [folder] = await db
    .insert(nodes)
    .values({ spaceId, ownerUserId: realId, name: `folder-${randomUUID()}`, type: 'folder' })
    .returning({ id: nodes.id });
  folderId = folder.id;

  const [file] = await db
    .insert(nodes)
    .values({
      spaceId,
      ownerUserId: realId,
      parentId: folder.id,
      name: `file-${randomUUID()}.bin`,
      type: 'file',
      sizeBytes: 1024,
      state: 'ready',
    })
    .returning({ id: nodes.id });
  fileId = file.id;

  const { dataKeyFor } = await import('@/services/userKeys');
  const userKey = await dataKeyFor(realId);
  const chunkId = randomUUID();
  const sealed = sealChunk(userKey, chunkId, Buffer.alloc(1024, 3));
  chunkNonce = sealed.nonce;
  await db.insert(chunks).values({
    id: chunkId,
    nodeId: file.id,
    index: 0,
    sizeBytes: sealed.sizeBytes,
    nonce: sealed.nonce,
    checksum: sealed.checksum,
  });

  await db.update(users).set({ quotaBytes: ONE_GIB }).where(eq(users.id, realId));
});

afterAll(async () => {
  await removeTestOwner(ownerId);
  await pool.end();
});

describe('buildMetadataDump', () => {
  it('carries the things that exist nowhere else', async () => {
    const dump = await backup.buildMetadataDump();

    const chunk = (dump.tables.chunks as { nonce: string }[]).find((c) => c.nonce === chunkNonce);
    // The IV. Without it the ciphertext on Drive is unopenable even with the owning member's data key
    // unsealed — which is the sentence this whole feature exists because of.
    expect(chunk).toBeDefined();

    // The member's own sealed data key. Without it there is no key to derive a chunk's key from at all,
    // even with the master key and every chunk row intact (ARCHITECTURE.md §6 "Per-user data keys") —
    // this table carrying that column is what makes a metadata-only restore able to decrypt anything.
    const user = (dump.tables.users as { id: string; dataKeySealed: string }[]).find((u) => u.id === ownerId);
    expect(user?.dataKeySealed).toBeTruthy();

    expect(dump.format).toBe(backup.DUMP_FORMAT);
    expect(dump.counts.chunks).toBeGreaterThan(0);
  });

  it('contains no password hash and no session', async () => {
    const serialised = JSON.stringify(await backup.buildMetadataDump());

    // Not the password (it was never stored in the clear anywhere), but the *hash* — Better Auth keeps it on
    // `account`, which is deliberately not one of the dumped tables. A restore therefore recovers files and
    // not logins, and this backup is not a credential archive.
    expect(Object.keys((await backup.buildMetadataDump()).tables)).not.toContain('account');
    expect(Object.keys((await backup.buildMetadataDump()).tables)).not.toContain('session');
    expect(serialised).not.toContain(SECRET_PASSWORD);
    expect(serialised).not.toContain('$argon2');
  });

  it('never puts a child node before its parent', async () => {
    const dump = await backup.buildMetadataDump();
    const ordered = dump.tables.nodes as { id: string; parentId: string | null }[];

    const positions = new Map(ordered.map((row, index) => [row.id, index]));
    // `nodes.parent_id` is a non-deferrable self-reference, so an insert in creation order fails the moment a
    // child was created in the same second as its parent and sorted ahead of it.
    for (const row of ordered) {
      if (row.parentId && positions.has(row.parentId)) {
        expect(positions.get(row.parentId)!).toBeLessThan(positions.get(row.id)!);
      }
    }
    expect(positions.get(folderId)!).toBeLessThan(positions.get(fileId)!);
  });
});

describe('createMetadataBackup', () => {
  it('produces a sealed file that opens back into the same dump', async () => {
    const { fileName, bytes, counts } = await backup.createMetadataBackup();

    expect(fileName).toMatch(/^pinevault-metadata-.*\.pvbak$/);
    const reopened = openBackup(bytes) as { counts: Record<string, number> };
    expect(reopened.counts).toEqual(counts);
  });
});

describe('storeBackupInPool', () => {
  it('writes nothing when pool copies are switched off', async () => {
    const drive = await import('@/drive/client');
    const report = await backup.storeBackupInPool('pinevault-metadata-x.pvbak', Buffer.from('sealed'), 0);

    // Zero is the default, and it is the whole reason this is a setting: a dump in the pool makes the master
    // key plus one Drive enough to read everything, which is the household's trade to make knowingly.
    expect(report).toEqual({ written: 0, failed: 0, pruned: 0 });
    expect(drive.uploadBackupFile).not.toHaveBeenCalled();
  });
});
