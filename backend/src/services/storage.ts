// Where a chunk physically goes, and how the pool's books are kept (ARCHITECTURE.md §3 steps 4-5,
// §4 `chunk_locations`, §7 redundancy).
//
// This is the layer between the job runner and src/drive/client.ts: it decrypts the account tokens,
// picks target Drives, and keeps `google_accounts.used_bytes` honest. The Drive client stays free
// of database access; this module stays free of Google API calls beyond delegating to it.
import { and, asc, desc, eq, gte, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { chunkLocations, chunks, googleAccounts, nodes } from '@/db/schema';
import { CHUNK_OVERHEAD_BYTES, openChunk, sealChunk, sealedSizeOf } from '@/lib/chunkCrypto';
import { SealedSecretUnreadableError, openSecret, sealSecret } from '@/lib/crypto';
import { ConflictError } from '@/lib/errors';
import { getSetting } from '@/services/settings';
import { dataKeyFor } from '@/services/userKeys';
import * as drive from '@/drive/client';
import type { DriveSession } from '@/drive/client';

/**
 * Copies of every chunk, on that many *different* Google accounts — ARCHITECTURE.md §7 phase 1:
 * "each chunk is written to 2 different `google_accounts` ... sized so we can lose one entire
 * account and still rebuild".
 *
 * **This is the floor and the default, not the setting.** It became admin-tunable with the settings
 * surface (`src/services/settings.ts` `replicaCount`), and every code path below reads
 * {@link replicaCount} rather than this constant — but the registry pins the minimum at this value,
 * because §7's guarantee is that losing one whole account is survivable and a single copy is not.
 * It stays exported because the removal preflight and the tests both want to name the floor.
 */
export const REPLICA_COUNT = 2;

/** The configured number of copies (ARCHITECTURE.md §7, `settings.replicaCount`). */
export async function replicaCount(): Promise<number> {
  return getSetting('replicaCount');
}

/**
 * Bytes PineVault will never take on any one pooled Drive (`settings.driveReserveBytes`).
 *
 * A pooled Drive is usually somebody's *own* Drive: `google_accounts.used_bytes` starts at their photos
 * and their documents, read from Drive's `about.get` when the account was linked (ARCHITECTURE.md §4),
 * and grows as we charge chunk copies to it. So "free space" without a reserve means "every byte the
 * owner has left", and filling it stops their Google account working — no attachments, no photo backup,
 * no Docs. That is a household-visible failure PineVault would have caused on a Drive it was lent.
 *
 * Defaults to 0, the behaviour every existing deployment has, so switching it on is an admin's decision
 * (ARCHITECTURE.md §11).
 */
export async function driveReserveBytes(): Promise<number> {
  return getSetting('driveReserveBytes');
}

/**
 * The reserve in force for each account, as SQL: its own override if it has one, otherwise the
 * household setting (ARCHITECTURE.md §11, `google_accounts.reserve_bytes`).
 *
 * `coalesce` rather than a value copied onto every row at save time, so a household that moves the
 * setting moves every Drive that has not asked for something different — which is what "no override"
 * has to mean if the setting is to remain a setting.
 */
export function effectiveReserveBytes(householdReserveBytes: number) {
  return sql<number>`coalesce(${googleAccounts.reserveBytes}, ${householdReserveBytes})`;
}

/**
 * The free space on an account that PineVault is allowed to use, as SQL: what Drive reports free, less
 * the reserve in force for that Drive specifically, floored at zero.
 *
 * One expression shared by the allocator and the removal preflight (`src/services/accounts.ts`) rather
 * than written twice — the two have to agree, or a removal is approved against room the allocator will
 * then refuse to use, and the evacuation stalls part-way through with the Drive already marked
 * `leaving`. That is also why the per-Drive override lives *inside* this expression rather than being
 * resolved by each caller: a second place that decides what a reserve is, is a second answer.
 */
export function usableFreeBytes(householdReserveBytes: number) {
  return sql<number>`greatest(${googleAccounts.totalBytes} - ${googleAccounts.usedBytes} - ${effectiveReserveBytes(householdReserveBytes)}, 0)`;
}

/**
 * The accounts the allocator is allowed to write to: the grant works, and nobody has paused it
 * (`google_accounts.paused_at`, ARCHITECTURE.md §7 "pausing").
 *
 * Exported and shared rather than repeated, for the same reason {@link usableFreeBytes} is. The removal
 * preflight counts "how many other Drives could take this one's copies" and the rebalance picks donors
 * and recipients from the same set — a filter that disagreed with the allocator's would approve work the
 * allocator then refuses, which is the failure mode that leaves a Drive marked `leaving` forever.
 *
 * A **paused Drive is still read from.** It holds the household's files; a download, the rebuild's source
 * copy and an evacuation reading through it all go on working, because refusing to read a paused Drive
 * would make a pause into data loss.
 */
export function allocatableAccount() {
  // A raw fragment rather than `and(eq(...), isNull(...))` so it can be embedded in a `case` expression
  // as well as passed to `.where()` — the allocation summary needs it inside an aggregate
  // (`src/services/accounts.ts`), and `and()` is typed as possibly-undefined, which a template can't take.
  return sql`${googleAccounts.status} = 'active' and ${googleAccounts.pausedAt} is null`;
}

export interface ChunkPlacement {
  googleAccountId: string;
  remotePath: string;
  /**
   * How long this copy's upload to Google took, in milliseconds — recorded on the row so the storage
   * report can average it over any window (`chunk_locations.placed_ms`). Absent when the placement is
   * being *read* rather than written, which is most of this module's uses of this shape.
   */
  placedMs?: number;
}

/**
 * Loads an account's decrypted tokens. The plaintext never leaves this process (AGENTS.md §2 #3).
 *
 * **A token that will not open marks the Drive rather than only failing the caller.** A stored token is
 * sealed under a master-key label (ARCHITECTURE.md §6), so if that label's key is replaced without the
 * old one being retired, every token written before the swap becomes unreadable — permanently, and for
 * every caller. Left as a bare throw, that Drive stays `active`, `chooseTargets` keeps picking it because
 * it has the most free space, and **every** upload in the household fails with a GCM error in the server
 * log and a generic sentence in the member's tray.
 *
 * Marking it `revoked` is what §8's token-check promises for the equivalent case: the condition "surfaces
 * on the Accounts page instead of inside a member's failed upload". The allocator only writes to `active`
 * accounts, so one poisoned upload is the most this can cost, and the remedy the Accounts screen already
 * offers — re-consent — is exactly the right one: a renewal rewrites both tokens under the current key.
 */
async function driveSession(accountId: string): Promise<DriveSession> {
  const [account] = await db.select().from(googleAccounts).where(eq(googleAccounts.id, accountId)).limit(1);
  if (!account) throw new ConflictError('One of the pooled Drives is no longer available.');

  try {
    return {
      accountId: account.id,
      refreshToken: openSecret(account.refreshTokenEncrypted),
      accessToken: account.accessTokenEncrypted ? openSecret(account.accessTokenEncrypted) : null,
      accessTokenExpiresAt: account.tokenExpiresAt,
    };
  } catch (err) {
    if (!(err instanceof SealedSecretUnreadableError)) throw err;
    await markGrantUnreadable(accountId, err);
    throw new ConflictError(
      "One of the pooled Drives can't be used right now — its stored permission needs renewing. " +
        'An admin can renew it from the Accounts screen.',
    );
  }
}

/**
 * Takes a Drive whose stored token cannot be opened out of the allocator's reach and onto the Accounts
 * screen, where the button that fixes it lives.
 *
 * The message is safe to log in full: {@link SealedSecretUnreadableError} carries a key **label** and the
 * names of two environment variables, never key material and never a token (golden rule §2 #5).
 */
async function markGrantUnreadable(accountId: string, err: SealedSecretUnreadableError): Promise<void> {
  // `leaving` is deliberately not overwritten: a Drive on its way out has no grant worth worrying about
  // (the same exclusion §8's token-check makes), and taking it back to `revoked` would strand the
  // evacuation that is trying to finish.
  const [changed] = await db
    .update(googleAccounts)
    .set({ status: 'revoked' })
    .where(and(eq(googleAccounts.id, accountId), eq(googleAccounts.status, 'active')))
    .returning({ id: googleAccounts.id });
  if (changed) console.warn(`Drive ${accountId} marked as needing re-consent. ${err.message}`);
}

/**
 * Re-seals a freshly minted access token so the next cold start doesn't have to mint another one.
 * Fire-and-forget with its rejection handled: the transfer that triggered the refresh is already
 * succeeding on the new token, and failing it over a cache write would be perverse.
 */
function persistRefreshedToken(accountId: string): drive.OnTokensRefreshed {
  return ({ accessToken, expiresAt }) => {
    void db
      .update(googleAccounts)
      .set({ accessTokenEncrypted: sealSecret(accessToken), tokenExpiresAt: expiresAt })
      .where(eq(googleAccounts.id, accountId))
      .catch(() => console.warn('Could not cache a refreshed Google access token; it will be re-minted.'));
  };
}

/**
 * Picks the Drives for one chunk's copies: the ones with the most free space that aren't already
 * holding this chunk (ARCHITECTURE.md §3 step 4). Two rows for the same account would look like
 * redundancy while being none, so "different accounts" is the whole point of the exclusion.
 *
 * "Free space" here means {@link usableFreeBytes} — what the Drive has left *minus the reserve its
 * owner is entitled to keep*. A Drive with room only inside its reserve is not a candidate, exactly as
 * if it were full, which is what makes the headroom a real limit rather than a displayed one.
 */
async function chooseTargets(byteSize: number, excludeAccountIds: string[]): Promise<string[]> {
  const freeBytes = usableFreeBytes(await driveReserveBytes());

  const candidates = await db
    .select({ id: googleAccounts.id })
    .from(googleAccounts)
    .where(
      and(
        allocatableAccount(),
        gte(freeBytes, byteSize),
        excludeAccountIds.length > 0 ? notInArray(googleAccounts.id, excludeAccountIds) : undefined,
      ),
    )
    .orderBy(desc(freeBytes))
    .limit(await replicaCount());

  return candidates.map((c) => c.id);
}

/**
 * How many active Drives could take a copy of something this size right now, reserve included.
 *
 * The same question `chooseTargets` asks, without picking anything — so the restore drill and the admin
 * screens can say "the pool cannot do this" *before* spending Google traffic finding out
 * (`src/services/restoreDrill.ts`). Sharing the expression is the point: an answer computed differently
 * here would tell an admin a drill will work and then have it fail on its second step.
 */
export async function countActiveAccountsWithRoom(byteSize: number): Promise<number> {
  const freeBytes = usableFreeBytes(await driveReserveBytes());
  const [row] = await db
    .select({ count: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(and(allocatableAccount(), gte(freeBytes, byteSize)));
  return Number(row?.count ?? 0);
}

/** Drives an admin has paused (`google_accounts.paused_at`) — what a refusal has to mention. */
export async function countPausedAccounts(): Promise<number> {
  const [row] = await db
    .select({ count: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(and(eq(googleAccounts.status, 'active'), sql`${googleAccounts.pausedAt} is not null`));
  return Number(row?.count ?? 0);
}

/**
 * Writes every copy of one already-encrypted chunk and returns where they landed. Nothing is
 * recorded in the database here — the caller commits the whole file's rows at once, so a job that
 * dies mid-file leaves no half-written chunk map behind.
 *
 * Refuses rather than degrading when the pool can't hold {@link REPLICA_COUNT} copies: a file
 * stored once looks stored but isn't survivable, and silently dropping to one copy would void the
 * guarantee in ARCHITECTURE.md §7 without anyone noticing (AGENTS.md §12 "fail safe").
 *
 * **The copies are written concurrently, not one after another.** They go to different Drives by
 * construction ({@link chooseTargets} excludes an account already holding this chunk), so there is no
 * shared rate limit or connection between them worth serializing for — only wall-clock, which used to
 * be `REPLICA_COUNT` round trips to Google back to back for every single chunk of every upload. If one
 * copy fails while another has already landed, the one that landed is rolled back before the error
 * propagates: {@link placeChunk} promises all of `wanted` or none, exactly as it did when a failure
 * partway through the sequential loop left only the earlier copies to roll back.
 */
export async function placeChunk(chunkId: string, blob: Buffer): Promise<ChunkPlacement[]> {
  const wanted = await replicaCount();
  const targets = await chooseTargets(blob.length, []);
  if (targets.length < wanted) {
    // Names the reserve when one is set, because otherwise this refusal is unexplainable from a Drive
    // that visibly has gigabytes left (DESIGN.md §6.5 — a refusal has to say what would fix it).
    const reserve = await driveReserveBytes();
    const paused = await countPausedAccounts();
    throw new ConflictError(
      `This file needs room on ${wanted} different Drives in the pool and there aren't ${wanted} with space right now.` +
        (reserve > 0 ? ' Each Drive is also being kept partly free by a household setting.' : '') +
        // A paused Drive with gigabytes free is the one way this refusal is otherwise unexplainable: the
        // admin can see the space and the app is declining to use it, on purpose (DESIGN.md §6.5 — a
        // refusal has to name what would fix it).
        (paused > 0
          ? ` ${paused === 1 ? 'One Drive is paused' : `${paused} Drives are paused`} and is not being written to.`
          : ''),
    );
  }

  const outcomes = await Promise.allSettled(
    targets.map((accountId, copyIndex) => writeCopyTo(chunkId, blob, accountId, copyIndex)),
  );

  const placements = outcomes
    .filter((o): o is PromiseFulfilledResult<ChunkPlacement> => o.status === 'fulfilled')
    .map((o) => o.value);
  const failure = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected');

  if (failure) {
    // At least one Drive took its copy; the chunk isn't survivable at fewer than `wanted`, so that
    // copy is not left as an orphan the redundancy scan would otherwise have to find later.
    if (placements.length > 0) await rollbackPlacements(placements);
    throw failure.reason;
  }

  return placements;
}

/**
 * Uploads one copy of an already-encrypted chunk to one named Drive and times it.
 *
 * The single place a copy is written, shared by the three callers that need one — a new file
 * ({@link placeChunk}), a missing copy being restored ({@link addChunkCopy}) and a copy being moved to
 * even out the pool ({@link moveCopyTo}). Nothing is recorded in the database here: each caller commits
 * the row in the transaction that also charges the account, so a process that dies mid-write leaves a
 * surplus blob on Drive rather than a row pointing at nothing.
 *
 * The timing is wall-clock around the Drive call only, so it measures Google and the network rather than
 * this process's own chunking and encryption. That is the figure worth reporting: it is the one an admin
 * cannot do anything about except by noticing it.
 */
async function writeCopyTo(
  chunkId: string,
  blob: Buffer,
  accountId: string,
  copyIndex: number,
): Promise<ChunkPlacement> {
  const session = await driveSession(accountId);
  const startedAt = Date.now();
  const remotePath = await drive.uploadChunk(
    session,
    `${chunkId}-${copyIndex}`,
    blob,
    persistRefreshedToken(accountId),
  );
  return { googleAccountId: accountId, remotePath, placedMs: Date.now() - startedAt };
}

/** Pulls one copy back, trying each location before giving up — that is what the second copy is for. */
export async function fetchChunkBlob(locations: ChunkPlacement[]): Promise<Buffer> {
  let lastError: unknown = null;
  for (const location of locations) {
    try {
      const session = await driveSession(location.googleAccountId);
      return await drive.downloadChunk(session, location.remotePath, persistRefreshedToken(location.googleAccountId));
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new ConflictError('This file has no readable copy in the pool.');
}

export interface StoredChunk {
  id: string;
  index: number;
  sizeBytes: number;
  nonce: string;
  checksum: string;
  placements: ChunkPlacement[];
  /** Ciphertext length — what the target Drives actually spend, which is what the pool counts. */
  storedBytes: number;
}

/**
 * Commits a finished file's chunk map and charges the pool for it, in one transaction. Per-account
 * `used_bytes` is incremented by the ciphertext length of each copy so the allocator's idea of free
 * space matches what is really on those Drives.
 */
export async function commitChunks(nodeId: string, stored: StoredChunk[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const chunk of stored) {
      await tx.insert(chunks).values({
        id: chunk.id,
        nodeId,
        index: chunk.index,
        sizeBytes: chunk.sizeBytes,
        nonce: chunk.nonce,
        checksum: chunk.checksum,
      });
      for (const placement of chunk.placements) {
        await tx.insert(chunkLocations).values({
          chunkId: chunk.id,
          googleAccountId: placement.googleAccountId,
          remotePath: placement.remotePath,
          placedMs: placement.placedMs ?? null,
        });
        await tx
          .update(googleAccounts)
          .set({ usedBytes: sql`${googleAccounts.usedBytes} + ${chunk.storedBytes}` })
          .where(eq(googleAccounts.id, placement.googleAccountId));
      }
    }
  });
}

export interface DetachedLocation {
  googleAccountId: string;
  remotePath: string;
  sizeBytes: number;
}

/**
 * Everything the given nodes have on Drive, read *before* they are deleted. `chunks` cascades from
 * `nodes` at the database level, so once the delete runs there is nothing left to tell us which
 * Drive files to clean up — this has to be captured first.
 *
 * `sizeBytes` is the **ciphertext** length, which is what {@link commitChunks} charged the account
 * and therefore what {@link releaseStoredLocations} has to credit back. `chunks.size_bytes` is the
 * plaintext length, so the tag has to be added on: returning it raw was a 16-bytes-per-copy upward
 * drift in the pool's books on every delete.
 */
export async function collectStoredLocations(nodeIds: string[]): Promise<DetachedLocation[]> {
  if (nodeIds.length === 0) return [];
  const rows = await db
    .select({
      googleAccountId: chunkLocations.googleAccountId,
      remotePath: chunkLocations.remotePath,
      plaintextBytes: chunks.sizeBytes,
    })
    .from(chunkLocations)
    .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
    .where(inArray(chunks.nodeId, nodeIds));
  return rows.map(({ plaintextBytes, ...rest }) => ({ ...rest, sizeBytes: sealedSizeOf(plaintextBytes) }));
}

/**
 * The same thing for everything one member owns — what removing them from the household has to clean
 * up (`src/services/members.ts`).
 *
 * Deliberately not `collectStoredLocations(everyNodeIdTheyOwn)`: that would mean reading their whole
 * tree first and then sending every id back as an `in (…)` list. Joining through `nodes` asks the
 * question in one round trip, which at Neon's latency (ARCHITECTURE.md §10) is the difference that
 * matters for a member with a lot of files.
 */
export async function collectOwnerStoredLocations(ownerUserId: string): Promise<DetachedLocation[]> {
  const rows = await db
    .select({
      googleAccountId: chunkLocations.googleAccountId,
      remotePath: chunkLocations.remotePath,
      plaintextBytes: chunks.sizeBytes,
    })
    .from(chunkLocations)
    .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
    .innerJoin(nodes, eq(nodes.id, chunks.nodeId))
    .where(eq(nodes.ownerUserId, ownerUserId));
  return rows.map(({ plaintextBytes, ...rest }) => ({ ...rest, sizeBytes: sealedSizeOf(plaintextBytes) }));
}

/**
 * Removes orphaned copies from Drive and gives the pool its space back. Best-effort per copy: the
 * member's file is already gone from their tree, and what stays behind is ciphertext whose key was
 * never written down (src/lib/chunkCrypto.ts), so a stuck delete is a storage leak rather than a
 * disclosure.
 */
export async function releaseStoredLocations(locations: DetachedLocation[]): Promise<void> {
  for (const location of locations) {
    try {
      const session = await driveSession(location.googleAccountId);
      await drive.deleteChunk(session, location.remotePath, persistRefreshedToken(location.googleAccountId));
      await db
        .update(googleAccounts)
        .set({ usedBytes: sql`greatest(${googleAccounts.usedBytes} - ${location.sizeBytes}, 0)` })
        .where(eq(googleAccounts.id, location.googleAccountId));
    } catch {
      console.warn('Could not remove a stored chunk copy from a pooled Drive; it will be left in place.');
    }
  }
}

/**
 * The chunk map a download walks, in order (ARCHITECTURE.md §3 "Read" step 3).
 *
 * Carries no key material of any kind — every caller already knows (or looks up) the node's owner and
 * unseals that member's own data key once, via `src/services/userKeys.ts`, rather than this function
 * naming a key per row (`src/lib/chunkCrypto.ts`).
 */
export async function getChunkMap(nodeId: string) {
  const rows = await db
    .select({
      id: chunks.id,
      index: chunks.index,
      nonce: chunks.nonce,
      checksum: chunks.checksum,
      sizeBytes: chunks.sizeBytes,
    })
    .from(chunks)
    .where(eq(chunks.nodeId, nodeId))
    .orderBy(chunks.index);

  const locations = await db
    .select({
      chunkId: chunkLocations.chunkId,
      googleAccountId: chunkLocations.googleAccountId,
      remotePath: chunkLocations.remotePath,
    })
    .from(chunkLocations)
    .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
    .where(eq(chunks.nodeId, nodeId));

  return rows.map((chunk) => ({
    ...chunk,
    locations: locations
      .filter((l) => l.chunkId === chunk.id)
      .map((l) => ({ googleAccountId: l.googleAccountId, remotePath: l.remotePath })),
  }));
}

/**
 * Undoes the Drive writes of an upload that failed partway. `sizeBytes: 0` is deliberate — a failed
 * job never reached {@link commitChunks}, so nothing was ever charged to `used_bytes` and there is
 * nothing to credit back; only the Drive files need removing.
 */
export async function rollbackPlacements(placements: ChunkPlacement[]): Promise<void> {
  await releaseStoredLocations(placements.map((p) => ({ ...p, sizeBytes: 0 })));
}

// ── Taking an account back out of the pool (ARCHITECTURE.md §7 "rebuild") ────

export interface AccountLoad {
  /** Chunk copies physically on this account. */
  copies: number;
  /** Distinct files with at least one copy here — Screen 12 states this figure to the admin. */
  files: number;
  /**
   * What the pool must find room for elsewhere before this account can leave, in ciphertext bytes.
   *
   * Deliberately *not* `google_accounts.used_bytes`: that column starts at whatever Drive's
   * `about.get` reported when the account was linked (ARCHITECTURE.md §4), so it includes the
   * owner's own photos and documents — none of which PineVault has to rebuild anywhere. Only what
   * we put there counts, which is exactly what `chunk_locations` records.
   */
  storedBytes: number;
}

/** What PineVault is actually keeping on one pooled Drive (ARCHITECTURE.md §4 `chunk_locations`). */
export async function measureAccountLoad(accountId: string): Promise<AccountLoad> {
  const [row] = await db
    .select({
      copies: sql<string>`count(*)`,
      files: sql<string>`count(distinct ${chunks.nodeId})`,
      plaintextBytes: sql<string>`coalesce(sum(${chunks.sizeBytes}), 0)`,
    })
    .from(chunkLocations)
    .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
    .where(eq(chunkLocations.googleAccountId, accountId));

  const copies = Number(row?.copies ?? 0);
  return {
    copies,
    files: Number(row?.files ?? 0),
    storedBytes: Number(row?.plaintextBytes ?? 0) + copies * CHUNK_OVERHEAD_BYTES,
  };
}

/**
 * Writes one more copy of a chunk onto a Drive that isn't already holding it, reading the bytes from
 * whichever existing copy answers first. Returns where it landed, or null when no account in the pool
 * has room — which is a refusal to report, not an error to throw, because the two callers want to say
 * different things about it.
 *
 * Shared by both of ARCHITECTURE.md §7's re-replication triggers: a departing account (below) and a
 * chunk that has fallen behind on its own ({@link rebuildUnderReplicatedChunks}).
 */
async function addChunkCopy(
  chunkId: string,
  holders: ChunkPlacement[],
): Promise<ChunkPlacement | null> {
  // Reading through every location means a Drive whose token has already lapsed is no obstacle: any
  // surviving copy is a perfectly good source (ARCHITECTURE.md §7).
  const blob = await fetchChunkBlob(holders);

  const [target] = await chooseTargets(
    blob.length,
    holders.map((h) => h.googleAccountId),
  );
  if (!target) return null;

  const placement = await writeCopyTo(chunkId, blob, target, holders.length + 1);
  await recordCopy(chunkId, placement, blob.length);
  return placement;
}

/**
 * Records a copy that has already reached Drive: the location row and the account's charge, in one
 * transaction so the pool's books can never say a Drive is holding something it has no row for.
 *
 * The charge is the **ciphertext** length, which is what the Drive actually spends — the same figure
 * {@link commitChunks} uses and the same one {@link releaseStoredLocations} credits back.
 */
async function recordCopy(chunkId: string, placement: ChunkPlacement, storedBytes: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(chunkLocations).values({
      chunkId,
      googleAccountId: placement.googleAccountId,
      remotePath: placement.remotePath,
      placedMs: placement.placedMs ?? null,
    });
    await tx
      .update(googleAccounts)
      .set({ usedBytes: sql`${googleAccounts.usedBytes} + ${storedBytes}` })
      .where(eq(googleAccounts.id, placement.googleAccountId));
  });
}

/**
 * Restores one named chunk to {@link replicaCount} copies, rather than scanning the pool for whatever
 * is short.
 *
 * Exists for the restore drill (`src/services/restoreDrill.ts`), which has to prove that *its own* chunk
 * was rebuilt — `rebuildUnderReplicatedChunks` would happily repair somebody else's chunk in the same
 * pass and report success, which is not the same assertion. Returns how many copies it added, so the
 * caller can tell "already fine" from "repaired".
 */
export async function rebuildChunkCopies(chunkId: string): Promise<number> {
  const wanted = await replicaCount();
  const holders = await locationsOf(chunkId);
  if (holders.length === 0) {
    throw new ConflictError('That piece has no copy left anywhere, so there is nothing to rebuild it from.');
  }

  let added = 0;
  while (holders.length < wanted) {
    const copy = await addChunkCopy(chunkId, holders);
    if (!copy) throw new ConflictError('No other Drive in the pool has room for another copy right now.');
    holders.push(copy);
    added += 1;
  }
  return added;
}

/**
 * Asks Google whether one copy is still there, through this module's own token handling.
 *
 * The drill needs it to *prove* a copy is gone after destroying it, and to prove both are gone after
 * cleaning up. Kept here rather than in the drill so `driveSession` stays private and no second module
 * opens a stored token (ARCHITECTURE.md §2).
 */
export async function checkCopyPresence(location: ChunkPlacement): Promise<drive.CopyPresence> {
  return drive.checkChunkPresence(
    await driveSession(location.googleAccountId),
    location.remotePath,
    persistRefreshedToken(location.googleAccountId),
  );
}

/** Everywhere a chunk currently has a copy. */
async function locationsOf(chunkId: string, excludeAccountId?: string): Promise<ChunkPlacement[]> {
  return db
    .select({ googleAccountId: chunkLocations.googleAccountId, remotePath: chunkLocations.remotePath })
    .from(chunkLocations)
    .where(
      excludeAccountId
        ? and(eq(chunkLocations.chunkId, chunkId), ne(chunkLocations.googleAccountId, excludeAccountId))
        : eq(chunkLocations.chunkId, chunkId),
    );
}

/**
 * Moves one copy off the outgoing account, having first made sure the chunk it belongs to has
 * {@link REPLICA_COUNT} copies somewhere else.
 *
 * The new copy is written *before* the old one is taken away, never the other way round: a process
 * that dies in between leaves a chunk with an extra copy, which costs a little space, while the
 * reverse would leave one with too few — and ARCHITECTURE.md §7's guarantee is the whole point of
 * the exercise.
 */
async function relocateCopy(
  outgoingAccountId: string,
  copy: { id: string; chunkId: string; remotePath: string; plaintextBytes: number },
): Promise<void> {
  const storedBytes = sealedSizeOf(copy.plaintextBytes);
  const elsewhere = await locationsOf(copy.chunkId, outgoingAccountId);

  // Already covered — an earlier pass got this far before stopping, so there is nothing to write
  // and this copy is simply surplus. Skipping the transfer is what makes the job resumable without
  // over-replicating or double-charging.
  if (elsewhere.length < (await replicaCount())) {
    const added = await addChunkCopy(copy.chunkId, [
      { googleAccountId: outgoingAccountId, remotePath: copy.remotePath },
      ...elsewhere,
    ]);
    if (!added) {
      throw new ConflictError(
        'No other Drive in the pool has room for a copy of this file, so this account cannot leave yet.',
      );
    }
  }

  // Take the outgoing copy off that Drive and credit the account back, then forget the row. Doing
  // the row last means a crash here leaves a location pointing at a blob that's already gone, which
  // the next pass heals: the chunk is covered by then, so it takes this branch and just retries the
  // (harmless) delete.
  await releaseStoredLocations([
    { googleAccountId: outgoingAccountId, remotePath: copy.remotePath, sizeBytes: storedBytes },
  ]);
  await db.delete(chunkLocations).where(eq(chunkLocations.id, copy.id));
}

/**
 * One pass of emptying an account so it can leave the pool: re-replicates what it holds onto other
 * Drives, a batch at a time, and reports how many copies are still on it. This is ARCHITECTURE.md
 * §7's rebuild driven by a departure rather than by a loss.
 *
 * Batched because the free tier gives this process 512 MB and one 8 MiB chunk plus its ciphertext is
 * in memory at a time (ARCHITECTURE.md §9); the caller loops until the count reaches zero.
 */
export async function evacuateAccountCopies(outgoingAccountId: string, batchSize = 20): Promise<number> {
  const pending = await db
    .select({
      id: chunkLocations.id,
      chunkId: chunkLocations.chunkId,
      remotePath: chunkLocations.remotePath,
      plaintextBytes: chunks.sizeBytes,
    })
    .from(chunkLocations)
    .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
    .where(eq(chunkLocations.googleAccountId, outgoingAccountId))
    .limit(batchSize);

  for (const copy of pending) {
    await relocateCopy(outgoingAccountId, copy);
  }

  const [remaining] = await db
    .select({ copies: sql<string>`count(*)` })
    .from(chunkLocations)
    .where(eq(chunkLocations.googleAccountId, outgoingAccountId));

  return Number(remaining?.copies ?? 0);
}

// ── Re-keying a member's tree onto a new owner's data key (DESIGN.md §4.12 "Handing over a tree") ──

/**
 * Moves one chunk from its old owner's data key onto its new owner's, in place — every Drive copy
 * overwritten with a freshly sealed blob at the *same* remote path, so `chunk_locations.remote_path`
 * never has to change and no copy is ever left uncounted mid-pass.
 *
 * This exists because `transferMemberTree` (`src/services/members.ts`) only flips `nodes.owner_user_id`
 * — it never touches Drive. Under the shared master-derived key that used to be harmless; under a
 * per-member data key (ARCHITECTURE.md §6 "Per-user data keys") it leaves the recipient holding
 * ciphertext sealed with somebody else's key, which their own key can never open. This is the step that
 * makes the ownership change actually true rather than just a row in Postgres.
 *
 * Same nonce-freshness rule `resealChunk` used to keep for master-key rotation: a new IV is drawn even
 * though the key is what's changing, because "never reuse an IV" is cheaper to keep absolute than
 * conditional.
 *
 * Each location's **new** blob is uploaded before its old one is deleted — the same ordering
 * `relocateCopy` and the old `rewrapChunk` both argued for, and for the same reason: a process killed
 * between the two calls should lose at worst a stray old-key blob at Google (a storage leak, cleaned up
 * on the retry once the row's new path makes it findable again), never the chunk's only readable copy.
 * The next pass simply re-fetches (still under the old key, since the row hasn't moved to the new
 * nonce/checksum yet) and redoes this one chunk from the top — `uploadChunk` costs nothing to repeat.
 */
async function rekeyChunk(
  chunk: { id: string; nonce: string; checksum: string },
  fromKey: Buffer,
  toKey: Buffer,
): Promise<void> {
  const locations = await db
    .select({ id: chunkLocations.id, googleAccountId: chunkLocations.googleAccountId, remotePath: chunkLocations.remotePath })
    .from(chunkLocations)
    .where(eq(chunkLocations.chunkId, chunk.id));
  if (locations.length === 0) return; // Already lost; nothing to re-key and nothing to make readable.

  const blob = await fetchChunkBlob(locations);
  const plaintext = openChunk(fromKey, chunk.id, blob, chunk.nonce, chunk.checksum);
  const resealed = sealChunk(toKey, chunk.id, plaintext);

  for (const location of locations) {
    const session = await driveSession(location.googleAccountId);
    const newPath = await drive.uploadChunk(
      session,
      `${chunk.id}-transfer`,
      resealed.blob,
      persistRefreshedToken(location.googleAccountId),
    );
    await db.update(chunkLocations).set({ remotePath: newPath }).where(eq(chunkLocations.id, location.id));
    // Best-effort, and only now: the chunk is already readable through the new copy, so a failure here is
    // a storage leak rather than a loss — the same trade `releaseStoredLocations` documents elsewhere.
    try {
      await drive.deleteChunk(session, location.remotePath, persistRefreshedToken(location.googleAccountId));
    } catch {
      console.warn('Could not remove a superseded chunk copy after a tree transfer; it will be left in place.');
    }
  }

  // Only once every copy is confirmed re-sealed and repointed does the row itself change — a crash
  // before this line means the next pass re-derives the same old key from the row's still-old nonce and
  // simply repeats the (idempotent) work above.
  await db
    .update(chunks)
    .set({ nonce: resealed.nonce, checksum: resealed.checksum })
    .where(eq(chunks.id, chunk.id));
}

/**
 * One batch of re-keying a departing member's whole tree onto the recipient's data key — the work
 * `transferMemberTree` queues rather than doing inline (golden rule §2 #7: a household's whole tree is
 * exactly the kind of Drive traffic that does not belong in an HTTP handler).
 *
 * Selects **nodes**, not chunks, by `pending_rekey_from_user_id = fromUserId` — that column is the
 * resume cursor, and clearing it per node (once every one of that node's chunks is confirmed re-keyed)
 * is what makes a batch shrink on every pass rather than reprocessing the same rows forever, the same
 * property `chunks.verified_at` gives the integrity scan.
 *
 * `fromUserId` is passed rather than re-derived from the column, because a node can only ever be
 * mid-transfer from one previous owner at a time in this design (the column is cleared before a second
 * transfer of the same file could begin), so the caller already knows it from the `jobs` payload.
 */
export async function rekeyMemberTree(
  fromUserId: string,
  toUserId: string,
  batchSize = 10,
): Promise<{ remaining: number }> {
  const fromKey = await dataKeyFor(fromUserId);
  const toKey = await dataKeyFor(toUserId);

  const pendingNodes = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.pendingRekeyFromUserId, fromUserId), eq(nodes.ownerUserId, toUserId)))
    .limit(batchSize);

  for (const node of pendingNodes) {
    const nodeChunks = await db
      .select({ id: chunks.id, nonce: chunks.nonce, checksum: chunks.checksum })
      .from(chunks)
      .where(eq(chunks.nodeId, node.id));

    for (const chunk of nodeChunks) {
      await rekeyChunk(chunk, fromKey, toKey);
    }

    // Cleared only after every chunk on this node is confirmed re-keyed — a crash partway through a
    // node's chunks leaves the column set, so the next pass re-selects this same node and simply
    // finishes it; `rekeyChunk` itself is idempotent per chunk (it re-derives from the row's own nonce,
    // which only moves once the new blob is confirmed written).
    await db.update(nodes).set({ pendingRekeyFromUserId: null }).where(eq(nodes.id, node.id));
  }

  const [remaining] = await db
    .select({ count: sql<string>`count(*)` })
    .from(nodes)
    .where(and(eq(nodes.pendingRekeyFromUserId, fromUserId), eq(nodes.ownerUserId, toUserId)));

  return { remaining: Number(remaining?.count ?? 0) };
}

