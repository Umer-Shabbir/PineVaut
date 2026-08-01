// Does the pool still hold what it says it holds? (ARCHITECTURE.md §8 `integrity-scan`, §7.)
//
// This exists because of a sentence ARCHITECTURE.md §9 wrote against itself during the 2026-07-27
// restore test: "Nothing in the system verifies that a Drive file still exists — worth knowing, and
// arguably worth a job one day." The same paragraph records why it matters, having had to work around
// it: deleting only the Drive file "would not have exercised anything: the rebuild scan counts
// `chunk_locations` rows, so a chunk whose bytes are gone but whose row remains still looks healthy."
//
// Every redundancy figure in the product is computed from `chunk_locations` — `countRedundancyGaps`,
// Screen 9's headline, the removal preflight. All of them believe the table. Nothing ever asked Google.
// So a copy deleted at Google — by the Drive's owner tidying up their PineVault folder, by a
// Google-side loss, by our own cleanup crediting a row it failed to remove — leaves a row that reads
// as a healthy copy forever. The pool reports two copies over a file that has one, which is precisely
// the "self-concealing" failure §4 describes for the duplicate-account case, arriving by another route.
//
// What this job does is narrow on purpose: **ask whether the file is there, and if it provably is not,
// delete the row.** It never re-uploads anything. Removing the row is what makes the chunk visibly
// under-replicated, and `rebuild-scan` — which already knows how to restore a missing copy — does the
// repair on the next pass. One mechanism for re-replication (§7), one for detection.
//
// **Two halves, because existence is not integrity** (`deepVerifyChunks`, below). Asking Google whether
// a file is there is cheap enough to do over the whole pool continuously, and it cannot see a copy that
// is present and *unopenable* — a truncated upload, a flipped byte, a row whose nonce no longer matches
// its blob. So a small sample per pass is actually downloaded and put through `openChunk`, the same
// function a member's download uses, which proves the auth tag and the plaintext checksum. That costs
// real bandwidth, so it is sampled and admin-tunable where the presence half is not.
import { asc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { chunkLocations, chunks, googleAccounts, nodes } from '@/db/schema';
import { openChunk, sealedSizeOf } from '@/lib/chunkCrypto';
import { openSecret } from '@/lib/crypto';
import { getSetting } from '@/services/settings';
import { dataKeyFor } from '@/services/userKeys';
import * as drive from '@/drive/client';

export interface IntegrityReport {
  /** Location rows checked this pass. */
  checked: number;
  /** Rows whose Drive file is provably gone, and which were therefore removed. */
  missing: number;
  /** Rows that couldn't be checked — Google unreachable, a lapsed grant. Retried next pass. */
  inconclusive: number;
  /**
   * Rows that were the chunk's *last* copy and so were left in place.
   *
   * Deleting the row would make the chunk unrecoverable-and-invisible: `findUnderReplicatedChunks`
   * finds a chunk with zero locations through its left join and reports it, but a chunk whose rows are
   * all gone is only findable by *not* being findable. The bookkeeping stays wrong on purpose so the
   * loss stays reportable, and this count is what says so out loud.
   */
  lastCopyKept: number;
}

/**
 * Verifies a slice of the chunk map against the Drives that claim to hold it.
 *
 * **Rotated rather than exhaustive.** The pool is far too large to check in one ping on a free tier
 * (ARCHITECTURE.md §9), so each pass takes the rows checked longest ago and moves the cursor by
 * touching them — `chunk_locations.created_at` doubles as "last verified", set forward on every row
 * this pass looks at. Over enough pings the whole pool is covered, oldest first, with no cursor table
 * and nothing to resume: the ordering *is* the cursor, which is the same property that makes
 * `key-rewrap` interruptible.
 *
 * Reports rather than throws for everything it cannot fix, like `rebuild-scan` beside it. A Google
 * outage must not fail the job onto a backoff — it must come back `inconclusive` and change nothing.
 */
export async function verifyStoredCopies(limit = 25): Promise<IntegrityReport> {
  const report: IntegrityReport = { checked: 0, missing: 0, inconclusive: 0, lastCopyKept: 0 };

  const candidates = await db
    .select({
      id: chunkLocations.id,
      chunkId: chunkLocations.chunkId,
      remotePath: chunkLocations.remotePath,
      accountId: chunkLocations.googleAccountId,
      accountStatus: googleAccounts.status,
    })
    .from(chunkLocations)
    .innerJoin(googleAccounts, eq(googleAccounts.id, chunkLocations.googleAccountId))
    .orderBy(asc(chunkLocations.createdAt))
    .limit(limit);

  for (const candidate of candidates) {
    // A Drive whose grant has lapsed or which is on its way out of the pool cannot give a meaningful
    // answer, and asking would spend a Google call to learn nothing. Not counted as checked either, so
    // the pass reports what it really covered.
    if (candidate.accountStatus !== 'active') {
      report.inconclusive += 1;
      continue;
    }

    report.checked += 1;

    let presence: drive.CopyPresence;
    try {
      presence = await drive.checkChunkPresence(await driveSessionFor(candidate.accountId), candidate.remotePath);
    } catch {
      report.inconclusive += 1;
      continue;
    }

    if (presence === 'unknown') {
      report.inconclusive += 1;
      continue;
    }

    if (presence === 'present') {
      // Verified: move it to the back of the queue so the next pass looks at something else.
      await db
        .update(chunkLocations)
        .set({ createdAt: new Date() })
        .where(eq(chunkLocations.id, candidate.id));
      continue;
    }

    // Provably gone. Before dropping the row, check it isn't the only one — see `lastCopyKept`.
    const [holders] = await db
      .select({ count: sql<string>`count(*)` })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, candidate.chunkId));

    if (Number(holders?.count ?? 0) <= 1) {
      report.lastCopyKept += 1;
      continue;
    }

    // The row goes and the account is credited back what that copy was costing it, exactly as a delete
    // would — the bytes are not on that Drive any more, and leaving the charge would drift the pool's
    // books upward and shrink the space the allocator believes it has.
    const [chunk] = await db
      .select({ sizeBytes: chunks.sizeBytes })
      .from(chunks)
      .where(eq(chunks.id, candidate.chunkId))
      .limit(1);

    await db.transaction(async (tx) => {
      await tx.delete(chunkLocations).where(eq(chunkLocations.id, candidate.id));
      if (chunk) {
        await tx
          .update(googleAccounts)
          // Ciphertext length, matching what `commitChunks` charged — `chunks.size_bytes` is plaintext,
          // so the tag has to be added back on. Crediting the plaintext figure instead is the small,
          // cumulative, worst-kind-of drift ARCHITECTURE.md §4 already warns about on delete.
          .set({ usedBytes: sql`greatest(${googleAccounts.usedBytes} - ${sealedSizeOf(chunk.sizeBytes)}, 0)` })
          .where(eq(googleAccounts.id, candidate.accountId));
      }
    });
    report.missing += 1;
  }

  return report;
}

