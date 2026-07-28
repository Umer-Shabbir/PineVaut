// GET /api/download/:nodeId — authorized streaming download (ARCHITECTURE.md §3 "Read", §8).
//
// §3 step 4 puts this on the API rather than the queue ("the API ... fetches the encrypted chunks,
// decrypts, reassembles, and streams plaintext back"), which is also the only shape that works: a
// background job has no HTTP response to stream into. Chunks are pulled and decrypted one at a time
// so a large file never has to fit in memory at once.
import { Router } from 'express';
import { z } from 'zod';
import { requireSession } from '@/auth/middleware';
import { openChunk } from '@/lib/chunkCrypto';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { getOwnedNode } from '@/services/nodes';
import { fetchChunkBlob, getChunkMap } from '@/services/storage';

export const downloadRouter = Router();
downloadRouter.use(requireSession);

const paramsSchema = z.object({ nodeId: z.uuid() });

/** Keeps a file name out of the header's grammar; the UTF-8 form beside it carries the real one. */
function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

downloadRouter.get('/:nodeId', async (req, res, next) => {
  try {
    const { nodeId } = paramsSchema.parse(req.params);
    const node = await getOwnedNode(req.authUser!.id, nodeId);
    if (node.type !== 'file') throw new ConflictError("Folders can't be downloaded.");
    if (node.state === 'pending') throw new ConflictError('This file is still being processed.');
    if (node.state === 'error') throw new ConflictError("This file didn't finish uploading.");

    const chunkMap = await getChunkMap(nodeId);
    if (chunkMap.length === 0) throw new NotFoundError('This file has no stored content.');

    res.setHeader('Content-Type', node.mimeType ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(node.name));
    res.setHeader('Content-Length', String(chunkMap.reduce((total, c) => total + c.sizeBytes, 0)));
    // Plaintext of someone's private file — never cacheable by a proxy on the way back.
    res.setHeader('Cache-Control', 'private, no-store');

    for (const chunk of chunkMap) {
      const blob = await fetchChunkBlob(chunk.locations);
      const plaintext = openChunk(chunk.id, chunk.keyId, blob, chunk.nonce, chunk.checksum);
      // Backpressure: without this a fast pool would buffer the whole file in the socket.
      if (!res.write(plaintext)) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch (err) {
    // Once bytes are on the wire there is no status code left to change, and the error handler
    // would try to send a JSON body into a half-written file. Cutting the connection is the honest
    // signal — the declared Content-Length won't match, so the client sees a truncated download
    // rather than a corrupt file that looks complete.
    if (res.headersSent) {
      console.error(`Download of node failed mid-stream:`, err instanceof Error ? err.message : err);
      res.destroy();
      return;
    }
    next(err);
  }
});
