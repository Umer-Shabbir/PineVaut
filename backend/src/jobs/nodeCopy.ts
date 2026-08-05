// The job runner's copy processor (DESIGN.md §4.8, ARCHITECTURE.md §3 "Copy").
//
// One file per job. It is the download path and the upload path bolted together, and deliberately made
// out of the same primitives rather than new ones:
//
//   fetchChunkBlob → verify → placeChunk (new chunk id) → commitChunks
//
// Every step is the function the corresponding real operation uses, so a copy proves exactly what a
// download and an upload prove: {@link verifyChunkChecksum} refuses bytes that don't match the row's
// SHA-256 (ARCHITECTURE.md §6), and `placeChunk` refuses to write fewer than `replicaCount` copies. A
// copy of a damaged file therefore fails rather than producing a second damaged file.
//
// **Why the bytes have to move at all** is the decision recorded on `src/services/nodeCopy.ts`: a
// `chunks` row belongs to exactly one node, so the copy needs its own chunk ids and its own Drive
// objects — there is no refcounting that would let two nodes share one blob.
import { randomUUID } from 'node:crypto';
import { verifyChunkChecksum } from '@/lib/chunking';
import { AppError } from '@/lib/errors';
import type { NodeCopyJobData } from '@/jobs/queue';
import { loadCopySource } from '@/services/nodeCopy';
import * as storage from '@/services/storage';
import * as uploadService from '@/services/upload';

export async function processNodeCopy(data: NodeCopyJobData): Promise<void> {
  const { sourceNodeId, targetNodeId, jobId, ownerUserId } = data;

  const source = await loadCopySource(ownerUserId, sourceNodeId);
  if (!source) {
    await uploadService.failUpload(
      targetNodeId,
      jobId,
      'The file this was copied from is no longer there.',
      ownerUserId,
    );
    return;
  }

  const placed: storage.ChunkPlacement[] = [];
  try {
    const chunkMap = await storage.getChunkMap(sourceNodeId);
    if (chunkMap.length === 0) throw new AppError(409, 'CONFLICT', 'That file has no stored content to copy.');

    await uploadService.markUploadActive(jobId, 0);
    const stored: storage.StoredChunk[] = [];

    for (const [position, chunk] of chunkMap.entries()) {
      const blob = await storage.fetchChunkBlob(chunk.locations);
      verifyChunkChecksum(blob, chunk.checksum);

      // A fresh id: a `chunks` row belongs to exactly one node (ARCHITECTURE.md §4), so the copy needs
      // its own row and its own Drive objects even though the bytes are identical.
      const chunkId = randomUUID();
      const placements = await storage.placeChunk(chunkId, blob);
      placed.push(...placements);

      stored.push({
        id: chunkId,
        // The source's own boundaries are kept rather than re-splitting at the current `chunkSizeBytes`:
        // the bytes arrive one source chunk at a time, so re-chunking would mean holding more than one
        // in memory on a 512 MB instance (ARCHITECTURE.md §9) to save nothing.
        index: chunk.index,
        sizeBytes: blob.length,
        checksum: chunk.checksum,
        placements,
        storedBytes: blob.length,
      });

      await uploadService.markUploadProgress(jobId, Math.round(((position + 1) / chunkMap.length) * 100));
    }

    await storage.commitChunks(targetNodeId, stored);
    await uploadService.completeUpload(targetNodeId, jobId, ownerUserId);
  } catch (err) {
    // Same ordering as a failed upload: take back whatever already reached Drive before reporting, or a
    // retry double-charges the pooled accounts.
    await storage.rollbackPlacements(placed);
    const message =
      err instanceof AppError ? err.message : 'Something went wrong while copying this file.';
    if (!(err instanceof AppError)) {
      console.error(`Copy job ${jobId} failed:`, err instanceof Error ? err.stack : err);
    }
    await uploadService.failUpload(targetNodeId, jobId, message, ownerUserId);
  }
}
