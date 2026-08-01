// GET /api/download/* — authorized streaming reads (ARCHITECTURE.md §3 "Read", §8).
//
// §3 step 4 puts this on the API rather than the queue ("the API ... fetches the encrypted chunks,
// decrypts, reassembles, and streams plaintext back"), which is also the only shape that works: a
// background job has no HTTP response to stream into. Chunks are pulled and decrypted one at a time
// so a large file never has to fit in memory at once.
//
// Three routes, one streaming primitive:
//
//   GET /:nodeId                      the file, as an attachment.
//   GET /:nodeId?disposition=inline   the same bytes for the browser to render (DESIGN.md §4.8
//                                     "Preview"), behind a type allowlist and a size cap.
//   GET /folder/:nodeId               a folder and everything under it, as a streaming zip (§4.8).
//
// All three carry `Cache-Control: private, no-store`. ARCHITECTURE.md §2 states the rule they are
// keeping: "Not cached anywhere, by any mechanism: /api/download/*. File plaintext does not belong in a
// browser cache."
import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import { requireSession } from '@/auth/middleware';
import { openChunk } from '@/lib/chunkCrypto';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { ZipWriter } from '@/lib/zipStream';
import { getOwnedFileForRead, getOwnedNode, listChildren } from '@/services/nodes';
import { getSetting } from '@/services/settings';
import { fetchChunkBlob, getChunkMap } from '@/services/storage';
import { dataKeyFor } from '@/services/userKeys';
import type { NodeRow } from '@/services/nodes';

export const downloadRouter = Router();
downloadRouter.use(requireSession);

const paramsSchema = z.object({ nodeId: z.uuid() });
const querySchema = z.object({ disposition: z.enum(['attachment', 'inline']).optional() });

