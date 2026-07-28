// The metadata backup (ARCHITECTURE.md §6 "Backing up the other half of the key", §9 "Restoring from a
// metadata backup").
//
// **The gap this closes, in ARCHITECTURE.md §6's own words:** "Losing the Neon database loses every
// file, even with `MASTER_ENCRYPTION_KEY` safely backed up. The ciphertext on the pooled Drives is not
// recoverable without the rows." Each chunk's IV lives in `chunks.nonce` and its HKDF salt is the chunk's
// own id, so the index is as irreplaceable as the key — and until this existed, the entire strategy for
// it was a sentence in §9 telling a human to back the database up.
//
// So: a sealed, versioned dump of the tables a vault cannot be rebuilt without, downloadable by an admin
// at any time and — only if the admin turns it on — kept in the pool itself
// (`settings.metadataBackupCopies`, default 0). The security trade of that second option is argued in
// src/lib/backupCrypto.ts and it is the reason it is off by default.
//
// **What is deliberately *not* in the dump: credentials.** No `account` rows (that is where Better Auth
// keeps password hashes), no sessions, no verification tokens. A restore therefore brings back the whole
// file tree, every chunk's key material-free metadata and the pool's wiring, and *not* anybody's login —
// the admin is re-seeded from the environment (`pnpm db:seed`) and members are re-invited
// (src/services/invites.ts). That is a smaller thing to lose than the files, and it keeps the dump from
// being a password-hash archive that has to be treated as a credential store.
//
// Also excluded, as history rather than index: `jobs`, `activity_log`, `maintenance_runs`, and pg-boss's
// own schema. None of them is needed to read a file back, and all of them grow.
import { asc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  chunkLocations,
  chunks,
  googleAccounts,
  nodes,
  settings as settingsTable,
  spaces,
  user,
  users,
} from '@/db/schema';
import { BACKUP_FILE_EXTENSION, sealBackup } from '@/lib/backupCrypto';
import { openSecret } from '@/lib/crypto';
import { ACTIVE_KEY_ID } from '@/lib/keyring';
import { getSetting } from '@/services/settings';
import * as drive from '@/drive/client';

/**
 * Bumped only when the *shape* changes in a way a restore has to know about. The restore command refuses
 * a format it does not recognise rather than guessing at it (src/db/restoreMetadata.ts).
 */
export const DUMP_FORMAT = 1;

/** Every pool copy is named with this prefix, which is also how old ones are found and pruned. */
export const BACKUP_NAME_PREFIX = 'pinevault-metadata-';

/**
 * The tables in the dump, in the order a restore has to insert them, and which of their columns are
 * timestamps.
 *
 * The date list is here rather than in the restore command on purpose: JSON has no date type, so every
 * timestamp goes out as an ISO string and has to be revived on the way back in. Keeping the two lists in
 * one place is what stops a column added to the dump from being silently inserted as a string later —
 * which Postgres would accept for some shapes and reject for others, i.e. the worst kind of drift.
 */
export const DUMP_TABLES = [
  { key: 'user', dateColumns: ['createdAt', 'updatedAt', 'banExpires'] },
  { key: 'users', dateColumns: ['createdAt', 'inviteExpiresAt'] },
  { key: 'googleAccounts', dateColumns: ['tokenExpiresAt', 'linkedAt'] },
  { key: 'spaces', dateColumns: ['createdAt', 'updatedAt'] },
  { key: 'nodes', dateColumns: ['deletedAt', 'createdAt', 'updatedAt'] },
  { key: 'chunks', dateColumns: ['verifiedAt', 'createdAt'] },
  { key: 'chunkLocations', dateColumns: ['createdAt'] },
  { key: 'settings', dateColumns: ['updatedAt'] },
] as const;

export type DumpTableKey = (typeof DUMP_TABLES)[number]['key'];

export interface MetadataDump {
  format: number;
  createdAt: string;
  /**
   * Which keyring entry the *Google tokens inside this dump* are sealed under — informational, and not
   * necessarily the key the envelope itself used if a rotation is part-way through. A label, never key
   * material (AGENTS.md §2 #6).
   */
  activeKeyId: string;
  counts: Record<string, number>;
  tables: Record<DumpTableKey, unknown[]>;
}

export interface BackupResult {
  fileName: string;
  bytes: Buffer;
  counts: Record<string, number>;
}

/**
 * Reads every table in the dump inside **one read-only repeatable-read transaction**.
 *
 * Without that, a backup taken while an upload is committing can catch `chunks` rows whose
 * `chunk_locations` are not written yet — a restore from it would then believe a chunk has no copy
 * anywhere and report the file as unrecoverable. `commitChunks` writes both in one transaction
 * (src/services/storage.ts) precisely so that a consistent reader sees both or neither; this is the
 * reader that has to be consistent.
 */
