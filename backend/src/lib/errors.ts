// Typed errors + central Express error handler (backend/) — AGENTS.md §7: throw typed errors,
// map to safe HTTP responses, never leak internals (stack traces, SQL, tokens) to clients.
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra, safe-to-expose fields merged into the JSON error response (e.g. quota numbers). */
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'The request was invalid.') {
    super(400, 'BAD_REQUEST', message);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'You need to log in to do that.') {
    super(401, 'UNAUTHORIZED', message);
  }
}

// Golden rule #4 (AGENTS.md §2): a node/resource reference is meaningless without an
// authorization check. Every route that fails that check throws this — deliberately identical
// to NotFoundError from the client's point of view, so a session can't distinguish "not yours"
// from "doesn't exist" (avoids leaking existence of other users' resources).
export class ForbiddenError extends AppError {
  constructor(message = "You don't have access to that.") {
    super(404, 'NOT_FOUND', message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Not found.') {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'That conflicts with the current state.') {
    super(409, 'CONFLICT', message);
  }
}

/**
 * The session is real, but its password was set by an admin and hasn't been replaced yet
 * (Screens.md Screen 3). A distinct code rather than a plain 403 so the frontend can tell "finish
 * setting yourself up" apart from "you may not do this" and show the right screen.
 */
export class PasswordChangeRequiredError extends AppError {
  constructor(message = 'Choose your own password before continuing.') {
    super(403, 'PASSWORD_CHANGE_REQUIRED', message);
  }
}

export class NotImplementedError extends AppError {
  constructor(message = 'Not implemented yet.') {
    super(501, 'NOT_IMPLEMENTED', message);
  }
}

// A required piece of server configuration is missing, so a feature can't run — as opposed to the
// request being wrong. Distinct from NotImplementedError: the code exists, the operator hasn't
// finished setting it up (e.g. GOOGLE_CLIENT_ID/SECRET, src/services/accountLinks.ts). The message
// names the setting, never its value.
export class NotConfiguredError extends AppError {
  constructor(message = "That isn't set up on this server yet.") {
    super(503, 'NOT_CONFIGURED', message);
  }
}

// An upstream service (Google) failed or rate-limited us past our retries. Raised only by
// src/drive/client.ts, which converts googleapis errors into this so nothing carrying a token can
// travel further up the stack (AGENTS.md §2 #5).
export class UpstreamError extends AppError {
  constructor(message = "Couldn't reach Google just now. Try again in a moment.") {
    super(502, 'UPSTREAM_ERROR', message);
  }
}

// Carries the arithmetic the frontend's UploadItem.refused state needs (frontend/src/types/upload.ts).
// `scope` names which of the two limits ran out (src/services/spaces.ts): the admin-set allowance
// for the whole account, or the member's own cap on this space. They read very differently to the
// person being turned away — one they can fix themselves, the other they can't.
export type QuotaScope = 'account' | 'space';

export class QuotaExceededError extends AppError {
  constructor(requiredBytes: number, remainingBytes: number, scope: QuotaScope = 'account') {
    super(
      409,
      'QUOTA_EXCEEDED',
      scope === 'space'
        ? 'This file needs more space than this space has left.'
        : 'This file needs more space than your allowance has left.',
      { requiredBytes, remainingBytes, scope },
    );
  }
}

// better-auth's admin-plugin endpoints (src/services/members.ts) throw their own APIError.
// `@better-auth/core` isn't a direct dependency we can import types from (pnpm phantom-dependency
// rules), so this duck-types the shape instead of an `instanceof` check — better-auth's own
// error messages are already user-facing-safe strings, so relaying them isn't a leak.
interface BetterAuthLikeError {
  status?: string;
  body?: { message?: string; code?: string };
  message?: string;
}

function isBetterAuthError(err: unknown): err is BetterAuthLikeError {
  return typeof err === 'object' && err !== null && ('body' in err || 'status' in err);
}

export function fromBetterAuthError(err: unknown, fallbackMessage: string): AppError {
  if (!isBetterAuthError(err)) return new ConflictError(fallbackMessage);
  const message = err.body?.message ?? err.message ?? fallbackMessage;
  switch (err.status) {
    case 'BAD_REQUEST':
      return new BadRequestError(message);
    case 'UNAUTHORIZED':
      return new UnauthorizedError(message);
    case 'FORBIDDEN':
      return new ForbiddenError(message);
    case 'NOT_FOUND':
      return new NotFoundError(message);
    default:
      return new ConflictError(message);
  }
}

/**
 * The one thing a client is told when its input doesn't match a route's schema. Fixed on purpose: a
 * `ZodError`'s `issues` carry field paths and schema constraints, which name the internal shape of
 * our own request types — exactly the internals AGENTS.md §7 says never to leak. Nothing from the
 * error, and nothing from the request, is interpolated into it.
 */
export const MALFORMED_INPUT_MESSAGE = "Some of that wasn't in a form we could read. Check the values and try again.";

/**
 * Express only recognizes a 4-arg function as error-handling middleware, so `next` must stay in the
 * signature even though it's never called.
 *
 * A `ZodError` is translated rather than fallen through. Every route validates its params, query and
 * body at the boundary with `.parse()` (AGENTS.md §7), and Zod's error is not an `AppError` — so
 * without this line a client sending a malformed id got a `500` and put a full stack trace in the log
 * for a mistake that was never the server's. Nothing leaked either way; the status was simply wrong,
 * and production logs would read as if the server were failing.
 *
 * Deliberately not logged, at any level. A `400` is an ordinary answer, and every other 4xx here —
 * not-found, conflict, over-quota — passes silently for the same reason: the response is what tells
 * the client, and logging routine refusals is how a log stops being read.
 */
export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  void next;

  const safe =
    err instanceof AppError ? err : err instanceof ZodError ? new BadRequestError(MALFORMED_INPUT_MESSAGE) : null;

  if (safe) {
    res.status(safe.status).json({ error: { code: safe.code, message: safe.message, ...safe.details } });
    return;
  }

  console.error(`Unhandled error on ${req.method} ${req.path}:`, err instanceof Error ? err.stack : err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our end.' } });
}