// ── Deep verify: does the copy actually open? (ARCHITECTURE.md §8 `integrity-scan`) ─────────────

export interface DeepVerifyReport {
  /** Chunks whose bytes were read back, decrypted and matched `chunks.checksum`. */
  verified: number;
  /**
   * Copies that were present but would not open, and were therefore removed — only ever when another
   * copy of the same chunk opened correctly in the same pass. See the note in {@link deepVerifyChunks}.
   */
  badCopiesRemoved: number;
  /**
   * Chunks where every present copy failed to open. Reported and **left completely alone**: with no
   * good copy there is no way to tell a bad blob from a bad row, and guessing would destroy the one of
   * the two that might still be recoverable by hand.
   */
  damaged: number;
  /** Chunks nothing could be fetched for at all — Drive unreachable, grant lapsed. Retried next pass. */
  inconclusive: number;
}

/**
 * Reads a small sample of the pool back and proves it is still readable.
 *
 * **Why the presence check above is not enough, and why this exists.** `verifyStoredCopies` asks Google
 * whether a file is there. Existence is not integrity: a copy can be present and unopenable — a
 * truncated upload, a byte flipped somewhere between here and Google, a `chunks` row whose nonce no
 * longer belongs to the blob it names. Nothing in the product would notice, because every redundancy
 * figure counts rows in `chunk_locations` and no code path had ever decrypted a stored chunk outside a
 * member's own download. A household would find out when they tried to read a file, which is precisely
 * the moment it is too late to have wanted a second copy.
 *
 * `openChunk` is the whole check and it is deliberately the *same function a download uses*: GCM's auth
 * tag catches a modified or truncated blob, and the SHA-256 of the plaintext against `chunks.checksum`
 * catches the case where the right blob was opened against the wrong row (ARCHITECTURE.md §6). A
 * download that can't prove it has the original fails, so proving it here means a download would work.
 *
 * **What it is allowed to change, and the one condition on it.** A copy that will not open is removed —
 * Drive file and location row — *only if another copy of the same chunk opened correctly during this
 * pass*. That condition is what makes the removal provable rather than a guess: the good copy opened
 * against this row's nonce, checksum and key, so the row is right and the blob is wrong. With no good
 * copy the honest answer is that either could be at fault, so nothing is touched and it is reported as
 * `damaged`. Removing the row is again the *detection* half only: `rebuild-scan` sees the chunk fall
 * below the replica count and writes a fresh copy from the good one (§7, "one mechanism for detection,
 * one for repair").
 *
 * **Rotated, like the presence check, but on its own cursor** — `chunks.verified_at`, nulls first. This
 * is the one maintenance task that spends real bandwidth (a whole chunk per check, on a 512 MB instance
 * also serving HTTP), so the sample size is small and admin-tunable, and `0` switches it off
 * (`settings.integrityDeepVerifyPerRun`).
 */
