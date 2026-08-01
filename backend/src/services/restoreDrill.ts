// The restore drill (ARCHITECTURE.md §7 "test restore before trusting anything irreplaceable", §9 step 9).
//
// ARCHITECTURE.md §9 records a restore test run by hand on 2026-07-27 — upload, confirm two copies on two
// Drives, destroy one for real, watch the rebuild put it back, download and compare byte for byte, clean
// up. It passed. And then it was a procedure someone had run once, on a pool that has changed since: the
// replica count is an admin setting now, Drives can have come and gone, a reserve can have been set, a key
// rotation can be part-way through. §7's instruction is not "test restore once".
//
// So this is that procedure, as one thing an admin can press. Every step is an assertion, and the pass
// fails at the first one that does not hold:
//
//   1. the pool has enough active Drives to satisfy the replica count at all
//   2. a small file of the drill's own making is chunked, encrypted (under the admin's own data key,
//      ARCHITECTURE.md §6 "Per-user data keys") and placed
//   3. its copies really are on that many *different* Drives
//   4. one copy is **destroyed at Google for real** — not simulated, because §9's own note is that
//      deleting only the row proves nothing
//   5. Google confirms that copy is gone (the presence check the integrity scan relies on)
//   6. the rebuild restores it, onto a Drive that did not have it, as a *new* Drive file
//   7. the file reassembles and decrypts to the exact bytes it started as
//   8. deleting it removes every copy, confirmed by asking Google about each one
//
// **What it deliberately does not do.** It does not touch anybody's real file: the subject is generated
// here, 64 KiB of randomness, in the requesting admin's own space, and it is purged at the end whatever
// happened. It does not go through the tus endpoint or the HTTP download route — those need a browser and
// a session; it uses the same services underneath them (`placeChunk`, `commitChunks`, `getChunkMap`,
// `fetchChunkBlob`, `openChunk`), and step 7 is the same integrity proof a real download performs, which is
// why a successful download *is* the verification (§9).
//
// It runs on the queue, because it spends real Google traffic (golden rule §2 #7), and it records itself in
// `maintenance_runs` under the task name `restore-drill` so the outcome outlives the request that started
// it — the admin can navigate away, and a drill cut off by an instance going to sleep leaves an unclosed
// row exactly as a scheduled task would (ARCHITECTURE.md §4 `maintenance_runs`).
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { chunkLocations, maintenanceRuns, nodes } from '@/db/schema';
import { openChunk, sealChunk } from '@/lib/chunkCrypto';
import { ConflictError } from '@/lib/errors';
import { RESTORE_DRILL_TASK } from '@/services/maintenance';
import { ensureStarterSpace } from '@/services/spaces';
import * as storage from '@/services/storage';
import { dataKeyFor } from '@/services/userKeys';

/**
 * 64 KiB — the same size the 2026-07-27 restore test used, and deliberately smaller than one chunk so the
 * drill exercises the whole path with one round trip per Drive. The point is to prove the mechanism, not
 * to move data: a bigger file would cost a household's bandwidth to re-prove the same thing.
 */
const DRILL_BYTES = 64 * 1024;

export interface DrillStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DrillOutcome {
  ok: boolean;
  steps: DrillStep[];
  summary: string;
}

/**
 * Runs the whole drill. Never throws for a failed *assertion* — a drill that fails is a result, and the
 * point is to report which step did not hold. It only throws if it cannot even start.
 */
