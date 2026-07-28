// Rotating the master encryption key (ARCHITECTURE.md §6 "Rotating the master key", §9 "Secrets").
//
// ARCHITECTURE.md §9 used to state the problem and stop there: "Rotating `MASTER_ENCRYPTION_KEY` makes
// every stored Google token unreadable *and* every stored file undecryptable. It would mean re-linking
// every pooled account and losing every file already in it." That is what happens when the only key is
// swapped out from under data that was sealed with it, and it made the key the one value in the system
// with no recovery path — including from the ordinary reasons a key has to change: it was pasted into
// a chat, it sat in a laptop backup, somebody left.
//
// With the keyring (src/lib/keyring.ts) rotation becomes an ordinary, resumable background job:
//
//   1. Generate a new key, give it a new label, put the old key under its own label in
//      `MASTER_ENCRYPTION_KEYS_RETIRED`, set the new one as `MASTER_ENCRYPTION_KEY` with
//      `MASTER_ENCRYPTION_KEY_ID`, and restart. **Nothing is unreadable at this point** — that is the
//      whole difference.
//   2. `key-rewrap` runs on the housekeeping ping and re-seals everything under the new key, a batch
//      at a time, reporting progress.
//   3. When nothing is left on the old label, drop it from the environment.
//
// Two halves, and they cost wildly different amounts, so they are separated and the cheap one goes
// first:
//
//   - **Tokens** are a few short strings in Postgres. Re-sealing them is one pass, no Drive traffic,
//     done in a moment. Left un-rotated they are the more dangerous half anyway: a leaked master key
//     that still opens the stored refresh tokens is live access to every pooled Drive.
//   - **Chunks** are the entire contents of the vault. Each one must be pulled back from Drive,
//     opened, re-sealed and re-uploaded to *every* location it has. There is no way to re-key
//     ciphertext without reading it, and it is deliberately not made cheaper by storing a wrapped
//     per-chunk key beside the data — that would put key material next to the ciphertext, which
//     golden rule §2 #6 forbids and which ARCHITECTURE.md §6 specifically claims this design does not
//     do ("there is nothing beside the ciphertext to steal").
import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { chunkLocations, chunks, googleAccounts } from '@/db/schema';
import { resealChunk } from '@/lib/chunkCrypto';
import { openSecret, resealSecret } from '@/lib/crypto';
import { ACTIVE_KEY_ID } from '@/lib/keyring';
import * as drive from '@/drive/client';
import { fetchChunkBlob } from '@/services/storage';

export interface RotationStatus {
  activeKeyId: string;
  /** Chunks already sealed under the active key. */
  chunksOnActiveKey: number;
  /** Chunks still on a retired key — what is left to do. Zero means the old key can be dropped. */
  chunksOnOldKeys: number;
  /** Stored Google tokens still on a retired key. Cheap to finish; always finishes first. */
  accountsOnOldKeys: number;
  /** Every label still in use, so an admin knows which entries must stay in the environment. */
  keyIdsInUse: string[];
}

/**
 * Where the rotation has got to. Read by the admin Settings screen and by the rewrap job itself, which
 * uses `chunksOnOldKeys` as its "am I done" test rather than tracking a cursor — the data is the
 * progress marker, which is what makes the job safe to interrupt at any point.
 */