export async function deepVerifyChunks(limit?: number): Promise<DeepVerifyReport> {
  const report: DeepVerifyReport = { verified: 0, badCopiesRemoved: 0, damaged: 0, inconclusive: 0 };
  const sampleSize = limit ?? (await getSetting('integrityDeepVerifyPerRun'));
  if (sampleSize <= 0) return report;

  const candidates = await db
    .select({
      id: chunks.id,
      nonce: chunks.nonce,
      checksum: chunks.checksum,
      sizeBytes: chunks.sizeBytes,
      // Whose data key opens it — every chunk belongs to exactly one node and one owner
      // (ARCHITECTURE.md §6 "Per-user data keys"), and this is a scan across the whole pool rather than
      // one member's tree, so the owner has to travel with the row.
      ownerUserId: nodes.ownerUserId,
    })
    .from(chunks)
    .innerJoin(nodes, eq(nodes.id, chunks.nodeId))
    // Nulls first is the default for `asc` in Postgres — a chunk that has never been verified is what a
    // pass should reach for before re-checking one that has, and on a fresh pool that is all of them.
    .orderBy(asc(chunks.verifiedAt))
    .limit(sampleSize);

  // One unseal per distinct owner in this batch, not per chunk — a sample is drawn from the whole pool
  // and will usually repeat owners.
  const userKeys = new Map<string, Buffer>();
  async function keyForOwner(ownerUserId: string): Promise<Buffer> {
    const cached = userKeys.get(ownerUserId);
    if (cached) return cached;
    const key = await dataKeyFor(ownerUserId);
    userKeys.set(ownerUserId, key);
    return key;
  }

  for (const chunk of candidates) {
    const locations = await db
      .select({
        id: chunkLocations.id,
        accountId: chunkLocations.googleAccountId,
        remotePath: chunkLocations.remotePath,
        accountStatus: googleAccounts.status,
      })
      .from(chunkLocations)
      .innerJoin(googleAccounts, eq(googleAccounts.id, chunkLocations.googleAccountId))
      .where(eq(chunkLocations.chunkId, chunk.id));

    const bad: { id: string; accountId: string; remotePath: string }[] = [];
    let good = 0;
    let unreachable = 0;

    for (const location of locations) {
      // A Drive on its way out of the pool, or one whose grant has lapsed, cannot give a meaningful
      // answer — same reasoning as the presence check above.
      if (location.accountStatus !== 'active') {
        unreachable += 1;
        continue;
      }

      let blob: Buffer;
      try {
        blob = await drive.downloadChunk(await driveSessionFor(location.accountId), location.remotePath);
      } catch {
        // Could not even fetch it. That is not evidence about the bytes, so it is never treated as one:
        // the presence check is what decides whether a copy is *gone*.
        unreachable += 1;
        continue;
      }

      try {
        const userKey = await keyForOwner(chunk.ownerUserId);
        openChunk(userKey, chunk.id, blob, chunk.nonce, chunk.checksum);
        good += 1;
      } catch {
        bad.push({ id: location.id, accountId: location.accountId, remotePath: location.remotePath });
      }
    }

    if (good > 0) {
      report.verified += 1;
      for (const copy of bad) {
        await removeUnreadableCopy(copy, chunk.sizeBytes);
        report.badCopiesRemoved += 1;
      }
      await db.update(chunks).set({ verifiedAt: new Date() }).where(eq(chunks.id, chunk.id));
      continue;
    }

    if (bad.length > 0) {
      report.damaged += 1;
      // The cursor is moved even though this failed, and that is a deliberate trade: leaving it would
      // make this one chunk the only thing every future pass ever looks at, so a single damaged chunk
      // would stop the rest of the pool being checked at all. It is re-reported on the next full cycle,
      // and the pass it was found on is `partial`, which is what puts it in front of an admin.
      await db.update(chunks).set({ verifiedAt: new Date() }).where(eq(chunks.id, chunk.id));
      continue;
    }

    if (unreachable > 0 || locations.length === 0) report.inconclusive += 1;
  }

  return report;
}

