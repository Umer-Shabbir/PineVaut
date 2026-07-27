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
  ConflictError,
  MALFORMED_INPUT_MESSAGE,
  QuotaExceededError,
  errorHandler,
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
