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
import {
  AccountSuspendedError,
  AppError,
  BadRequestError,
  MaintenanceModeError,
  NotFoundError,
  PasswordChangeRequiredError,
  ReadOnlyError,
  UnauthorizedError,
} from '@/lib/errors';
import { uploadStore } from '@/lib/uploadStore';
import { getSetting } from '@/services/settings';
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
  /**
   * What to do about a file already sitting there under that name (DESIGN.md §4.6, §4.7). Absent means
   * `reject`, so an ordinary upload is unchanged and only a deliberate Replace or Keep both sends this —
   * a client cannot destroy something it never mentioned by omitting a field.
   */
  onConflict: z.enum(['reject', 'replace', 'keepBoth']).default('reject'),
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
 *
 * It has to re-apply the forced-password-change gate by hand, because this endpoint is not behind
 * `requireSession`: tus owns the protocol, so the middleware chain every other route group gets
 * (src/index.ts) stops short of it. ARCHITECTURE.md §5 states the rule this restores — while
 * `must_change_password` is set, **every** route is refused with `PASSWORD_CHANGE_REQUIRED` and only
 * `/api/me` stays reachable. Without this check that was untrue of exactly one route, and the one it
 * was untrue of accepted file writes: a temporary password read out in a kitchen bought the ability
 * to upload, which is the precise thing §5 argues a temporary password must not buy (golden rule
 * §2 #4). Enforcing it here and not only in the browser is the whole point of that section.
 */
async function requireUploadSession(req: { headers: Headers }) {
  const appUser = await resolveAppUserFromHeaders(req.headers);
  if (!appUser) throw new UnauthorizedError();
  if (appUser.suspended) throw new AccountSuspendedError();
  if (appUser.mustChangePassword) throw new PasswordChangeRequiredError();
  return appUser;
}

/**
 * The read-only refusal, re-applied here by hand for the same reason the password gate is
 * (`denyWhenReadOnly`, src/auth/middleware.ts, DESIGN.md §4.12).
 *
 * **Every verb, not only the create.** A read-only member could otherwise be refused a new upload and still
 * finish one they had already started, or `DELETE` an upload URL to release a reservation — and "cannot
 * upload" that admits an upload begun a moment before the setting changed is not the promise the setting
 * makes. This is the lesson §5 records about this endpoint stated once more: tus is mounted above the
 * router, so anything the router applies as middleware has to be re-applied inside these hooks.
 */
function denyReadOnlyUpload(appUser: { readOnly: boolean }): void {
  if (appUser.readOnly) throw new ReadOnlyError();
}

/**
 * The household-wide sibling of {@link denyReadOnlyUpload} — `settings.maintenanceMode`
 * (src/services/settings.ts), re-applied here for the same reason: tus sits above the router, so
 * nothing the router would otherwise enforce as middleware reaches this endpoint for free. Applies to
 * every member, admin included — falls back to allowing the request if the settings read itself fails,
 * matching `denyWhenMaintenanceMode`'s own fail-safe posture (a database hiccup must not turn every
 * upload in the household into a 503).
 */
async function denyMaintenanceModeUpload(): Promise<void> {
  try {
    if ((await getSetting('maintenanceMode')) === 1) throw new MaintenanceModeError();
  } catch (err) {
    if (err instanceof MaintenanceModeError) throw err;
  }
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
    denyReadOnlyUpload(appUser);
    await denyMaintenanceModeUpload();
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
    denyReadOnlyUpload(appUser);
    await denyMaintenanceModeUpload();

    const raw = upload.metadata ?? {};
    const parsed = createMetadataSchema.safeParse({
      spaceId: raw.spaceId ?? undefined,
      parentId: raw.parentId === undefined || raw.parentId === null || raw.parentId === '' ? null : raw.parentId,
      filename: raw.filename ?? undefined,
      filetype: raw.filetype === null || raw.filetype === '' ? undefined : raw.filetype,
      onConflict: raw.onConflict === null || raw.onConflict === '' ? undefined : raw.onConflict,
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
      parsed.data.onConflict,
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