/** How many of a transfer's nodes are still waiting on the re-key job — what the admin's progress bar reads. */
export async function countPendingRekeyNodes(fromUserId: string, toUserId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<string>`count(*)` })
    .from(nodes)
    .where(and(eq(nodes.pendingRekeyFromUserId, fromUserId), eq(nodes.ownerUserId, toUserId)));
  return Number(row?.count ?? 0);
}

// ── Rebuilding what fell behind (ARCHITECTURE.md §7 "loss") ─────────────────

export interface UnderReplicatedChunk {
  chunkId: string;
  nodeId: string;
  copies: number;
}

/**
 * Chunks with fewer than {@link REPLICA_COUNT} copies — ARCHITECTURE.md §7's rebuild query, and the
 * count behind Screen 9's "files that currently exist in only one copy".
 *
 * A `left join` rather than an inner one, so a chunk that has lost *every* copy still shows up. Those
 * are the ones that matter most and the ones an inner join would silently hide — which is why the
 * count below is over `google_account_id` and not over `chunk_locations.id`: a left join produces one
 * NULL row for a chunk with no locations at all, and `count()` of a NULL column is 0 where `count()`
 * of the row would be 1. Counting the id would report an unrecoverable chunk as having one copy.
 *
 * **`distinct`, because what the guarantee is about is accounts, not rows.** Two rows naming the same
 * Drive are one copy for every purpose that matters here. Migration `0005` makes that pair unique so
 * the situation cannot arise going forward, but this query is also what would *find* it on a database
 * written before that index existed — counting rows there reports the damage as health, and a chunk
 * nothing reports is a chunk nothing repairs.
 */