/** Keeps a file name out of the header's grammar; the UTF-8 form beside it carries the real one. */
function contentDisposition(kind: 'attachment' | 'inline', name: string): string {
  const ascii = name.replace(/[^ -~]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * **The types a preview may be served as, and nothing else** (DESIGN.md §4.8).
 *
 * `Content-Disposition: inline` asks the browser to *render* bytes a member uploaded, on the API origin —
 * which is where the session cookie lives. So the type is not taken from `nodes.mime_type` and echoed
 * back: it is looked up in this table, and a file whose stored type is not in it is served as an
 * attachment however the request asked. That inverts the usual risk — an unknown type can only ever
 * download, never render.
 *
 * **SVG is deliberately absent.** It is an image by every ordinary reckoning and a script host by
 * implementation: an inline SVG can carry `<script>`, and rendering one here would be stored XSS on the
 * origin that holds the session (golden rule §2 #4's whole point). Same reasoning excludes HTML.
 * Markdown is mapped to `text/plain` rather than `text/markdown` so a browser shows it as text and the
 * frontend does the rendering, where no HTML this app didn't write can execute.
 */
const PREVIEWABLE_TYPES = new Map<string, string>([
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/gif', 'image/gif'],
  ['image/webp', 'image/webp'],
  ['image/avif', 'image/avif'],
  ['image/bmp', 'image/bmp'],
  ['application/pdf', 'application/pdf'],
  ['text/plain', 'text/plain; charset=utf-8'],
  ['text/markdown', 'text/plain; charset=utf-8'],
  ['text/csv', 'text/plain; charset=utf-8'],
  ['application/json', 'text/plain; charset=utf-8'],
]);

/** The type an inline response may declare, or null when this file must not be rendered. */
export function previewContentType(mimeType: string | null): string | null {
  if (!mimeType) return null;
  // `text/plain; charset=windows-1252` and friends: the parameters are dropped and ours are used.
  const base = mimeType.split(';')[0].trim().toLowerCase();
  return PREVIEWABLE_TYPES.get(base) ?? null;
}

function assertReadable(node: NodeRow): void {
  if (node.type !== 'file') throw new ConflictError("Folders can't be downloaded on their own.");
  if (node.state === 'pending') throw new ConflictError('This file is still being processed.');
  if (node.state === 'error') throw new ConflictError("This file didn't finish uploading.");
}

/**
 * Yields one file's plaintext, chunk by chunk, verifying each as it goes.
 *
 * The shared primitive behind all three routes — and the reason a zip of a damaged folder fails rather
 * than containing a damaged file: `openChunk` throws on a blob it cannot prove against the row's GCM tag
 * and SHA-256 (ARCHITECTURE.md §6), and nothing here catches it.
 *
 * `userKey` is the file owner's own data key, unsealed once by the caller — never the reader's. A folder
 * download can contain only one member's files (every node is authorized against one owner), so it is
 * unsealed once per request rather than once per chunk.
 */
async function* streamPlaintext(
  userKey: Buffer,
  chunkMap: Awaited<ReturnType<typeof getChunkMap>>,
): AsyncGenerator<Buffer> {
  for (const chunk of chunkMap) {
    const blob = await fetchChunkBlob(chunk.locations);
    yield openChunk(userKey, chunk.id, blob, chunk.nonce, chunk.checksum);
  }
}

/**
 * The same thing for a caller that doesn't want to hold the map — the zip, which asks for one file's
 * bytes at a time and must not read every chunk map in the folder up front.
 */
async function* filePlaintext(userKey: Buffer, nodeId: string): AsyncGenerator<Buffer> {
  const chunkMap = await getChunkMap(nodeId);
  if (chunkMap.length === 0) throw new NotFoundError('This file has no stored content.');
  yield* streamPlaintext(userKey, chunkMap);
}

/** One write with backpressure. Without it a fast pool buffers the whole file in the socket. */
async function writeWithBackpressure(res: Response, bytes: Buffer): Promise<void> {
  if (!res.write(bytes)) {
    await new Promise<void>((resolve) => res.once('drain', resolve));
  }
}

/**
 * What to do when a stream fails after the headers are out.
 *
 * There is no status code left to change and the error handler would append a JSON body to a
 * half-written file, so the connection is destroyed instead: the declared `Content-Length` (or, for a
 * zip, the missing central directory) won't match, and the client sees a truncated download rather than
 * a corrupt one that looks complete.
 */
function abortMidStream(res: Response, err: unknown): void {
  console.error('A download failed mid-stream:', err instanceof Error ? err.message : err);
  res.destroy();
}

downloadRouter.get('/folder/:nodeId', async (req, res, next) => {
  try {
    const { nodeId } = paramsSchema.parse(req.params);
    const folder = await getOwnedNode(req.authUser!.id, nodeId);
    if (folder.type !== 'folder') throw new ConflictError('That is a file. Download it directly.');

    // Walked before the first byte goes out, so an empty folder or an unreadable one is still a clean
    // refusal rather than a zip the member has to open to discover is empty.
    const files = await collectFolderFiles(req.authUser!.id, folder);
    if (files.length === 0) throw new ConflictError("There's nothing in this folder to download.");

    const userKey = await dataKeyFor(req.authUser!.id);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `${folder.name}.zip`));
    res.setHeader('Cache-Control', 'private, no-store');
    // Deliberately no Content-Length: the archive's size isn't known until it has been written, and
    // guessing it is how a client is told a download is complete when it isn't. Express will use
    // chunked transfer encoding, which is what a streamed archive wants.

    const zip = new ZipWriter((bytes) => writeWithBackpressure(res, bytes));
    for (const file of files) {
      await zip.addFile({
        path: file.path,
        modifiedAt: file.node.updatedAt,
        content: filePlaintext(userKey, file.node.id),
      });
    }
    await zip.finish();
    res.end();
  } catch (err) {
    if (res.headersSent) {
      abortMidStream(res, err);
      return;
    }
    next(err);
  }
});

interface ZippedFile {
  node: NodeRow;
  /** Path inside the archive, relative to the folder being downloaded. */
  path: string;
}

/**
 * Every readable file under a folder, with its path inside the archive.
 *
 * Depth-first through `listChildren`, so every level is authorized by the same function the browser uses
 * — the folder ids come from the walk rather than from the request, but re-checking ownership per level
 * costs one indexed query and means a hand-crafted tree could not smuggle another member's node into
 * somebody's archive (golden rule §2 #4).
 *
 * `pending` and `error` files are skipped rather than refused: a folder is likely to contain one, and
 * refusing the whole archive because a single upload failed last week would make the feature unusable.
 * A file that has no bytes cannot be in a zip, and it is visible as such in the browser.
 */
async function collectFolderFiles(ownerUserId: string, folder: NodeRow): Promise<ZippedFile[]> {
  const found: ZippedFile[] = [];
  const queue: { id: string; prefix: string }[] = [{ id: folder.id, prefix: '' }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await listChildren(ownerUserId, folder.spaceId, current.id);
    for (const child of children) {
      const path = current.prefix ? `${current.prefix}/${child.name}` : child.name;
      if (child.type === 'folder') queue.push({ id: child.id, prefix: path });
      else if (child.state === 'ready') found.push({ node: child, path });
    }
  }

  return found;
}

downloadRouter.get('/:nodeId', async (req, res, next) => {
  try {
    const { nodeId } = paramsSchema.parse(req.params);
    const { disposition } = querySchema.parse(req.query);
    // Versions are readable here and nowhere that writes (`getOwnedFileForRead`): looking at an older
    // version should not mean restoring it first (DESIGN.md §4.7).
    const node = await getOwnedFileForRead(req.authUser!.id, nodeId);
    assertReadable(node);

    // The map is read before the headers because the declared length has to be what will actually be
    // written — `nodes.size_bytes` should agree with it and a mismatch would show up to the client as a
    // truncated file, so the figure comes from the rows that are about to be streamed.
    const chunkMap = await getChunkMap(nodeId);
    if (chunkMap.length === 0) throw new NotFoundError('This file has no stored content.');
    const sizeBytes = chunkMap.reduce((total, chunk) => total + chunk.sizeBytes, 0);

    const inlineType = disposition === 'inline' ? previewContentType(node.mimeType) : null;
    const withinPreviewCap = sizeBytes <= (await getSetting('previewMaxBytes'));
    // Falls back to an attachment rather than refusing, in both directions: a type we won't render and a
    // file too large to preview are both perfectly downloadable, and a 409 here would turn a click on a
    // file name into a dead end (DESIGN.md §6.5).
    const inline = inlineType !== null && withinPreviewCap;

    res.setHeader('Content-Type', inline ? inlineType! : (node.mimeType ?? 'application/octet-stream'));
    res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', node.name));
    res.setHeader('Content-Length', String(sizeBytes));
    // Plaintext of someone's private file — never cacheable by a proxy on the way back.
    res.setHeader('Cache-Control', 'private, no-store');
    if (inline) {
      // Belt and braces over the allowlist above, and worth both: whatever the type turns out to permit,
      // this response may load nothing, run nothing and reach nowhere. `sandbox` without `allow-scripts`
      // also drops the response into an opaque origin, so even a type that could script cannot touch the
      // API origin's cookie. The app-wide header (src/index.ts) sets only `frame-ancestors`, so this
      // narrows rather than contradicts it.
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data: blob:; sandbox");
    }

    const userKey = await dataKeyFor(req.authUser!.id);
    for await (const plaintext of streamPlaintext(userKey, chunkMap)) {
      await writeWithBackpressure(res, plaintext);
    }
    res.end();
  } catch (err) {
    if (res.headersSent) {
      abortMidStream(res, err);
      return;
    }
    next(err);
  }
});
