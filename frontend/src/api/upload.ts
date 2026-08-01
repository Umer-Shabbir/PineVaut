// /api/upload — resumable uploads over the tus protocol (ARCHITECTURE.md §3 "Write", §8).
//
// Screens.md Screen 6 asks for two visibly different phases, and this is where the first one comes
// from: `onProgress` drives the real percentage while bytes move, and `onAccepted` fires the moment
// the server takes over — after which the tray switches to the indeterminate "working" state and
// follows the job instead (the server is chunking, encrypting and replicating, with no bytes in
// flight and no meaningful percentage).
import * as tus from 'tus-js-client';
import { API_BASE_URL } from '@/api/client';

/** Sent in `PATCH`-sized pieces so a dropped connection resumes from the last one, not from zero. */
const TRANSFER_CHUNK_BYTES = 5 * 1024 * 1024;

export interface UploadAccepted {
  nodeId: string;
  jobId: string;
}

export interface UploadRefusal {
  code: string;
  message: string;
  requiredBytes?: number;
  remainingBytes?: number;
  /** Which limit ran out: the admin-set account allowance, or the member's cap on this space. */
  scope?: 'account' | 'space';
  /**
   * On `NAME_TAKEN`: what is already sitting there. The tray offers Replace when it is a file, and
   * only says "pick another name" when it is a folder — replacing a folder with a file would trash a
   * whole subtree, which no upload dialog should do by accident.
   */
  existingNodeId?: string;
  existingIsFile?: boolean;
  /** On `UPLOAD_TOO_LARGE`: the per-file ceiling this member's account carries (DESIGN.md §4.12). */
  sizeBytes?: number;
  limitBytes?: number;
}

/**
 * What to do about a file of that name already being there (DESIGN.md §4.6, §4.7).
 *
 * Defaults to `reject` everywhere, and the other two are only ever sent because the member pressed a
 * button — the server treats an absent value as `reject` for the same reason, so a client cannot destroy
 * something it never mentioned by omitting a field.
 *
 * `replace` is an update: the file that is there keeps its contents as a **version** of the new one, or
 * goes to the trash if the household keeps no versions. `keepBoth` is the answer when it isn't an update
 * at all — the new file lands beside the old one under a disambiguated name, and nothing is superseded.
 */
export type UploadConflictPolicy = 'reject' | 'replace' | 'keepBoth';

export interface UploadHandle {
  pause: () => void;
  resume: () => void;
  /** Also tells the server to drop its reservation, so the allowance isn't held by a dead upload. */
  cancel: () => Promise<void>;
}

export interface StartUploadOptions {
  file: File;
  spaceId: string;
  parentId: string | null;
  /** Omitted means `reject`; the tray passes `replace` only when the member chose it. */
  onConflict?: UploadConflictPolicy;
  /**
   * Pick up a transfer this browser already started, rather than beginning a new one.
   *
   * Set only when the caller is restoring an upload it had persisted — a page reload, a crash, a tab
   * closed and reopened (`lib/offlineUploadQueue.ts`). tus keeps the upload URL against the fingerprint
   * below, so a resume asks the server for its offset and sends the remainder; the alternative is
   * uploading a large file twice and reserving the member's allowance twice with it.
   *
   * **Resuming is not automatic and has to be asked for** — verified against the installed
   * `tus-js-client@4.3.1` rather than assumed (AGENTS.md §11): `Upload.start()` never consults the URL
   * storage, and `findPreviousUploads` is the only thing that does. If nothing is found, or the URL the
   * server had has since gone (its scratch disk is ephemeral — ARCHITECTURE.md §9), tus falls back to
   * creating a fresh upload on its own, which is the correct thing to do and needs nothing here.
   */
  resume?: boolean;
  onProgress: (bytesSent: number, bytesTotal: number) => void;
  /**
   * The server has all the bytes and is now storing them.
   *
   * `null` means it has them but did not say which node and job they became, which happens in exactly one
   * case: a resumed transfer whose bytes had *already* all arrived before the page went away, so tus
   * settles on the `HEAD` that discovered the offset rather than on a `PATCH`, and only a `PATCH` carries
   * our response body. The work is genuinely underway; there is simply nothing to follow.
   */
  onAccepted: (result: UploadAccepted | null) => void;
  onFailed: (refusal: UploadRefusal) => void;
}