export async function findUnderReplicatedChunks(limit = 50): Promise<UnderReplicatedChunk[]> {
  const wanted = await replicaCount();
  const distinctHolders = sql<string>`count(distinct ${chunkLocations.googleAccountId})`;
  const rows = await db
    .select({
      chunkId: chunks.id,
      nodeId: chunks.nodeId,
      copies: distinctHolders,
    })
    .from(chunks)
    .leftJoin(chunkLocations, eq(chunkLocations.chunkId, chunks.id))
    .groupBy(chunks.id, chunks.nodeId)
    .having(sql`count(distinct ${chunkLocations.googleAccountId}) < ${wanted}`)
    .limit(limit);

  return rows.map((r) => ({ ...r, copies: Number(r.copies) }));
}

export interface RedundancyCounts {
  /** Files with at least one chunk below {@link REPLICA_COUNT} copies — Screen 9's headline figure. */
  underReplicatedFiles: number;
  /**
   * Files with at least one chunk that has no copy left anywhere. A strictly worse condition than the
   * above and counted separately, because "this file is one Drive away from gone" and "this file is
   * already gone" are not the same sentence to say to an admin.
   */
  unrecoverableFiles: number;
}

/**
 * The redundancy state of the whole pool, as file counts rather than chunk counts — an admin thinks in
 * files, and one thin chunk is enough to put a file at risk (Screens.md Screen 9).
 *
 * Chunk rows only ever exist for files that finished uploading: `commitChunks` writes a file's chunks
 * and their locations in one transaction, so a failed or abandoned upload leaves none behind. That is
 * why nothing here filters on `nodes.state`.
 */
