// Covers the central error handler's two jobs: answer a client's mistake as a client's mistake, and
// keep answering a genuine server fault loudly — without ever letting either one carry internals to the
// browser (AGENTS.md §7, §2 #5; DESIGN.md §6.5 "never leak internals or secrets").
//
// Pure unit: no database, no server. The handler only touches `req.method`/`req.path` and the two
// response methods, so a stub of each is the whole world it needs.
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AccountSuspendedError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  MALFORMED_INPUT_MESSAGE,
  QuotaExceededError,
  ReadOnlyError,
  UploadTooLargeError,
  describeError,
  errorHandler,
  summarizeError,
} from '@/lib/errors';

interface Captured {
  status: number | null;
  body: unknown;
}

function respond(err: unknown, path = '/api/accounts/not-a-uuid', method = 'GET'): Captured {
  const captured: Captured = { status: null, body: undefined };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(payload: unknown) {
      captured.body = payload;
      return this;
    },
  } as unknown as Response;

  errorHandler(err, { method, path } as Request, res, (() => {}) as never);
  return captured;
}

/** A real schema failure rather than a hand-made ZodError, so this tracks whatever Zod actually throws. */
function realZodError(): unknown {
  const schema = z.object({ id: z.uuid(), refreshToken: z.string().min(20) });
  try {
    schema.parse({ id: 'not-a-uuid', refreshToken: 'short' });
    throw new Error('the schema was supposed to reject that');
  } catch (err) {
    return err;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('malformed input', () => {
  it('answers 400, not 500', () => {
    const { status, body } = respond(realZodError());

    expect(status).toBe(400);
    expect(body).toEqual({ error: { code: 'BAD_REQUEST', message: MALFORMED_INPUT_MESSAGE } });
  });

  it('says nothing about the schema that rejected it', () => {
    const { body } = respond(realZodError());
    const serialized = JSON.stringify(body);

    // Field names, Zod's own issue codes, and the offending value all name internals or echo
    // untrusted input straight back. None of them belong in a response (AGENTS.md §7).
    for (const leak of ['refreshToken', 'uuid', 'invalid_type', 'too_small', 'issues', 'not-a-uuid']) {
      expect(serialized).not.toContain(leak);
    }
  });

  it('logs nothing — a rejected request is an ordinary answer, not an incident', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    respond(realZodError());

    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('typed application errors', () => {
  it('passes a conflict through with its own status and message', () => {
    const { status, body } = respond(new ConflictError('At least one admin must remain.'));

    expect(status).toBe(409);
    expect(body).toEqual({ error: { code: 'CONFLICT', message: 'At least one admin must remain.' } });
  });

  it('merges the safe details a caller attached', () => {
    // The over-quota case the upload tray reads its arithmetic from (frontend/src/types/upload.ts).
    const { status, body } = respond(new QuotaExceededError(1024, 512, 'space'));

    expect(status).toBe(409);
    expect(body).toMatchObject({
      error: { code: 'QUOTA_EXCEEDED', requiredBytes: 1024, remainingBytes: 512, scope: 'space' },
    });
  });
});

// The three refusals added with the per-member controls (DESIGN.md §4.12). What matters about each is not
// that it answers 403 or 409 — it is that a member turned away can tell *which* wall they hit, because the
// three have three different remedies and only one of them is anything they can act on themselves.
describe('the per-member refusals are distinguishable', () => {
  it('gives suspension its own code, so the app can explain rather than look broken', () => {
    const { status, body } = respond(new AccountSuspendedError());

    expect(status).toBe(403);
    expect(body).toMatchObject({ error: { code: 'ACCOUNT_SUSPENDED' } });
  });

  it('gives read-only its own code, and names what still works', () => {
    const { status, body } = respond(new ReadOnlyError());

    expect(status).toBe(403);
    expect(body).toMatchObject({ error: { code: 'READ_ONLY' } });
    // A refusal that doesn't say what *is* possible reads as an outage (DESIGN.md §6.5).
    expect(JSON.stringify(body)).toContain('download');
  });

  // Not a QUOTA_EXCEEDED, and that distinction is the point: over quota means "free something up", this
  // means "this file is too big however much room you have". The tray states the arithmetic either way.
  it('carries the two numbers for a file over the per-member ceiling', () => {
    const { status, body } = respond(new UploadTooLargeError(5_000, 1_024));

    expect(status).toBe(409);
    expect(body).toMatchObject({
      error: { code: 'UPLOAD_TOO_LARGE', sizeBytes: 5_000, limitBytes: 1_024 },
    });
  });

  it('is three distinct codes, not three spellings of "no"', () => {
    const codes = [
      new AccountSuspendedError(),
      new ReadOnlyError(),
      new UploadTooLargeError(2, 1),
      new QuotaExceededError(2, 1),
    ].map((err) => (respond(err).body as { error: { code: string } }).error.code);

    expect(new Set(codes).size).toBe(4);
  });
});

describe('a genuine server fault', () => {
  it('still answers 500 with nothing of the error in it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { status, body } = respond(new Error('connect ECONNREFUSED 10.0.0.1:5432'));

    expect(status).toBe(500);
    expect(body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our end.' },
    });
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
  });

  it('still logs it, because that one really is ours', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    respond(new Error('something broke'), '/api/nodes', 'POST');

    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('POST /api/nodes');
  });

  it('handles a thrown non-Error without falling over', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { status } = respond('just a string');

    expect(status).toBe(500);
  });
});

// The bug these exist for: a 500 that says what failed and never why.
//
// Drizzle wraps every failed statement in a `DrizzleQueryError` whose own message is only
// "Failed query: <sql>"; the reason lives on `.cause`, and `Error.prototype.stack` does not include
// it. The handler logged the stack, so three unapplied migrations produced an endless
// "Unhandled error on GET /api/me: Failed query: select … from users" with nothing anywhere in the
// output saying `column "invite_token_hash" does not exist`.
describe('logging an unexpected error', () => {
  /** Shaped like drizzle-orm's `DrizzleQueryError`, which is what the pool actually throws. */
  function queryError(sql: string, params: unknown[], cause: Error): Error {
    const err = new Error(`Failed query: ${sql}\nparams: ${params}`, { cause });
    return Object.assign(err, { query: sql, params });
  }

  function pgError(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
  }

  const undefinedColumn = pgError('column "invite_token_hash" does not exist', '42703');

  it('names the cause, which is the only part worth logging', () => {
    const described = describeError(
      queryError('select "invite_token_hash" from "users" where "id" = $1', ['u_1'], undefinedColumn),
    );

    expect(described).toContain('column "invite_token_hash" does not exist');
    expect(described).toContain('42703');
  });

  it('keeps the failing statement and the stack above it', () => {
    const described = describeError(queryError('select 1 from "users"', [], undefinedColumn));

    expect(described).toContain('Failed query: select 1 from "users"');
    expect(described).toContain('\n    at ');
  });

  // Golden rule §2 #5. Drizzle interpolates the bound parameters straight into its message, and Better
  // Auth's adapter shares this database client — so a failed insert into `session` puts the session
  // token in the log unless it is taken back out. The count survives; the values do not.
  it('never logs the bound parameters', () => {
    const token = 'HdT8kyaPWkGNiDuRabKnjC9QU1Pi0GLz';
    const err = queryError('insert into "session" ("token") values ($1)', [token], pgError('boom', '23505'));

    for (const described of [describeError(err), summarizeError(err)]) {
      expect(described).not.toContain(token);
      expect(described).toContain('[1 redacted]');
      expect(described).toContain('insert into "session"');
    }
  });

  it('walks the whole chain, not just the first cause', () => {
    const root = pgError('connect ECONNREFUSED', 'ECONNREFUSED');
    const middle = new Error('pool exhausted', { cause: root });

    expect(summarizeError(new Error('could not load settings', { cause: middle }))).toBe(
      'Error: could not load settings — caused by: Error: pool exhausted — ' +
        'caused by: Error: connect ECONNREFUSED (ECONNREFUSED)',
    );
  });

  // A cycle is the only way a cause chain is unbounded, and it is the one that would hang the log line.
  it('terminates on a cyclic cause', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;

    expect(summarizeError(b)).toBe('Error: b — caused by: Error: a');
  });

  it('handles a thrown non-Error and an error with no cause', () => {
    expect(summarizeError('just a string')).toBe('just a string');
    expect(describeError('just a string')).toBe('just a string');
    expect(summarizeError(new Error('alone'))).toBe('Error: alone');
  });

  it('is what the handler actually logs', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    respond(queryError('select 1 from "settings"', [], pgError('relation "settings" does not exist', '42P01')));

    expect(String(error.mock.calls[0][1])).toContain('relation "settings" does not exist');
  });
});

