// The job runner's upload processor — ARCHITECTURE.md §3 "Write" steps 4-5, the work golden rule
// §2 #7 keeps out of HTTP handlers:
//
//   chunk → encrypt → choose target accounts → write copies → record the map → mark the node ready
//
// Everything it needs is already someone else's job: src/lib/chunkCrypto.ts owns the crypto,
// src/services/storage.ts owns allocation and the pool's books, src/services/upload.ts owns the
// node/job bookkeeping. This file is the sequence, plus what to undo when a step fails.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { nodes } from '@/db/schema';
import { sealChunk } from '@/lib/chunkCrypto';
import { AppError } from '@/lib/errors';
import { uploadStore, uploadStoreDirectory } from '@/lib/uploadStore';
import type { ChunkCleanupJobData, UploadJobData } from '@/jobs/queue';
import { getSetting } from '@/services/settings';
import * as storage from '@/services/storage';
import * as uploadService from '@/services/upload';
import { dataKeyFor } from '@/services/userKeys';

/**
 * A chunk id is minted here rather than by the database because it is an *input* to the encryption
 * — src/lib/chunkCrypto.ts derives that chunk's key from it. Knowing it up front is what lets the
 * bytes be sealed and shipped before any row is written, so a job that dies halfway leaves no chunk
 * map claiming copies that were never made.
 */
function newChunkId(): string {
  return randomUUID();
}

/** Keeps a hostile or malformed upload id from reaching outside the scratch directory. */
function resolveUploadPath(tusUploadId: string): string | null {
  const resolved = path.resolve(uploadStoreDirectory, tusUploadId);
  const prefix = uploadStoreDirectory + path.sep;
  return resolved.startsWith(prefix) ? resolved : null;
}

async function discardReceivedBytes(tusUploadId: string): Promise<void> {
  try {
    await uploadStore.remove(tusUploadId);
  } catch {
    // Already gone, or the disk was wiped by a redeploy — nothing left to clean up either way.
  }
}

export async function processUpload(data: UploadJobData): Promise<void> {
  const { nodeId, jobId, tusUploadId } = data;

  const [node] = await db.select().from(nodes).where(eq(nodes.id, nodeId)).limit(1);
  if (!node) {
    // The member deleted the file while it was still queued. Nothing to store, nothing to report.
    await discardReceivedBytes(tusUploadId);
    return;
  }

  const sourcePath = resolveUploadPath(tusUploadId);
  if (!sourcePath) {
    await uploadService.failUpload(nodeId, jobId, "The received file couldn't be located.", node.ownerUserId);
    return;
  }

  const placed: storage.ChunkPlacement[] = [];
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;

  try {
    handle = await fs.open(sourcePath, 'r');
    const { size: totalBytes } = await handle.stat();
    await uploadService.markUploadActive(jobId, 0);

    // Read once per job rather than per chunk: a file has to be split at one consistent size, and an
    // admin saving the setting mid-upload must not produce a file whose chunks disagree.
    const chunkSize = await getSetting('chunkSizeBytes');
    const userKey = await dataKeyFor(node.ownerUserId);

    const chunkCount = Math.max(Math.ceil(totalBytes / chunkSize), 1);
    const stored: storage.StoredChunk[] = [];
    const buffer = Buffer.allocUnsafe(chunkSize);

    for (let index = 0; index < chunkCount; index += 1) {
      const { bytesRead } = await handle.read(buffer, 0, chunkSize, index * chunkSize);
      const plaintext = buffer.subarray(0, bytesRead);

      const chunkId = newChunkId();
      const sealed = sealChunk(userKey, chunkId, plaintext);
      const placements = await storage.placeChunk(chunkId, sealed.blob);
      placed.push(...placements);

      stored.push({
        id: chunkId,
        index,
        sizeBytes: sealed.sizeBytes,
        nonce: sealed.nonce,
        checksum: sealed.checksum,
        placements,
        storedBytes: sealed.blob.length,
      });

      // Whole percent per chunk — the tray's "working" phase is deliberately coarse (Screens.md
      // Screen 6 calls it out as the phase with no meaningful percentage).
      await uploadService.markUploadProgress(jobId, Math.round(((index + 1) / chunkCount) * 100));
    }

    await storage.commitChunks(nodeId, stored);
    await uploadService.completeUpload(nodeId, jobId, node.ownerUserId);
  } catch (err) {
    // Whatever already reached Drive is unreferenced now, so take it back off the pooled accounts
    // before reporting — otherwise a retry would double-charge them.
    await storage.rollbackPlacements(placed);
    // An AppError's message is already written for a person to read (src/lib/errors.ts); anything
    // else could carry internals, so it never reaches the member (AGENTS.md §2 #5, §7).
    const message =
      err instanceof AppError ? err.message : "Something went wrong while saving this file to your vault.";
    if (!(err instanceof AppError)) {
      console.error(`Upload job ${jobId} failed:`, err instanceof Error ? err.stack : err);
    }
    await uploadService.failUpload(nodeId, jobId, message, node.ownerUserId);
  } finally {
    await handle?.close();
    await discardReceivedBytes(tusUploadId);
  }
}

export async function processChunkCleanup(data: ChunkCleanupJobData): Promise<void> {
  await storage.releaseStoredLocations(data.locations);
}
