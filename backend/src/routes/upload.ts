// /api/upload/* — the resumable (tus) upload endpoint (ARCHITECTURE.md §3 "Write", §8).
//
// This is the one route group that isn't an Express handler in the usual sense: @tus/server owns
// the protocol, and we hook into it at three points.
//
//   onIncomingRequest  authorization on *every* verb, including the PATCH that carries bytes. An
//                      upload URL is a reference like any other, so golden rule §2 #4 applies: the
//                      session must own the upload behind that id, or it's a 404.
//   onUploadCreate     the quota check and the `nodes`/`jobs` rows, before a single byte is
//                      accepted (Screens.md Screen 6: refusals happen up front, never mid-transfer).
//   onUploadFinish     hands the received file to the queue. No storage work happens on this
//                      request (golden rule §2 #7).
//
// Failures are thrown as `{ status_code, body }`, which is @tus/server's contract; the body is the
// same `{ error: { code, message, ... } }` envelope our own error handler uses (src/lib/errors.ts)
// so the frontend has one shape to parse.
import { Server } from '@tus/server';
import type { Upload } from '@tus/server';
import { z } from 'zod';
import { resolveAppUserFromHeaders } from '@/auth/middleware';
import { config } from '@/lib/config';
import { AppError, BadRequestError, NotFoundError, UnauthorizedError } from '@/lib/errors';
import { uploadStore } from '@/lib/uploadStore';
import { abandonReservation, queueUploadProcessing, reserveUpload } from '@/services/upload';

/** What the tus layer persists alongside an upload so later requests can be authorized offline. */
const OWNER_META = 'pvOwnerUserId';
const NODE_META = 'pvNodeId';
const JOB_META = 'pvJobId';

// tus metadata arrives as a header, so every value is a string (or null when the key was sent
// bare). Coerced here and nowhere else — untrusted input is validated at the boundary (AGENTS.md §7).
const createMetadataSchema = z.object({
  spaceId: z.uuid(),
  parentId: z.uuid().nullable(),
  filename: z.string().trim().min(1).max(255),
  filetype: z.string().max(255).optional(),
});

function tusError(err: unknown): { status_code: number; body: string } {
  const appError = err instanceof AppError ? err : null;
  const status = appError?.status ?? 500;
  const code = appError?.code ?? 'INTERNAL_ERROR';
  const message = appError?.message ?? 'Something went wrong on our end.';
  if (!appError) console.error('Upload endpoint error:', err instanceof Error ? err.stack : err);
  return {
    status_code: status,
    body: JSON.stringify({ error: { code, message, ...(appError?.details ?? {}) } }),
  };
}

/**
 * `req.headers` on a tus request is a web `Headers`, which is exactly what Better Auth's
 * `getSession` wants — so the session cookie is read through the same helper as every other route
 * (src/auth/middleware.ts), not a second code path that could drift from it.
 */
async function requireUploadSession(req: { headers: Headers }) {
  const appUser = await resolveAppUserFromHeaders(req.headers);
  if (!appUser) throw new UnauthorizedError();
  return appUser;
}

export const tusServer = new Server({
  path: '/api/upload',
  datastore: uploadStore,
  // The SPA may be on another origin in production (ARCHITECTURE.md §9), and the session travels
  // as a cookie, so tus has to own CORS for this route rather than the app-wide middleware in
  // src/index.ts — it needs to allow the tus protocol headers, which that middleware does not.
  allowedOrigins: [config.frontendOrigin],
  allowedCredentials: true,
  respectForwardedHeaders: true,

  async onIncomingRequest(req, uploadId) {
    const appUser = await requireUploadSession(req);
    // POST (create) has no upload to own yet — onUploadCreate authorizes what it is being asked to
    // create. Every other verb addresses an existing upload and must prove it belongs here.
    if (req.method === 'POST' || !uploadId) return;

    let existing: Upload;
    try {
      existing = await uploadStore.getUpload(uploadId);
    } catch {
      throw new NotFoundError();
    }
    // Same 404 as an unknown id, deliberately: a member probing ids must not be able to tell
    // "someone else's upload" from "no such upload" (src/lib/errors.ts, ForbiddenError).
    if (existing.metadata?.[OWNER_META] !== appUser.id) throw new NotFoundError();

    // Cancelling has to give the reservation back, or the member stays charged for bytes that
    // never arrived. Done here rather than on the POST_TERMINATE event because by the time that
    // fires the metadata naming the node has already been deleted along with the upload.
    if (req.method === 'DELETE') {
      const nodeId = existing.metadata?.[NODE_META];
      if (nodeId) await abandonReservation(nodeId);
    }
  },

  async onUploadCreate(req, upload) {
    const appUser = await requireUploadSession(req);

    const raw = upload.metadata ?? {};
    const parsed = createMetadataSchema.safeParse({
      spaceId: raw.spaceId ?? undefined,
      parentId: raw.parentId === undefined || raw.parentId === null || raw.parentId === '' ? null : raw.parentId,
      filename: raw.filename ?? undefined,
      filetype: raw.filetype === null || raw.filetype === '' ? undefined : raw.filetype,
    });
    if (!parsed.success) throw new BadRequestError('This upload is missing a name or a space.');

    if (upload.size === undefined) throw new BadRequestError('This upload needs to declare its size.');

    const { node, job } = await reserveUpload(
      appUser.id,
      parsed.data.spaceId,
      parsed.data.parentId,
      parsed.data.filename,
      upload.size,
      parsed.data.filetype,
    );

    return {
      metadata: {
        ...raw,
        [OWNER_META]: appUser.id,
        [NODE_META]: node.id,
        [JOB_META]: job.id,
      },
    };
  },

  async onUploadFinish(_req, upload) {
    const nodeId = upload.metadata?.[NODE_META];
    const jobId = upload.metadata?.[JOB_META];
    if (!nodeId || !jobId) throw new BadRequestError('This upload lost track of what it belongs to.');

    await queueUploadProcessing(nodeId, jobId, upload.id);
    // Not part of the tus spec, but every mainstream client surfaces it, and the frontend needs the
    // job id to follow the "working" phase in the tray (Screens.md Screen 6).
    return {
      status_code: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, jobId }),
    };
  },

  async onResponseError(_req, err) {
    return tusError(err);
  },
});