export async function countRedundancyGaps(): Promise<RedundancyCounts> {
  // `count(distinct google_account_id)`, for the two reasons spelled out on
  // `findUnderReplicatedChunks`: it keeps a chunk with no locations at 0 rather than 1 under the left
  // join, and it counts *accounts* rather than rows, so two rows naming one Drive are the single copy
  // they actually are. Screen 9 is the admin's only view of redundancy — it reporting "healthy" over
  // a single-homed chunk is the one wrong answer this figure must never give.
  const perChunk = db
    .select({
      nodeId: chunks.nodeId,
      copies: sql<number>`count(distinct ${chunkLocations.googleAccountId})`.as('copies'),
    })
    .from(chunks)
    .leftJoin(chunkLocations, eq(chunkLocations.chunkId, chunks.id))
    .groupBy(chunks.id, chunks.nodeId)
    .as('per_chunk');

  const [row] = await db
    .select({
      underReplicatedFiles: sql<string>`count(distinct ${perChunk.nodeId}) filter (where ${perChunk.copies} < ${await replicaCount()})`,
      unrecoverableFiles: sql<string>`count(distinct ${perChunk.nodeId}) filter (where ${perChunk.copies} = 0)`,
    })
    .from(perChunk);

  return {
    underReplicatedFiles: Number(row?.underReplicatedFiles ?? 0),
    unrecoverableFiles: Number(row?.unrecoverableFiles ?? 0),
  };
}

