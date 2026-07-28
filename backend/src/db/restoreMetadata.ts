// Restoring a metadata backup — `pnpm db:restore-metadata <file.pvbak>`.
//
// This is the other half of src/services/metadataBackup.ts, and the reason it is a command rather than a
// paragraph: ARCHITECTURE.md §7 says "test restore before trusting anything irreplaceable", and a restore
// procedure nobody can run is not a procedure. The full run-through — where the file comes from, what has
// to exist first, and what is deliberately *not* recovered — is ARCHITECTURE.md §9 "Restoring from a
// metadata backup". This file is what that section tells you to type.
//
// What it does: opens the sealed dump with the keyring from *this* environment, refuses if the database
// already has any of the tables it would write, and inserts them in dependency order. What it does not do:
// touch the pooled Drives, invent a login for anybody, or merge into existing rows. A restore is for an
// empty, migrated database — anything else and the honest answer is to refuse, because a half-merged index
// over real ciphertext is worse than no index at all (AGENTS.md §12 "fail safe").
//
// Like the seed beside it, this is a one-shot script: it opens the pool, works, closes the pool, exits
// (golden rule §2 #2). It prints counts and never a token, an email or a key.
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { db, pool } from '@/db';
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
import { backupKeyIdOf, openBackup } from '@/lib/backupCrypto';
import { DUMP_FORMAT, DUMP_TABLES, type DumpTableKey, type MetadataDump } from '@/services/metadataBackup';
import type { PgTable } from 'drizzle-orm/pg-core';

/** The insert order is `DUMP_TABLES`' order, which is the foreign-key dependency order. */
const TARGETS: Record<DumpTableKey, PgTable> = {
  user,
  users,
  googleAccounts,
  spaces,
  nodes,
  chunks,
  chunkLocations,
  settings: settingsTable,
};

/**
 * Inserted in batches because a household's `chunks`/`chunk_locations` can be tens of thousands of rows,
 * and one INSERT with that many value tuples exceeds Postgres's parameter limit (65535) long before it
 * exceeds anything else. 500 rows × ~10 columns keeps every statement comfortably inside it.
 */
const BATCH_SIZE = 500;

function parseDump(raw: Buffer): MetadataDump {
  const keyId = backupKeyIdOf(raw);
  console.log(`This backup is sealed with the key labelled "${keyId}".`);

  const parsed = openBackup(raw) as MetadataDump;
  if (parsed?.format !== DUMP_FORMAT) {
    throw new Error(
      `This backup is format ${String(parsed?.format)} and this build understands format ${DUMP_FORMAT}. ` +
        'Use a build that matches the backup rather than editing the file.',
    );
  }
  return parsed;
}

/**
 * Refuses to write into a database that already holds any of this data.
 *
 * Deliberately checked across *every* table rather than only the one being written: a restore that ran
 * half way and was re-run would otherwise duplicate the tables it had not reached, and the second run's
 * failure would come from a unique index rather than from a sentence explaining what happened.
 */
async function assertEmpty(): Promise<void> {
  const occupied: string[] = [];
  for (const { key } of DUMP_TABLES) {
    const [row] = await db.select({ count: sql<string>`count(*)` }).from(TARGETS[key]);
    if (Number(row?.count ?? 0) > 0) occupied.push(key);
  }

  if (occupied.length > 0) {
    throw new Error(
      [
        `This database is not empty — it already has rows in: ${occupied.join(', ')}.`,
        '',
        'A metadata restore is only ever into a freshly migrated, empty database. Merging into existing',
        'rows would produce a chunk map that is partly from the backup and partly from whatever is here,',
        'over ciphertext that is neither — which cannot be untangled afterwards.',
        '',
        'If this is the right database and you mean to replace what is in it, drop and re-create the',
        'schema (`pnpm db:migrate` against a fresh Neon branch is the usual way) and run this again.',
      ].join('\n'),
    );
  }
}

/** Turns the ISO strings JSON forced on us back into Dates, per `DUMP_TABLES`' own column list. */
function reviveDates(rows: unknown[], dateColumns: readonly string[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const revived = { ...(row as Record<string, unknown>) };
    for (const column of dateColumns) {
      const value = revived[column];
      if (typeof value === 'string') revived[column] = new Date(value);
    }
    return revived;
  });
}

async function restore(filePath: string): Promise<void> {
  const dump = parseDump(readFileSync(filePath));
  console.log(`Taken ${dump.createdAt}; contains ${Object.values(dump.counts).reduce((a, b) => a + b, 0)} rows.`);

  await assertEmpty();

  for (const { key, dateColumns } of DUMP_TABLES) {
    const rows = reviveDates(dump.tables[key] ?? [], dateColumns);
    if (rows.length === 0) {
      console.log(`  ${key}: nothing to restore`);
      continue;
    }

    // One transaction per table rather than one for everything: on a free-tier database a single
    // transaction holding tens of thousands of inserts is a long-lived lock and a long way to unwind, and
    // the tables are written in dependency order anyway — so a failure part-way leaves a prefix that
    // `assertEmpty` will refuse to add to, which is the behaviour we want.
    await db.transaction(async (tx) => {
      for (let start = 0; start < rows.length; start += BATCH_SIZE) {
        await tx.insert(TARGETS[key]).values(rows.slice(start, start + BATCH_SIZE));
      }
    });
    console.log(`  ${key}: ${rows.length} rows`);
  }

  console.log(
    [
      '',
      'Restored. Two things this deliberately did not bring back, both by design:',
      '  * Logins. No password hashes are in a backup. Run `pnpm db:seed` to recreate the admin from',
      '    ADMIN_* in the environment, then re-invite each member from the Members screen.',
      '  * Anything on the pooled Drives. Nothing was written to Google; the chunks were already there.',
      '',
      'Now check it: sign in, open a file, and download it. A download that cannot prove integrity fails',
      "rather than returning damaged bytes, so a successful download *is* the verification. The admin's",
      'restore drill (Settings) does the same thing end to end on a file of its own.',
    ].join('\n'),
  );
}

const [filePath] = process.argv.slice(2);
if (!filePath) {
  console.error('Usage: pnpm db:restore-metadata <file.pvbak>');
  process.exitCode = 1;
} else {
  try {
    await restore(filePath);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
await pool.end();
