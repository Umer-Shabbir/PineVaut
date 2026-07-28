// Identity auth (ARCHITECTURE.md §5) — talks directly to Better Auth's own REST routes, mounted
// at /api/auth/* (backend/src/index.ts, before express.json()). Not part of the generic `api`
// client (api/client.ts): Better Auth ships its own request/response envelope, verified against
// the installed better-auth@1.6.25 source (node_modules/better-auth/dist/api/routes/*.mjs) per
// AGENTS.md §11 rather than assumed. On failure it throws an AppError-shaped body directly
// (`{ message, code }`, not wrapped in `{ error: ... }` like our own API — see
// node_modules/better-call/dist/to-response.mjs).
import { forgetEverything } from '@/lib/offlineMetadata';
import { forgetQueuedUploads } from '@/lib/offlineUploadQueue';
import { indexedDbUploadStore, offlineQueueAvailable } from '@/lib/indexedDbUploadStore';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api';

export class AuthApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function authRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}/auth${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const errorBody = body as { message?: string; code?: string } | null;
    throw new AuthApiError(response.status, errorBody?.message ?? 'Something went wrong.', errorBody?.code);
  }

  return body as T;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  /** Set by the admin plugin (better-auth/plugins/admin) — mirrors our own `users.role`. */
  role?: string;
}

export interface SignInResult {
  token: string;
  user: AuthUser;
}

export function signIn(email: string, password: string, rememberMe = true): Promise<SignInResult> {
  return authRequest<SignInResult>('/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email, password, rememberMe }),
  });
}

export interface SignUpResult {
  token: string | null;
  user: AuthUser;
}

export function signUp(name: string, email: string, password: string): Promise<SignUpResult> {
  return authRequest<SignUpResult>('/sign-up/email', {
    method: 'POST',
    body: JSON.stringify({ name, email, password }),
  });
}

/**
 * Ends the session, and clears everything this browser cached about the member behind it.
 *
 * The local clear happens **whether or not the server call succeeds**. Signing out offline still has to
 * mean their file names stop being readable on this device — that is the whole promise of the action, and
 * it is the one half of it that doesn't need a network. The server-side session is invalidated on the
 * next successful sign-out or when it expires; leaving cached metadata behind because a request failed
 * would be the wrong way round (AGENTS.md §12 "fail safe").
 */
export async function signOut(): Promise<void> {
  try {
    await authRequest<{ success: boolean }>('/sign-out', { method: 'POST' });
  } finally {
    forgetEverything();
    // The queued uploads live in IndexedDB, not localStorage, so `forgetEverything` never reached them —
    // and they are the heaviest thing here: real `File` objects, i.e. the member's plaintext bytes and
    // file names, which used to survive into the next person's session on a shared browser. Awaited
    // inside `finally` so a failed sign-out still clears them, and guarded because a browser with no
    // IndexedDB had nothing to clear in the first place. A failure to clear must not swallow the
    // sign-out, so it is logged rather than thrown.
    if (offlineQueueAvailable()) {
      try {
        await forgetQueuedUploads(indexedDbUploadStore);
      } catch {
        console.warn('Could not clear the queued uploads for this browser.');
      }
    }
  }
}