export interface RebuildReport {
  /** Chunks that were short and now aren't. */
  repaired: number;
  /** Chunks still short because no account had room — the pool needs more space. */
  noRoom: number;
  /**
   * Chunks with no copy left anywhere. Nothing can rebuild these: the bytes are gone, and the only
   * honest thing to do is report them rather than retry forever.
   */
  unrecoverable: number;
}

/**
 * Restores the missing copies of whatever has fallen below {@link REPLICA_COUNT} — the *loss* half of
 * ARCHITECTURE.md §7's re-replication, driven by the scheduled housekeeping ping (§8, §9) rather than
 * by an admin removing a Drive.
 *
 * Never throws for a chunk it simply can't fix. A pool with no room and a chunk with no surviving copy
 * are both permanent-until-something-changes conditions, and failing the job would only retry them on
 * a backoff while starving the chunks that *could* be repaired in the same pass.
 */
export async function rebuildUnderReplicatedChunks(limit = 50): Promise<RebuildReport> {
  const report: RebuildReport = { repaired: 0, noRoom: 0, unrecoverable: 0 };
  const wanted = await replicaCount();

  for (const chunk of await findUnderReplicatedChunks(limit)) {
    const holders = await locationsOf(chunk.chunkId);
    if (holders.length === 0) {
      report.unrecoverable += 1;
      continue;
    }

    let short = false;
    while (holders.length < wanted) {
      const added = await addChunkCopy(chunk.chunkId, holders);
      if (!added) {
        short = true;
        break;
      }
      holders.push(added);
    }

    if (short) report.noRoom += 1;
    else report.repaired += 1;
  }

  return report;
}