/** Our own error envelope (backend/src/lib/errors.ts) arrives as the tus response body. */
function readRefusal(error: Error | tus.DetailedError): UploadRefusal {
  const body = 'originalResponse' in error ? error.originalResponse?.getBody() : undefined;
  if (body) {
    try {
      const parsed: unknown = JSON.parse(body);
      const envelope = (parsed as { error?: Record<string, unknown> } | null)?.error;
      if (envelope && typeof envelope.message === 'string') {
        return {
          code: typeof envelope.code === 'string' ? envelope.code : 'UNKNOWN',
          message: envelope.message,
          requiredBytes: typeof envelope.requiredBytes === 'number' ? envelope.requiredBytes : undefined,
          remainingBytes: typeof envelope.remainingBytes === 'number' ? envelope.remainingBytes : undefined,
          scope: envelope.scope === 'space' || envelope.scope === 'account' ? envelope.scope : undefined,
          existingNodeId: typeof envelope.existingNodeId === 'string' ? envelope.existingNodeId : undefined,
          existingIsFile: typeof envelope.existingIsFile === 'boolean' ? envelope.existingIsFile : undefined,
          sizeBytes: typeof envelope.sizeBytes === 'number' ? envelope.sizeBytes : undefined,
          limitBytes: typeof envelope.limitBytes === 'number' ? envelope.limitBytes : undefined,
        };
      }
    } catch {
      // Not our envelope — fall through to the generic message below.
    }
  }
  return { code: 'UNKNOWN', message: "This file couldn't be uploaded. Check your connection and try again." };
}

function statusOf(error: Error | tus.DetailedError): number | null {
  return 'originalResponse' in error ? (error.originalResponse?.getStatus() ?? null) : null;
}

export function startUpload({
  file,
  spaceId,
  parentId,
  onConflict = 'reject',
  resume = false,
  onProgress,
  onAccepted,
  onFailed,
}: StartUploadOptions): UploadHandle {
  const upload = new tus.Upload(file, {
    endpoint: `${API_BASE_URL}/upload`,
    chunkSize: TRANSFER_CHUNK_BYTES,
    retryDelays: [0, 1000, 3000, 5000],
    removeFingerprintOnSuccess: true,
    // A replacing upload must not resume a rejected one's session. tus fingerprints by file identity
    // and endpoint, so without this the retry-as-Replace would find the previous attempt's cached
    // URL — an upload the server already refused — and try to continue it instead of creating a new
    // one carrying the new metadata.
    fingerprint: async (input) =>
      [
        'pinevault',
        spaceId,
        parentId ?? 'root',
        onConflict,
        file.name,
        String(input.size ?? file.size),
        String(file.lastModified),
      ].join('/'),
    metadata: {
      spaceId,
      // tus metadata values are strings; the backend reads an empty one as "the space root".
      parentId: parentId ?? '',
      filename: file.name,
      filetype: file.type,
      onConflict,
    },
    // The session travels as a cookie and the API may be on another origin in production
    // (ARCHITECTURE.md §9). tus-js-client has no `withCredentials` option, so it is set on the
    // request object it hands us here.
    onBeforeRequest(request) {
      const xhr: unknown = request.getUnderlyingObject();
      if (xhr instanceof XMLHttpRequest) xhr.withCredentials = true;
    },
    // A refusal is an answer, not a hiccup. Retrying an over-allowance 409 or an expired session
    // would just delay telling the member what happened (Screens.md Screen 6: "never silent").
    onShouldRetry(error) {
      const status = statusOf(error);
      if (status === null) return true;
      if (status === 423) return true; // tus's "upload is locked" — genuinely worth waiting out.
      return status < 400 || status >= 500;
    },
    onProgress,
    onSuccess({ lastResponse }) {
      try {
        const parsed: unknown = JSON.parse(lastResponse.getBody());
        const { nodeId, jobId } = parsed as Partial<UploadAccepted>;
        if (typeof nodeId === 'string' && typeof jobId === 'string') {
          onAccepted({ nodeId, jobId });
          return;
        }
      } catch {
        // Fall through: the bytes did arrive — tus only reports success on a 2xx that completed the
        // upload — we just can't follow the processing job. See `onAccepted`'s `null` case.
      }
      // Deliberately **not** reported as a failure. It used to be, and it was right to be while nothing
      // ever resumed: the only way to reach here was a malformed answer to a `PATCH` that finished the
      // file. A resume reaches it on the ordinary path, and telling a member their upload failed when the
      // server has all of it — and is storing it — would be the worst available answer.
      onAccepted(null);
    },
    onError(error) {
      onFailed(readRefusal(error));
    },
  });

  /**
   * Cancelled before it ever started.
   *
   * The handle is returned synchronously while the resume lookup below is still a promise, so `cancel()`
   * can genuinely arrive first — and `abort` on an upload that has not started leaves nothing to stop it
   * from starting afterwards.
   */
  let abandoned = false;

  async function begin(): Promise<void> {
    if (resume) {
      try {
        const previous = await upload.findPreviousUploads();
        // Newest first: the fingerprint is exact (space, folder, conflict policy, name, size, mtime), so
        // more than one entry means an earlier attempt was left behind, and the last one is the live one.
        const latest = previous.at(-1);
        if (latest) upload.resumeFromPreviousUpload(latest);
      } catch {
        // Nothing stored, or storage refused to answer. Starting from the beginning is always correct.
      }
    }
    if (!abandoned) upload.start();
  }

  void begin();

  return {
    pause: () => void upload.abort(false),
    resume: () => upload.start(),
    cancel: () => {
      abandoned = true;
      return upload.abort(true);
    },
  };
}