export async function runRestoreDrill(adminUserId: string): Promise<DrillOutcome> {
  const steps: DrillStep[] = [];
  const record = (name: string, ok: boolean, detail: string): boolean => {
    steps.push({ name, ok, detail });
    return ok;
  };

  const wanted = await storage.replicaCount();
  const plaintext = randomBytes(DRILL_BYTES);
  const expectedDigest = createHash('sha256').update(plaintext).digest();

  let nodeId: string | null = null;

  try {
    // ── 1. Can the pool do this at all? ──
    const active = await storage.countActiveAccountsWithRoom(plaintext.length);
    if (!record('Pool has room', active >= wanted, `${active} of ${wanted} Drives could take a copy.`)) {
      return finish(steps, 'The pool cannot store a file with the required number of copies right now.');
    }

    // ── 2. Store a file of our own making ──
    const space = await ensureStarterSpace(adminUserId);
    const userKey = await dataKeyFor(adminUserId);
    const chunkId = randomUUID();
    const sealed = sealChunk(userKey, chunkId, plaintext);

    const [node] = await db
      .insert(nodes)
      .values({
        spaceId: space.id,
        ownerUserId: adminUserId,
        // Named so nobody wonders what it is if a drill is interrupted and the row survives until the
        // next one cleans up after it.
        name: `PineVault restore drill ${new Date().toISOString()}.bin`,
        type: 'file',
        sizeBytes: plaintext.length,
        mimeType: 'application/octet-stream',
        state: 'ready',
      })
      .returning();
    nodeId = node.id;

    const placements = await storage.placeChunk(chunkId, sealed.blob);
    await storage.commitChunks(node.id, [
      {
        id: chunkId,
        index: 0,
        sizeBytes: sealed.sizeBytes,
        nonce: sealed.nonce,
        checksum: sealed.checksum,
        placements,
        storedBytes: sealed.blob.length,
      },
    ]);
    record('Stored a test file', true, `${DRILL_BYTES / 1024} KiB, sealed with this admin's own data key.`);

    // ── 3. On that many *different* Drives ──
    const drives = new Set(placements.map((p) => p.googleAccountId));
    if (!record('Copies on separate Drives', drives.size >= wanted, `${drives.size} different Drives hold it.`)) {
      return finish(steps, 'The copies did not land on the required number of different Drives.');
    }

    // ── 4. Destroy one copy for real ──
    const [victim] = placements;
    await storage.releaseStoredLocations([
      { ...victim, sizeBytes: sealed.blob.length },
    ]);
    record('Destroyed one copy', true, 'One Drive file deleted at Google, its row left in place.');

    // ── 5. Google agrees it is gone ──
    // This is the check every redundancy figure in the product now depends on, and the exact gap §9 wrote
    // against itself: before the integrity scan existed, a chunk whose bytes were gone but whose row
    // remained "still looks healthy".
    const presence = await storage.checkCopyPresence(victim);
    if (!record('Loss is detectable', presence === 'gone', `Google reports the copy as "${presence}".`)) {
      return finish(steps, 'A copy that was deleted at Google was not reported as missing.');
    }
    await db.delete(chunkLocations).where(eq(chunkLocations.remotePath, victim.remotePath));

    // ── 6. The rebuild puts it back, as a new Drive file ──
    //
    // A pool with nowhere to put the replacement is a *result*, not a crash: `rebuildChunkCopies` refuses
    // with a ConflictError, and reporting that as a failed step is the honest answer — the drill has just
    // discovered that this household could not currently recover from losing a copy, which is exactly what
    // it was run to find out.
    let added: number;
    try {
      added = await storage.rebuildChunkCopies(chunkId);
    } catch (err) {
      record('Rebuilt the missing copy', false, err instanceof ConflictError ? err.message : 'The rebuild failed.');
      return finish(steps, 'The missing copy could not be rebuilt.');
    }

    const rebuilt = await db
      .select({ googleAccountId: chunkLocations.googleAccountId, remotePath: chunkLocations.remotePath })
      .from(chunkLocations)
      .where(eq(chunkLocations.chunkId, chunkId));
    const rebuiltDrives = new Set(rebuilt.map((r) => r.googleAccountId));
    const reusedOldFileId = rebuilt.some((r) => r.remotePath === victim.remotePath);

    if (
      !record(
        'Rebuilt the missing copy',
        added > 0 && rebuiltDrives.size >= wanted && !reusedOldFileId,
        `Back to ${rebuiltDrives.size} Drives as a new Drive file.`,
      )
    ) {
      return finish(steps, 'The missing copy was not rebuilt onto the required number of Drives.');
    }

    // ── 7. It comes back byte-identical ──
    const map = await storage.getChunkMap(node.id);
    const chunk = map[0];
    let restored: Buffer;
    try {
      const blob = await storage.fetchChunkBlob(chunk.locations);
      restored = openChunk(userKey, chunk.id, blob, chunk.nonce, chunk.checksum);
    } catch {
      record('Read back and verified', false, 'The stored copy could not be decrypted or failed its check.');
      return finish(steps, 'The file could not be read back from the pool.');
    }

    // Compared in constant time and as digests, so the comparison itself can never be the thing that is
    // wrong: two 64 KiB buffers of the same length compared byte-wise would also do, and this reads the
    // same way a download's own integrity proof does.
    const identical =
      restored.length === plaintext.length &&
      timingSafeEqual(createHash('sha256').update(restored).digest(), expectedDigest);
    if (!record('Read back and verified', identical, `${restored.length} bytes, digest matches.`)) {
      return finish(steps, 'The file came back from the pool but not byte-identical.');
    }

    // ── 8. Cleaning up really removes every copy ──
    const locations = await storage.collectStoredLocations([node.id]);
    await db.delete(nodes).where(eq(nodes.id, node.id));
    nodeId = null;
    await storage.releaseStoredLocations(locations);

    // `rebuilt` is a fresh read of every location this chunk had going into the purge — the surviving copy
    // and the rebuilt one — so asking about each of those is asking about all of them.
    const stillThere: string[] = [];
    for (const location of rebuilt) {
      if ((await storage.checkCopyPresence(location)) === 'present') stillThere.push(location.remotePath);
    }
    if (!record('Cleaned up', stillThere.length === 0, `${stillThere.length} copies left behind.`)) {
      return finish(steps, 'The drill file was deleted but some copies are still on the pooled Drives.');
    }

    return finish(steps, `Everything worked: stored on ${drives.size} Drives, one destroyed, rebuilt, read back byte-identical, and cleaned up.`);
  } finally {
    // Whatever happened, the drill's own file does not stay in the admin's tree. Its copies are released
    // with it; a failure to reach Google here leaves ciphertext nobody has a key for, which is the same
    // storage-leak trade `releaseStoredLocations` already documents.
    if (nodeId) await purgeDrillNode(nodeId);
  }
}