// ── Evening out the pool (ARCHITECTURE.md §7 "rebalancing") ─────────────────

/** One allocatable Drive, as the rebalance sees it. */
interface FillReading {
  id: string;
  totalBytes: number;
  usedBytes: number;
  /** 0–100. How full the *Drive* is, which is what the reserve and the owner both care about. */
  fillPercent: number;
  usableFreeBytes: number;
}

export interface RebalanceReport {
  /** Copies physically relocated this pass. */
  moved: number;
  /** Ciphertext bytes those copies accounted for. */
  bytesMoved: number;
  /** Percentage points between the fullest and emptiest allocatable Drive, after this pass. */
  spreadPercent: number;
  tolerancePercent: number;
  /** Still outside tolerance, so another pass would move more. The job re-queues itself on this. */
  moreToDo: boolean;
  /**
   * Copies looked at and left alone — the emptiest Drive already holds that chunk, or has no room for it.
   * Reported rather than skipped silently: a rebalance that moved nothing because every candidate was
   * already covered is a different fact from one that found the pool even.
   */
  skipped: number;
}

/**
 * Fill levels across the Drives the allocator would write to, emptiest last.
 *
 * **Fill as a percentage, not as bytes**, and this is the whole measure the rebalance is built on: a
 * 15 GiB Drive and a 2 TiB Drive holding the same number of bytes are not balanced in any sense a
 * household cares about — one is nearly full and the other is nearly empty. Evening out *shares* is what
 * keeps the small Drive from being the thing that refuses the next upload.
 *
 * It reads `used_bytes`, which includes the owner's own files (ARCHITECTURE.md §4), because that is what
 * decides whether their Google account is about to stop working — the same figure the reserve protects
 * and the same one `chooseTargets` ranks by. A Drive whose owner has filled it themselves is *full*, and
 * a rebalance that measured only PineVault's own bytes would keep pushing copies onto it.
 */