export async function getRotationStatus(): Promise<RotationStatus> {
  const perKey = await db
    .select({ keyId: chunks.keyId, count: sql<string>`count(*)` })
    .from(chunks)
    .groupBy(chunks.keyId);

  let onActive = 0;
  let onOld = 0;
  for (const row of perKey) {
    if (row.keyId === ACTIVE_KEY_ID) onActive += Number(row.count);
    else onOld += Number(row.count);
  }

  // Tokens carry their label as a prefix rather than a column, so this is counted in SQL against the
  // stored string. `not like 'active.%'` rather than a scan-and-parse in JS: there is no index that
  // would help either way at this scale, and one round trip beats reading every token out of the
  // database to look at its first few characters.
  const [tokenRow] = await db
    .select({ count: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(sql`${googleAccounts.refreshTokenEncrypted} not like ${ACTIVE_KEY_ID + '.%'}`);

  return {
    activeKeyId: ACTIVE_KEY_ID,
    chunksOnActiveKey: onActive,
    chunksOnOldKeys: onOld,
    accountsOnOldKeys: Number(tokenRow?.count ?? 0),
    keyIdsInUse: [...new Set(perKey.map((r) => r.keyId))].sort(),
  };
}

export interface RewrapReport {
  /** Google accounts whose tokens were moved onto the active key this pass. */
  tokensRewrapped: number;
  /** Chunks moved onto the active key this pass. */
  chunksRewrapped: number;
  /** Chunks this pass couldn't move — reported rather than thrown; see below. */
  chunksFailed: number;
  /** Chunks still on a retired key after this pass. Zero means rotation is complete. */
  chunksRemaining: number;
}

/**
 * Re-seals the stored Google tokens under the active key.
 *
 * Both columns move together in one row update: the refresh token is the one that matters, but leaving
 * the cached access token behind on a retired key would keep that key required for no benefit, and
 * `resealSecret` is a no-op on anything already current so re-running costs nothing.
 *
 * A single account that can't be opened is skipped, not fatal. That happens when its key has already
 * been removed from the environment — a real mistake, but one that must not stop the *other* accounts
 * from being rotated, and one whose fix (put the label back) is in the log line.
 */
async function rewrapAccountTokens(): Promise<number> {
  const rows = await db
    .select({
      id: googleAccounts.id,
      refreshTokenEncrypted: googleAccounts.refreshTokenEncrypted,
      accessTokenEncrypted: googleAccounts.accessTokenEncrypted,
    })
    .from(googleAccounts)
    .where(sql`${googleAccounts.refreshTokenEncrypted} not like ${ACTIVE_KEY_ID + '.%'}`);

  let rewrapped = 0;
  for (const row of rows) {
    try {
      await db
        .update(googleAccounts)
        .set({
          refreshTokenEncrypted: resealSecret(row.refreshTokenEncrypted),
          accessTokenEncrypted: row.accessTokenEncrypted ? resealSecret(row.accessTokenEncrypted) : null,
        })
        .where(eq(googleAccounts.id, row.id));
      rewrapped += 1;
    } catch (err) {
      // Names neither the account nor anything from the token (AGENTS.md §2 #5).
      console.warn(
        'Could not re-seal one pooled Drive’s stored credentials:',
        err instanceof Error ? err.message : 'unknown error',
      );
    }
  }
  return rewrapped;
}

/**
 * Moves one chunk onto the active key.
 *
 * The ordering is the same one `relocateCopy` argues for and for the same reason: **write the new
 * ciphertext to every location before the row changes**. A process killed in between leaves some
 * copies re-sealed and a row that still names the old key, and the next pass simply redoes them — the
 * copies it already wrote are overwritten with equivalent bytes. The reverse ordering would leave a row
 * claiming the new key over blobs still sealed with the old one, which is a file that cannot be read
 * and cannot be repaired, because nothing would know to look.
 *
 * The nonce is per chunk rather than per copy (`chunks.nonce`, ARCHITECTURE.md §4), so every copy has
 * to receive the *same* re-sealed blob — hence one `resealChunk` and a loop that uploads its output,
 * not one seal per location.
 */
async function rewrapChunk(chunk: {
  id: string;
  keyId: string;
  nonce: string;
  checksum: string;
}): Promise<boolean> {
  const locations = await db
    .select({
      id: chunkLocations.id,
      googleAccountId: chunkLocations.googleAccountId,
      remotePath: chunkLocations.remotePath,
    })
    .from(chunkLocations)
    .where(eq(chunkLocations.chunkId, chunk.id));

  if (locations.length === 0) {
    // Nothing to re-seal and nothing to read. This chunk is already unrecoverable and `rebuild-scan`
    // reports it as such; the rewrap must not stall on it forever, so the label is advanced to keep it
    // out of subsequent passes. The chunk is no more and no less lost than it was.
    await db.update(chunks).set({ keyId: ACTIVE_KEY_ID }).where(eq(chunks.id, chunk.id));
    return false;
  }

  const blob = await fetchChunkBlob(locations);
  const resealed = resealChunk(chunk.id, chunk.keyId, blob, chunk.nonce, chunk.checksum);

  // Written as new Drive files, then the rows repointed and the old blobs removed. Overwriting in
  // place would mean a window where the file at a recorded id is sealed with neither key cleanly.
  const written: { locationId: string; accountId: string; oldPath: string; newPath: string }[] = [];
  for (const location of locations) {
    const session = await driveSessionFor(location.googleAccountId);
    const newPath = await drive.uploadChunk(session, `${chunk.id}-${ACTIVE_KEY_ID}`, resealed.blob);
    written.push({
      locationId: location.id,
      accountId: location.googleAccountId,
      oldPath: location.remotePath,
      newPath,
    });
  }

  await db.transaction(async (tx) => {
    for (const entry of written) {
      await tx
        .update(chunkLocations)
        .set({ remotePath: entry.newPath })
        .where(eq(chunkLocations.id, entry.locationId));
    }
    await tx
      .update(chunks)
      .set({ nonce: resealed.nonce, keyId: resealed.keyId })
      .where(eq(chunks.id, chunk.id));
  });

  // Only now, and best-effort: the chunk is already readable through the new copies, so a failure here
  // is a storage leak rather than a loss, exactly as `releaseStoredLocations` treats the same case.
  for (const entry of written) {
    try {
      await drive.deleteChunk(await driveSessionFor(entry.accountId), entry.oldPath);
    } catch {
      console.warn('Could not remove a superseded chunk copy after re-keying; it will be left in place.');
    }
  }

  return true;
}

/** The decrypted tokens for one pooled Drive. Local to this module for the same reason storage.ts has one. */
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
 * One pass of the rotation — the `key-rewrap` housekeeping task.
 *
 * Small batches by default, and much smaller than the other jobs': each chunk here is a full download
 * plus an upload per copy, on a process with 512 MB that is also serving HTTP (ARCHITECTURE.md §9).
 * Rotating a real vault is meant to take many pings over hours or days. Nothing is degraded while it
 * runs — every chunk is readable under whichever key its own row names.
 *
 * Never throws for a chunk it can't move. A Drive that is unreachable now will be reachable later, and
 * failing the job would retry the whole batch on a backoff while the chunks behind it wait; the count
 * is reported instead so the outcome shows as `partial` rather than as success.
 */
export async function rewrapNextBatch(limit = 10): Promise<RewrapReport> {
  const tokensRewrapped = await rewrapAccountTokens();

  const pending = await db
    .select({ id: chunks.id, keyId: chunks.keyId, nonce: chunks.nonce, checksum: chunks.checksum })
    .from(chunks)
    .where(ne(chunks.keyId, ACTIVE_KEY_ID))
    .limit(limit);

  let chunksRewrapped = 0;
  let chunksFailed = 0;
  for (const chunk of pending) {
    try {
      if (await rewrapChunk(chunk)) chunksRewrapped += 1;
    } catch (err) {
      chunksFailed += 1;
      console.warn('Could not re-key one chunk:', err instanceof Error ? err.message : 'unknown error');
    }
  }

  const [remaining] = await db
    .select({ count: sql<string>`count(*)` })
    .from(chunks)
    .where(and(ne(chunks.keyId, ACTIVE_KEY_ID)));

  return {
    tokensRewrapped,
    chunksRewrapped,
    chunksFailed,
    chunksRemaining: Number(remaining?.count ?? 0),
  };
}
