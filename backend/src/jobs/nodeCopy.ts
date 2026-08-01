// The job runner's copy processor (DESIGN.md §4.8, ARCHITECTURE.md §3 "Copy").
//
// One file per job. It is the download path and the upload path bolted together, and deliberately made
// out of the same primitives rather than new ones:
//
//   fetchChunkBlob → openChunk → sealChunk (new chunk id) → placeChunk → commitChunks
//
// Every step is the function the corresponding real operation uses, so a copy proves exactly what a
// download and an upload prove: `openChunk` refuses bytes it cannot verify (GCM tag plus the plaintext
// checksum, ARCHITECTURE.md §6), and `placeChunk` refuses to write fewer than `replicaCount` copies. A
// copy of a damaged file therefore fails rather than producing a second damaged file.
//
// **Why the bytes have to move at all** is the decision recorded on `src/services/nodeCopy.ts`: a
// `chunks` row belongs to one node and its key is derived from its own id, so the copy needs its own
// chunk ids, which means its own ciphertext.
import { randomUUID } from 'node:crypto';
import { openChunk, sealChunk } from '@/lib/chunkCrypto';
import { AppError } from '@/lib/errors';
import type { NodeCopyJobData } from '@/jobs/queue';
import { loadCopySource } from '@/services/nodeCopy';
import * as storage from '@/services/storage';
import * as uploadService from '@/services/upload';
import { dataKeyFor } from '@/services/userKeys';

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

    // A copy never changes hands (the destination is always the same member's own tree), so the
    // source's and the target's owner are the same person and one unsealed key opens and reseals
    // every chunk below.
    const userKey = await dataKeyFor(ownerUserId);

    for (const [position, chunk] of chunkMap.entries()) {
      const blob = await storage.fetchChunkBlob(chunk.locations);
      const plaintext = openChunk(userKey, chunk.id, blob, chunk.nonce, chunk.checksum);

      // A fresh id, because it is the salt the new copy's key is derived from — reusing the source's
      // would give the two files one key, which is the property §6 spends its whole design avoiding.
      const chunkId = randomUUID();
      const sealed = sealChunk(userKey, chunkId, plaintext);
      const placements = await storage.placeChunk(chunkId, sealed.blob);
      placed.push(...placements);

      stored.push({
        id: chunkId,
        // The source's own boundaries are kept rather than re-splitting at the current `chunkSizeBytes`:
        // the plaintext arrives one source chunk at a time, so re-chunking would mean holding more than
        // one in memory on a 512 MB instance (ARCHITECTURE.md §9) to save nothing.
        index: chunk.index,
        sizeBytes: sealed.sizeBytes,
        nonce: sealed.nonce,
        checksum: sealed.checksum,
        placements,
        storedBytes: sealed.blob.length,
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