async function readFillLevels(): Promise<FillReading[]> {
  const freeBytes = usableFreeBytes(await driveReserveBytes());
  const rows = await db
    .select({
      id: googleAccounts.id,
      totalBytes: googleAccounts.totalBytes,
      usedBytes: googleAccounts.usedBytes,
      free: freeBytes,
    })
    .from(googleAccounts)
    .where(allocatableAccount())
    .orderBy(asc(freeBytes));

  return rows.map((row) => ({
    id: row.id,
    totalBytes: row.totalBytes,
    usedBytes: row.usedBytes,
    // A Drive reporting no capacity is treated as full rather than as empty: it cannot be a recipient,
    // and calling it 0% would make it the permanent target of every move.
    fillPercent: row.totalBytes > 0 ? (row.usedBytes / row.totalBytes) * 100 : 100,
    usableFreeBytes: Number(row.free),
  }));
}

function spreadOf(readings: FillReading[]): number {
  if (readings.length < 2) return 0;
  const fills = readings.map((r) => r.fillPercent);
  return Math.max(...fills) - Math.min(...fills);
}

/**
 * Moves one copy from one named Drive to another named Drive.
 *
 * The targeted sibling of {@link addChunkCopy}, and deliberately *not* built on `relocateCopy`: that
 * function's first act is to check whether the chunk is already covered elsewhere and skip the write if
 * it is — which is correct for an evacuation, where the departing copy is surplus, and catastrophic here,
 * where every chunk is fully replicated by definition and skipping the write would delete a copy and
 * write nothing.
 *
 * The new copy is written **before** the old one is taken away, the same ordering `relocateCopy` and
 * `rewrapChunk` both argue for: a process killed in between leaves the chunk with one copy too many,
 * which costs a little space, where the reverse leaves it with one too few.
 */
async function moveCopyTo(
  fromAccountId: string,
  toAccountId: string,
  copy: { id: string; chunkId: string; remotePath: string; plaintextBytes: number },
): Promise<number> {
  const storedBytes = sealedSizeOf(copy.plaintextBytes);

  // Read through every holder rather than only the copy being moved, so one flaky Drive doesn't stall a
  // rebalance that has a perfectly good second copy to read from (the same argument `addChunkCopy` makes).
  const blob = await fetchChunkBlob(await locationsOf(copy.chunkId));

  const placement = await writeCopyTo(copy.chunkId, blob, toAccountId, 0);
  await recordCopy(copy.chunkId, placement, storedBytes);

  await releaseStoredLocations([
    { googleAccountId: fromAccountId, remotePath: copy.remotePath, sizeBytes: storedBytes },
  ]);
  await db.delete(chunkLocations).where(eq(chunkLocations.id, copy.id));

  return storedBytes;
}

/**
 * One pass of evening out how full the pooled Drives are (ARCHITECTURE.md §7 "rebalancing",
 * DESIGN.md §4.12).
 *
 * **Why this needs to exist at all.** `chooseTargets` already prefers the emptiest Drives for every new
 * chunk, so a pool that grew evenly stays even without help. What nothing revisits is a copy already
 * placed — so a Drive added late, a Drive paused for a month, or an evacuation that piled one Drive's
 * contents onto its neighbour leaves an imbalance that persists for as long as the household keeps its
 * files. Until now the only way to move a placed copy was to take a Drive out of the pool entirely.
 *
 * **It never changes how many copies a file has.** Each move writes then deletes, and the recipient is
 * chosen from the Drives that do *not* already hold that chunk, so `replicaCount` different accounts is
 * true before the move, during it (with one extra) and after. That is what makes this safe to interrupt:
 * a pass killed half way has moved some copies and left the rest, and the next pass measures the pool as
 * it is rather than as it was.
 *
 * Bounded per pass, like the evacuation and for the same reason: each move is a download plus an upload
 * plus a delete against Google, on a process with 512 MB that is also serving HTTP (§9). The caller
 * re-queues while `moreToDo`.
 */
