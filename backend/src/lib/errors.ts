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

/**
 * The message every 404 carries, whether the thing is absent or merely not yours.
 *
 * It is shared between the two classes below rather than written twice, because the property that
 * matters is that they are *byte-identical* on the wire and a second literal is how that stops being
 * true. It previously wasn't: `ForbiddenError` said "You don't have access to that." where
 * `NotFoundError` said "Not found.", so although both answered `404 NOT_FOUND`, the message told a
 * caller which one it had hit — a working existence oracle for other members' nodes, spaces and
 * accounts, and confirmation from `requireAdmin` that an admin route is real. Same status, same code,
 * same message, or the distinction leaks.
 */
const NOT_FOUND_MESSAGE = 'Not found.';

// Golden rule #4 (AGENTS.md §2): a node/resource reference is meaningless without an
// authorization check. Every route that fails that check throws this — deliberately
// indistinguishable from NotFoundError on the wire, so a session can't tell "not yours" from
// "doesn't exist" (avoids leaking the existence of other users' resources).
export class ForbiddenError extends AppError {
  constructor(message = NOT_FOUND_MESSAGE) {
    super(404, 'NOT_FOUND', message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = NOT_FOUND_MESSAGE) {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'That conflicts with the current state.', code = 'CONFLICT', details?: Record<string, unknown>) {
    super(409, code, message);
    if (details) Object.assign(this, { details });
  }
}

/**
 * A sibling of that name already exists — and, unlike every other conflict, there is something the
 * member can be *offered* rather than just told.
 *
 * A distinct code because the upload tray branches on it: uploading `budget.xlsx` where a
 * `budget.xlsx` already lives is almost always an update, and the answer is a Replace button rather
 * than "delete the old one first, then try again" (DESIGN.md §4.6). Replacing puts the previous file
 * in the trash, so the update is one action and the old content is still recoverable.
 *
 * It carries the existing node's id so the tray can offer that button without a second lookup. Safe to
 * expose: it is the member's own node, in their own folder, which they can already see.
 */
export class NameTakenError extends ConflictError {
  constructor(name: string, existingNodeId: string, existingIsFile: boolean) {
    super(`"${name}" already exists here.`, 'NAME_TAKEN', { existingNodeId, existingIsFile });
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

/**
 * The session is real and an admin has suspended this member (`users.suspended_at`,
 * ARCHITECTURE.md §5 "Suspending a member", DESIGN.md §4.12).
 *
 * A distinct code for the same reason {@link PasswordChangeRequiredError} has one: the frontend has to be
 * able to tell "you may not do this" from "your account is switched off", because only one of them has an
 * answer the member can act on, and that answer is *talk to the admin* rather than *try again*.
 *
 * Like the password gate, `/api/me` stays reachable while it is set — a member who cannot be told why they
 * are being refused gets a blank app and no explanation, which is the failure DESIGN.md §6.5 exists to
 * prevent. Everything else answers this.
 */
export class AccountSuspendedError extends AppError {
  constructor(message = 'This account has been suspended. Ask an admin to reinstate it.') {
    super(403, 'ACCOUNT_SUSPENDED', message);
  }
}

/**
 * Public signup is switched off (`settings.allowSelfSignup`, DESIGN.md §8, §11). Raised at the Express
 * layer in front of Better Auth's sign-up route (src/index.ts) rather than inside it — see the comment
 * there for why that has to be where this is decided.
 */
export class SignUpDisabledError extends AppError {
  constructor(message = 'Signing up without an invite is turned off.') {
    super(403, 'SIGN_UP_DISABLED', message);
  }
}

/**
 * The member may browse and download and may not add or destroy anything (`users.read_only_at`,
 * DESIGN.md §4.12).
 *
 * Narrower than the two above and deliberately so: it is raised only by the routes that change what the
 * pool is holding — upload, copy, delete, purge, empty the trash — and never by browsing, downloading,
 * renaming, moving or organising. The message names the two things that still work, because a refusal that
 * doesn't say what *is* possible reads as an outage.
 */
export class ReadOnlyError extends AppError {
  constructor(
    message = 'This account is read-only: you can browse and download, but not upload or delete. Ask an admin to change it.',
  ) {
    super(403, 'READ_ONLY', message);
  }
}

/**
 * The whole household is in maintenance mode (`settings.maintenanceMode`, AGENTS.md-requested feature,
 * not in ARCHITECTURE.md/DESIGN.md before this change — see `services/settings.ts` for why it's a
 * separate flag from {@link ReadOnlyError}).
 *
 * A distinct code from `READ_ONLY` even though the refusal is identical in shape, because the remedy
 * differs: a member reads this as "ask an admin", but an *admin* reading `READ_ONLY` on their own action
 * would be confusing — this message says what is actually happening and that it is temporary and
 * deliberate, not a permission problem.
 */
export class MaintenanceModeError extends AppError {
  constructor(
    message = 'PineVault is in maintenance mode: browsing and downloading still work, but nothing can be uploaded, copied or deleted right now.',
  ) {
    super(503, 'MAINTENANCE_MODE', message);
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

/**
 * One file is larger than this member's own per-file ceiling (`users.max_upload_bytes`,
 * DESIGN.md §4.12).
 *
 * Distinct from {@link QuotaExceededError} because the remedy is different and a member has to be able to
 * tell them apart: over quota means "free something up or ask for more allowance", and this means "this
 * file is too big however much room you have". It carries both numbers for the same reason the quota error
 * does — the upload tray states the arithmetic rather than just refusing.
 */
export class UploadTooLargeError extends AppError {
  constructor(sizeBytes: number, limitBytes: number) {
    super(409, 'UPLOAD_TOO_LARGE', 'This file is larger than the biggest single upload your account allows.', {
      sizeBytes,
      limitBytes,
    });
  }
}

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
 * Every `Error` reachable from `err` by following `cause`, outermost first.
 *
 * Bounded by a seen-set rather than a depth limit, because the only way this chain is unbounded is a
 * cycle, and a cycle is what would hang the log line.
 */
function causeChain(err: unknown): Error[] {
  const chain: Error[] = [];
  const seen = new Set<unknown>();
  for (let current = err; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current);
    chain.push(current);
  }
  return chain;
}

/**
 * Takes the bound query parameters back out of whatever text carries them.
 *
 * Drizzle's `DrizzleQueryError` builds its message as `Failed query: <sql>\nparams: <values>`, and a
 * log line is the one place those values would surface. Better Auth's adapter runs through the same
 * client, so a failed insert into `session` would print the session token, and a failed write to
 * `google_accounts` its sealed refresh token — golden rule §2 #5. The SQL is kept, because that is the
 * half that says which statement failed; the values are replaced by how many there were.
 */
function redactParams(text: string, err: Error): string {
  const { params } = err as Error & { params?: unknown };
  if (!Array.isArray(params)) return text;
  return text.replace(/^params: .*$/m, `params: [${params.length} redacted]`);
}

/** One error with its stack. */
function describeOne(err: Error): string {
  return redactParams(err.stack ?? `${err.name}: ${err.message}`, err);
}

/** One error in a line. A `code` is the most useful thing a `pg` error adds, and it carries no values. */
function labelOne(err: Error): string {
  const { code } = err as Error & { code?: unknown };
  const suffix = typeof code === 'string' || typeof code === 'number' ? ` (${code})` : '';
  return redactParams(`${err.name}: ${err.message}${suffix}`, err);
}

/**
 * What to log for an unexpected error: its stack, then each `cause` beneath it.
 *
 * `Error.prototype.stack` does not include `cause`, and Drizzle puts the entire reason a statement
 * failed there — its own message is only ever `Failed query: <sql>`. So logging the stack alone
 * produced pages of "Failed query" with nothing in them to act on, and three unapplied migrations read
 * as an unexplained 500 loop rather than as `relation "settings" does not exist`. The whole value of
 * logging a server fault is being told what it was.
 */
export function describeError(err: unknown): string {
  const [top, ...causes] = causeChain(err);
  if (!top) return String(err);
  return [describeOne(top), ...causes.map((cause) => `  caused by: ${labelOne(cause)}`)].join('\n');
}

/**
 * The same chain without the stack, for the places that report a handled failure rather than an
 * incident and would otherwise repeat a full trace on every retry (src/services/settings.ts).
 */
export function summarizeError(err: unknown): string {
  const chain = causeChain(err);
  if (chain.length === 0) return String(err);
  return chain.map(labelOne).join(' — caused by: ');
}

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

  console.error(`Unhandled error on ${req.method} ${req.path}:`, describeError(err));
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our end.' } });
}