// Golden rule §2 #4 has an information-disclosure half: refusing access must not confirm that the
// thing exists. `ForbiddenError` and `NotFoundError` both answer 404/NOT_FOUND for that reason, and
// this pins the part that actually leaked — the human-readable message, which used to differ and so
// told a caller which of the two it had hit.
describe('"not yours" is indistinguishable from "does not exist"', () => {
  it('answers a forbidden reference byte-for-byte like a missing one', () => {
    const forbidden = respond(new ForbiddenError());
    const missing = respond(new NotFoundError());

    expect(forbidden.status).toBe(404);
    expect(forbidden).toEqual(missing);
  });

  it('leaves nothing in the response to tell the two apart', () => {
    // Serialised, because a difference in a nested `details` key would leak just as well as the
    // message did — and `toEqual` above would already have caught it, but this states the property.
    expect(JSON.stringify(respond(new ForbiddenError()).body)).toBe(
      JSON.stringify(respond(new NotFoundError()).body),
    );
  });

  it('still lets a caller-supplied message through, for the relayed better-auth cases', () => {
    // fromBetterAuthError passes better-auth's own already-user-safe text into these (src/lib/errors.ts).
    // Only the *defaults* have to match; an explicit message is a deliberate choice by the caller.
    const { body } = respond(new ForbiddenError('Only an admin can do that.'));

    expect(body).toMatchObject({ error: { code: 'NOT_FOUND', message: 'Only an admin can do that.' } });
  });
});