export async function rebalancePool(batchSize = 10): Promise<RebalanceReport> {
  const tolerancePercent = await getSetting('rebalanceTolerancePercent');
  let readings = await readFillLevels();
  const report: RebalanceReport = {
    moved: 0,
    bytesMoved: 0,
    spreadPercent: Math.round(spreadOf(readings)),
    tolerancePercent,
    moreToDo: false,
    skipped: 0,
  };

  // Two Drives is the minimum for the word to mean anything, and a pool inside tolerance is the answer
  // rather than a reason to move something: moving a copy costs real bandwidth and buys nothing here.
  if (readings.length < 2 || spreadOf(readings) <= tolerancePercent) return report;

  for (let attempt = 0; attempt < batchSize; attempt += 1) {
    const fullest = readings.reduce((worst, r) => (r.fillPercent > worst.fillPercent ? r : worst));
    const emptiest = readings.reduce((best, r) => (r.fillPercent < best.fillPercent ? r : best));
    if (fullest.id === emptiest.id) break;
    // Recomputed from the running in-memory figures after every move rather than re-queried, so a pass
    // stops the moment it has done enough instead of overshooting into the opposite imbalance.
    if (fullest.fillPercent - emptiest.fillPercent <= tolerancePercent) break;

    // A copy on the donor whose chunk the recipient does not already hold. Asked as one query per move
    // rather than a batch read up front, because each move changes the answer for the next.
    const [candidate] = await db
      .select({
        id: chunkLocations.id,
        chunkId: chunkLocations.chunkId,
        remotePath: chunkLocations.remotePath,
        plaintextBytes: chunks.sizeBytes,
      })
      .from(chunkLocations)
      .innerJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
      .where(
        and(
          eq(chunkLocations.googleAccountId, fullest.id),
          sql`not exists (
            select 1 from ${chunkLocations} held
            where held.chunk_id = ${chunkLocations.chunkId} and held.google_account_id = ${emptiest.id}
          )`,
        ),
      )
      .limit(1);

    if (!candidate) {
      // The emptiest Drive already holds a copy of everything the fullest one has. Nothing about that is
      // wrong — it is a small pool with heavy replication — and there is no third Drive to try that
      // wouldn't need this whole loop rewritten as a search. Reported, not retried.
      report.skipped += 1;
      break;
    }

    const storedBytes = sealedSizeOf(candidate.plaintextBytes);
    if (storedBytes > emptiest.usableFreeBytes) {
      report.skipped += 1;
      break;
    }

    await moveCopyTo(fullest.id, emptiest.id, candidate);
    report.moved += 1;
    report.bytesMoved += storedBytes;

    readings = readings.map((r) => {
      if (r.id === fullest.id) {
        const usedBytes = Math.max(r.usedBytes - storedBytes, 0);
        return {
          ...r,
          usedBytes,
          fillPercent: r.totalBytes > 0 ? (usedBytes / r.totalBytes) * 100 : 100,
          usableFreeBytes: r.usableFreeBytes + storedBytes,
        };
      }
      if (r.id === emptiest.id) {
        const usedBytes = r.usedBytes + storedBytes;
        return {
          ...r,
          usedBytes,
          fillPercent: r.totalBytes > 0 ? (usedBytes / r.totalBytes) * 100 : 100,
          usableFreeBytes: Math.max(r.usableFreeBytes - storedBytes, 0),
        };
      }
      return r;
    });
  }

  // Re-read rather than trusting the running figures for what is reported and for whether to come back:
  // an upload that landed during this pass has changed the pool, and the caller's decision to queue
  // another pass should be made against what is really there.
  const after = await readFillLevels();
  report.spreadPercent = Math.round(spreadOf(after));
  report.moreToDo = report.moved > 0 && spreadOf(after) > tolerancePercent;
  return report;
}

// ── Keeping capacity current (ARCHITECTURE.md §5, §8 `capacity-refresh`) ────

export interface CapacityRefreshReport {
  checked: number;
  /** Drives whose reported size or usage had changed since it was last read. */
  changed: number;
  /** Drives Google couldn't be asked about, or that report no storage limit. Left exactly as they were. */
  unreadable: number;
  /** Net change in the pool's total capacity, in bytes — signed, because a plan can be given up too. */
  capacityDeltaBytes: number;
}

/**
 * Re-reads each pooled Drive's real size and usage from Google (`about.get`).
 *
 * **The gap this closes.** Capacity was read at link time and on renewal and nowhere else
 * (ARCHITECTURE.md §5), so a member who upgraded to Google One contributed nothing extra to the pool
 * until somebody re-linked their Drive, and a member whose own photos had grown was credited with room
 * the allocator would then fail to use. Both are silent: the Accounts screen shows a figure that was
 * true once, with nothing to say it is stale.
 *
 * **Both figures, never one.** `chooseTargets` ranks candidates by `total_bytes - used_bytes`, so writing
 * a fresh limit next to a usage last measured months ago produces a free-space number that is wrong by
 * however much the owner's own Drive has grown — and looks freshly measured. This is the same argument
 * `completeAccountRenewal` already makes for updating the pair together.
 *
 * Only `active` Drives are asked. A `revoked` grant cannot be read at all, an `error` Drive is not
 * answering, and a `leaving` one is being emptied and its capacity has stopped being part of the pool's
 * arithmetic. A **paused** Drive *is* asked: it is still holding the household's files and still counts
 * toward capacity — the pause only stops new copies going there.
 */
export async function refreshAccountCapacity(): Promise<CapacityRefreshReport> {
  const accounts = await db
    .select({
      id: googleAccounts.id,
      totalBytes: googleAccounts.totalBytes,
      usedBytes: googleAccounts.usedBytes,
    })
    .from(googleAccounts)
    .where(eq(googleAccounts.status, 'active'));

  const report: CapacityRefreshReport = { checked: 0, changed: 0, unreadable: 0, capacityDeltaBytes: 0 };

  for (const account of accounts) {
    report.checked += 1;

    let snapshot: drive.DriveSnapshot;
    try {
      const session = await driveSession(account.id);
      snapshot = await drive.readDriveSnapshot({
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
      });
    } catch {
      // Deliberately silent about the cause and deliberately not a status change. `driveSession` already
      // marks a Drive whose stored token will not decrypt, and `token-check` (§8) owns the question of
      // whether a grant still works — a capacity read failing is not evidence about the grant, and two
      // jobs writing the same column from different evidence is how a pool flaps.
      report.unreadable += 1;
      continue;
    }

    // No storage limit is the Workspace-pooled-storage case (§5 `unreadable_quota`): its capacity cannot
    // be computed, and writing zero would take the whole Drive out of the pool's arithmetic.
    if (snapshot.totalBytes === null) {
      report.unreadable += 1;
      continue;
    }
    if (snapshot.totalBytes === account.totalBytes && snapshot.usedBytes === account.usedBytes) continue;

    await db
      .update(googleAccounts)
      .set({ totalBytes: snapshot.totalBytes, usedBytes: snapshot.usedBytes })
      .where(eq(googleAccounts.id, account.id));
    report.changed += 1;
    report.capacityDeltaBytes += snapshot.totalBytes - account.totalBytes;
  }

  return report;
}

/**
 * What PineVault holds on every pooled Drive, in one query — the per-Drive half of the storage report's
 * sample (`src/services/storageReport.ts`).
 *
 * Lives here rather than there because it is the same `chunk_locations` arithmetic
 * {@link measureAccountLoad} does for one account, and two places computing "what is on this Drive"
 * differently is exactly what ARCHITECTURE.md §4's note about `used_bytes` warns against.
 */
export async function measurePoolLoad(): Promise<
  { googleAccountId: string; totalBytes: number; usedBytes: number; storedBytes: number; copies: number }[]
> {
  const rows = await db
    .select({
      googleAccountId: googleAccounts.id,
      totalBytes: googleAccounts.totalBytes,
      usedBytes: googleAccounts.usedBytes,
      copies: sql<string>`count(${chunkLocations.id})`,
      plaintextBytes: sql<string>`coalesce(sum(${chunks.sizeBytes}), 0)`,
    })
    .from(googleAccounts)
    .leftJoin(chunkLocations, eq(chunkLocations.googleAccountId, googleAccounts.id))
    .leftJoin(chunks, eq(chunks.id, chunkLocations.chunkId))
    .groupBy(googleAccounts.id, googleAccounts.totalBytes, googleAccounts.usedBytes);

  return rows.map((row) => {
    const copies = Number(row.copies);
    return {
      googleAccountId: row.googleAccountId,
      totalBytes: row.totalBytes,
      usedBytes: row.usedBytes,
      // Ciphertext, matching what the pool was charged: `chunks.size_bytes` is plaintext, so the GCM tag
      // has to be added back on per copy (the same correction `collectStoredLocations` makes).
      storedBytes: Number(row.plaintextBytes) + copies * CHUNK_OVERHEAD_BYTES,
      copies,
    };
  });
}