/**
 * Takes one provably-unreadable copy off its Drive and off the books.
 *
 * Only ever called with a sibling copy that has just opened correctly (see {@link deepVerifyChunks}),
 * which is what makes this safe: the chunk keeps a readable copy, and `rebuild-scan` restores the count.
 * The Drive file goes first and the row second — the same ordering `relocateCopy` argues for, because a
 * crash in between leaves a row pointing at nothing, which the presence check already knows how to
 * clean up, where the reverse leaves a blob nothing will ever name again.
 */
async function removeUnreadableCopy(
  copy: { id: string; accountId: string; remotePath: string },
  plaintextBytes: number,
): Promise<void> {
  try {
    await drive.deleteChunk(await driveSessionFor(copy.accountId), copy.remotePath);
    await db
      .update(googleAccounts)
      .set({ usedBytes: sql`greatest(${googleAccounts.usedBytes} - ${sealedSizeOf(plaintextBytes)}, 0)` })
      .where(eq(googleAccounts.id, copy.accountId));
  } catch {
    // The bytes are unreadable either way, so the row still has to go — leaving it would keep reporting
    // a copy that cannot be read as though it were redundancy, which is the whole failure this job
    // exists to find. What stays behind is an orphaned blob still charged to that Drive: the charge is
    // correct (the bytes really are there) and the leak is the same trade `releaseStoredLocations`
    // already documents — unreadable ciphertext with no key anywhere is a storage cost, not a
    // disclosure.
    console.warn('Could not remove an unreadable chunk copy from a pooled Drive; dropping the row anyway.');
  }
  await db.delete(chunkLocations).where(eq(chunkLocations.id, copy.id));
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