async function purgeDrillNode(nodeId: string): Promise<void> {
  try {
    const locations = await storage.collectStoredLocations([nodeId]);
    await db.delete(nodes).where(eq(nodes.id, nodeId));
    await storage.releaseStoredLocations(locations);
  } catch {
    console.warn('Could not fully clean up after a restore drill; its test file may need removing by hand.');
  }
}

function finish(steps: DrillStep[], summary: string): DrillOutcome {
  const ok = steps.every((step) => step.ok);
  return {
    ok,
    steps,
    // One line, already worded, because that is what `maintenance_runs.summary` holds — and the failed
    // step is named in it, so the row is useful on its own without a second table of step results.
    summary: ok ? summary : `${steps.find((step) => !step.ok)?.name ?? 'A step'} failed. ${summary}`,
  };
}

/**
 * Refuses to start a second drill while one is running, and to start any drill the pool cannot pass.
 *
 * Both refusals are up front rather than mid-way: the first step of a drill creates a file and spends
 * Google traffic, and finding out afterwards that it was never going to work is the expensive way to learn
 * it. An unclosed `maintenance_runs` row is how "still running" is known, which is the same signal the
 * scheduled tasks use (§4).
 */
export async function assertDrillCanStart(): Promise<void> {
  const [running] = await db
    .select({ id: maintenanceRuns.id })
    .from(maintenanceRuns)
    .where(and(eq(maintenanceRuns.task, RESTORE_DRILL_TASK), isNull(maintenanceRuns.finishedAt)))
    .orderBy(desc(maintenanceRuns.startedAt))
    .limit(1);
  if (running) {
    throw new ConflictError('A restore drill is already running. Wait for it to finish before starting another.');
  }

  const wanted = await storage.replicaCount();
  const active = await storage.countActiveAccountsWithRoom(DRILL_BYTES);
  if (active < wanted) {
    throw new ConflictError(
      `A restore drill needs ${wanted} pooled Drives with room, and ${active} ${active === 1 ? 'has' : 'have'} it. ` +
        'Link another Drive, or free space, and try again.',
    );
  }
}

export interface DrillStatus {
  lastRunAt: string | null;
  outcome: 'ok' | 'partial' | 'failed' | null;
  summary: string | null;
  running: boolean;
}

/** The newest drill, for `GET /api/maintenance`. */
export async function getDrillStatus(): Promise<DrillStatus> {
  const [row] = await db
    .select()
    .from(maintenanceRuns)
    .where(eq(maintenanceRuns.task, RESTORE_DRILL_TASK))
    .orderBy(desc(maintenanceRuns.startedAt))
    .limit(1);

  if (!row) return { lastRunAt: null, outcome: null, summary: null, running: false };
  return {
    lastRunAt: (row.finishedAt ?? row.startedAt).toISOString(),
    outcome: row.finishedAt ? row.outcome : null,
    summary: row.finishedAt ? row.summary : null,
    running: row.finishedAt === null,
  };
}
