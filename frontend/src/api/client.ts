// Thin fetch wrapper for the backend HTTP API (ARCHITECTURE.md §8). This is the one place that
// knows the response envelope our own Express error handler uses (backend/src/lib/errors.ts:
// `{ error: { code, message, ...details } }`) — callers just catch ApiError. Better Auth's routes
// (`/api/auth/*`) use a different envelope and are handled separately in `api/auth.ts`.
// Exported because two things reach the backend without going through `request` below: the tus
// upload client, which speaks its own protocol (api/upload.ts), and the download link, which is a
// plain browser navigation so the file streams to disk instead of through memory (api/download.ts).
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * The request never reached the server — no connection, DNS failure, the instance asleep and unreachable.
 * Distinct from {@link ApiError}, which means the server answered and said no.
 *
 * The distinction carries weight beyond wording: it is the only thing that may make the app fall back to
 * cached metadata (`@/lib/offlineMetadata`). Treating a `401` as offline would let an expired or revoked
 * session keep rendering as signed in from cache, which is the opposite of what a `401` is for.
 */
export class OfflineError extends Error {
  constructor(message = "Couldn't reach PineVault. Check your connection.") {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
  } catch {
    // `fetch` rejects only when it never got an answer; every HTTP status resolves. Nothing from the
    // rejection is worth relaying — it is a browser-worded network message, not something about PineVault.
    throw new OfflineError();
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const errorBody = (body as { error?: { code?: string; message?: string } } | null)?.error;
    const { code, message, ...details } = errorBody ?? {};
    throw new ApiError(
      response.status,
      code ?? 'UNKNOWN',
      message ?? 'Something went wrong on our end.',
      details,
    );
  }

  return body as T;
}

export const api = {
  get: <T>(path: string): Promise<T> => request<T>(path),
  post: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>(path, { method: 'PATCH', body: body !== undefined ? JSON.stringify(body) : undefined }),
  delete: <T>(path: string): Promise<T> => request<T>(path, { method: 'DELETE' }),
};