export async function buildMetadataDump(): Promise<MetadataDump> {
  return db.transaction(
    async (tx) => {
      const [userRows, usersRows, accountRows, spaceRows, nodeRows, chunkRows, locationRows, settingRows] =
        await Promise.all([
          tx.select().from(user).orderBy(asc(user.createdAt)),
          tx.select().from(users).orderBy(asc(users.createdAt)),
          tx.select().from(googleAccounts).orderBy(asc(googleAccounts.linkedAt)),
          tx.select().from(spaces).orderBy(asc(spaces.createdAt)),
          tx.select().from(nodes).orderBy(asc(nodes.createdAt)),
          tx.select().from(chunks).orderBy(asc(chunks.createdAt)),
          tx.select().from(chunkLocations).orderBy(asc(chunkLocations.createdAt)),
          tx.select().from(settingsTable),
        ]);

      const tables = {
        user: userRows,
        users: usersRows,
        googleAccounts: accountRows,
        spaces: spaceRows,
        nodes: orderNodesParentsFirst(nodeRows),
        chunks: chunkRows,
        chunkLocations: locationRows,
        settings: settingRows,
      } satisfies Record<DumpTableKey, unknown[]>;

      const counts: Record<string, number> = {};
      for (const { key } of DUMP_TABLES) counts[key] = tables[key].length;

      return {
        format: DUMP_FORMAT,
        createdAt: new Date().toISOString(),
        activeKeyId: ACTIVE_KEY_ID,
        counts,
        tables,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/**
 * Orders the tree so every node comes after its parent.
 *
 * `nodes.parent_id` references `nodes.id`, and the foreign key is not deferrable, so a restore that
 * inserts in creation order fails the moment a child was created in the same second as its parent and
 * sorted ahead of it. Sorting here rather than in the restore command means the dump is *already* in a
 * safely insertable order — a property worth having in the file itself, since the file may well be read
 * by something other than this codebase in an emergency.
 */
function orderNodesParentsFirst<T extends { id: string; parentId: string | null }>(rows: T[]): T[] {
  const childrenOf = new Map<string | null, T[]>();
  for (const row of rows) {
    const siblings = childrenOf.get(row.parentId) ?? [];
    siblings.push(row);
    childrenOf.set(row.parentId, siblings);
  }

  const ordered: T[] = [];
  const queue: (string | null)[] = [null];
  while (queue.length > 0) {
    const parentId = queue.shift() as string | null;
    for (const row of childrenOf.get(parentId) ?? []) {
      ordered.push(row);
      queue.push(row.id);
    }
    childrenOf.delete(parentId);
  }

  // Anything left is a row whose parent is not in this dump — impossible through the app, but a dump that
  // silently dropped rows would be worse than one that keeps them at the end and lets the restore refuse.
  for (const orphans of childrenOf.values()) ordered.push(...orphans);
  return ordered;
}

/** `pinevault-metadata-2026-07-28T09-14-02Z.pvbak` — sortable, and legal as a filename everywhere. */
export function backupFileName(at: Date): string {
  const stamp = at.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
  return `${BACKUP_NAME_PREFIX}${stamp}.${BACKUP_FILE_EXTENSION}`;
}

/** Builds and seals a dump — what the download route streams and the scheduled task stores. */
export async function createMetadataBackup(): Promise<BackupResult> {
  const dump = await buildMetadataDump();
  return {
    fileName: backupFileName(new Date(dump.createdAt)),
    bytes: sealBackup(dump),
    counts: dump.counts,
  };
}

export interface PoolCopyReport {
  /** Drives the backup was written to. */
  written: number;
  /** Drives that refused or could not be reached. */
  failed: number;
  /** Older copies removed to stay inside the configured count. */
  pruned: number;
}

/**
 * Keeps the newest `keep` copies of the backup on every active pooled Drive.
 *
 * On **every** Drive rather than one, because the point of a pool copy is surviving the loss of a Drive
 * as well as the loss of the database — a backup that only exists on the account that just went away is
 * not a backup. The files are small (a household's metadata gzips to kilobytes) and they are named with
 * a sortable timestamp, which is what lets pruning be "delete all but the newest N" with no index.
 *
 * Best-effort per Drive: one unreachable account must not stop the others being written, and the caller
 * reports a partial pass rather than failing the job (`recordRun`'s `partial`, ARCHITECTURE.md §8).
 */
export async function storeBackupInPool(fileName: string, bytes: Buffer, keep: number): Promise<PoolCopyReport> {
  const report: PoolCopyReport = { written: 0, failed: 0, pruned: 0 };
  if (keep <= 0) return report;

  const targets = await db
    .select({ id: googleAccounts.id })
    .from(googleAccounts)
    .where(eq(googleAccounts.status, 'active'));

  for (const target of targets) {
    try {
      const session = await driveSessionFor(target.id);
      await drive.uploadBackupFile(session, fileName, bytes);
      report.written += 1;

      const existing = await drive.listAppFiles(session, BACKUP_NAME_PREFIX);
      // Newest first by name, which is newest first by time because the name carries an ISO timestamp.
      const stale = existing.sort((a, b) => b.name.localeCompare(a.name)).slice(keep);
      for (const file of stale) {
        await drive.deleteAppFile(session, file.id);
        report.pruned += 1;
      }
    } catch {
      // Never names the Drive: this string reaches a `maintenance_runs` row an admin reads, and a Google
      // address is not something the maintenance report has ever carried (AGENTS.md §7).
      console.warn('Could not store the metadata backup on one of the pooled Drives.');
      report.failed += 1;
    }
  }

  return report;
}

export interface MetadataBackupReport {
  rows: number;
  sizeBytes: number;
  /** Zero when the admin has not opted into pool copies — the default (`settings.metadataBackupCopies`). */
  keep: number;
  pool: PoolCopyReport;
}

/** One pass of the scheduled `metadata-backup` task (src/jobs/housekeeping.ts). */
export async function runMetadataBackup(): Promise<MetadataBackupReport> {
  const keep = await getSetting('metadataBackupCopies');
  const { fileName, bytes, counts } = await createMetadataBackup();
  const rows = Object.values(counts).reduce((total, count) => total + count, 0);

  return {
    rows,
    sizeBytes: bytes.length,
    keep,
    pool: await storeBackupInPool(fileName, bytes, keep),
  };
}

/**
 * When a pool copy was last written, per Drive — read from Google rather than from a table we keep,
 * because the question an admin is actually asking is "is the file *there*", and a row saying we wrote
 * one is not evidence of that.
 *
 * Only ever names Drives by id. Returns an empty list when pool copies are switched off.
 */
export async function listPoolBackups(): Promise<{ accountId: string; fileNames: string[] }[]> {
  const keep = await getSetting('metadataBackupCopies');
  if (keep <= 0) return [];

  const accounts = await db
    .select({ id: googleAccounts.id })
    .from(googleAccounts)
    .where(eq(googleAccounts.status, 'active'));

  const found: { accountId: string; fileNames: string[] }[] = [];
  for (const account of accounts) {
    try {
      const files = await drive.listAppFiles(await driveSessionFor(account.id), BACKUP_NAME_PREFIX);
      found.push({
        accountId: account.id,
        fileNames: files.map((file) => file.name).sort((a, b) => b.localeCompare(a)),
      });
    } catch {
      found.push({ accountId: account.id, fileNames: [] });
    }
  }
  return found;
}

async function driveSessionFor(accountId: string): Promise<drive.DriveSession> {
  const [account] = await db.select().from(googleAccounts).where(eq(googleAccounts.id, accountId)).limit(1);
  if (!account) throw new Error('One of the pooled Drives is no longer available.');
  return {
    accountId: account.id,
    refreshToken: openSecret(account.refreshTokenEncrypted),
    accessToken: account.accessTokenEncrypted ? openSecret(account.accessTokenEncrypted) : null,
    accessTokenExpiresAt: account.tokenExpiresAt,
  };
}

/**
 * Row counts as they stand right now — what the admin screen shows beside the download button.
 *
 * Three plain counts rather than one query with three scalar subselects: the counts are what the screen
 * states ("N pieces of M files, in K copies"), nobody is holding a lock on them, and three indexed counts on
 * a household-sized database is not a figure worth a cleverer query for.
 */
export async function metadataBackupSubject(): Promise<{ nodes: number; chunks: number; copies: number }> {
  const [nodeCount, chunkCount, copyCount] = await Promise.all([
    db.select({ count: sql<string>`count(*)` }).from(nodes),
    db.select({ count: sql<string>`count(*)` }).from(chunks),
    db.select({ count: sql<string>`count(*)` }).from(chunkLocations),
  ]);

  return {
    nodes: Number(nodeCount[0]?.count ?? 0),
    chunks: Number(chunkCount[0]?.count ?? 0),
    copies: Number(copyCount[0]?.count ?? 0),
  };
}
