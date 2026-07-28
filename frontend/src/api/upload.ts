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
  onProgress: (bytesSent: number, bytesTotal: number) => void;
  onAccepted: (result: UploadAccepted) => void;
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
        // Fall through — the bytes did arrive, we just can't follow the processing job.
      }
      onFailed({ code: 'UNKNOWN', message: "The upload finished but the server didn't confirm it." });
    },
    onError(error) {
      onFailed(readRefusal(error));
    },
  });

  upload.start();

  return {
    pause: () => void upload.abort(false),
    resume: () => upload.start(),
    cancel: () => upload.abort(true),
  };
}
