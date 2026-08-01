// Covers the Drive-call retry classification (golden rule §2 #8) — the bug this exists for: a
// chunk upload that fails with no HTTP status at all (a network blip, or a status googleapis put
// somewhere `safeErrorShape` didn't used to look) was being treated as non-retryable and thrown
// away after a single attempt, logged as "failed (status unknown) after 1 attempt(s)".
//
// Pure unit: these two functions are synchronous and side-effect free, so no mocking of googleapis
// or the retry loop's timing is needed — just feed in error shapes and read the verdict.
import { describe, expect, it } from 'vitest';
import { isRetryable, safeErrorShape } from '@/drive/client';

describe('safeErrorShape', () => {
  it('reads a numeric status straight off the error', () => {
    expect(safeErrorShape({ status: 429 })).toEqual({ status: 429 });
  });

  it('falls back to a numeric code when status is absent', () => {
    expect(safeErrorShape({ code: 503 })).toEqual({ status: 503 });
  });

  it('reads the status from gaxios-shaped errors nested at .response.status', () => {
    expect(safeErrorShape({ response: { status: 500 } })).toEqual({ status: 500 });
  });

  it('reads the status from a Drive JSON error body at .response.data.error.code', () => {
    expect(safeErrorShape({ response: { data: { error: { code: 429 } } } })).toEqual({ status: 429 });
  });

  it('prefers a top-level status over a nested one when both are present', () => {
    expect(safeErrorShape({ status: 503, response: { status: 500 } })).toEqual({ status: 503 });
  });

  it('reads the rate-limit reason off top-level .errors[0].reason', () => {
    expect(safeErrorShape({ status: 403, errors: [{ reason: 'rateLimitExceeded' }] })).toEqual({
      status: 403,
      reason: 'rateLimitExceeded',
    });
  });

  it('reads the rate-limit reason off the nested Drive error body when top-level .errors is absent', () => {
    expect(
      safeErrorShape({ status: 403, response: { data: { error: { errors: [{ reason: 'quotaExceeded' }] } } } }),
    ).toEqual({ status: 403, reason: 'quotaExceeded' });
  });

  it('recognises a known transient network code on the error itself', () => {
    expect(safeErrorShape({ code: 'ETIMEDOUT' })).toEqual({ networkCode: 'ETIMEDOUT' });
  });

  it('recognises a known transient network code on .cause, for fetch/undici wrappers', () => {
    expect(safeErrorShape({ cause: { code: 'ECONNRESET' } })).toEqual({ networkCode: 'ECONNRESET' });
  });

  it('does not treat an unrecognised string code as a transient network code', () => {
    expect(safeErrorShape({ code: 'SOMETHING_MADE_UP' })).toEqual({});
  });

  it('returns nothing for a non-object throw', () => {
    expect(safeErrorShape('just a string')).toEqual({});
    expect(safeErrorShape(null)).toEqual({});
    expect(safeErrorShape(undefined)).toEqual({});
  });

  it('returns nothing for a plain Error with no status anywhere', () => {
    expect(safeErrorShape(new Error('the file id was missing from a 200 response'))).toEqual({});
  });
});

describe('isRetryable', () => {
  it('retries a 429', () => {
    expect(isRetryable({ status: 429 })).toBe(true);
  });

  it('retries a 403 only when the reason is a rate-limit reason', () => {
    expect(isRetryable({ status: 403, reason: 'rateLimitExceeded' })).toBe(true);
    expect(isRetryable({ status: 403, reason: 'userRateLimitExceeded' })).toBe(true);
    expect(isRetryable({ status: 403, reason: 'quotaExceeded' })).toBe(true);
    // A permissions 403 would just fail four times slower.
    expect(isRetryable({ status: 403, reason: 'insufficientPermissions' })).toBe(false);
    expect(isRetryable({ status: 403 })).toBe(false);
  });

  it('retries any 5xx', () => {
    expect(isRetryable({ status: 500 })).toBe(true);
    expect(isRetryable({ status: 503 })).toBe(true);
    expect(isRetryable({ status: 599 })).toBe(true);
  });

  it('does not retry a 4xx that is not the rate-limit 403 or a 429', () => {
    expect(isRetryable({ status: 400 })).toBe(false);
    expect(isRetryable({ status: 401 })).toBe(false);
    expect(isRetryable({ status: 404 })).toBe(false);
  });

  it('retries a recognised transient network code even with no HTTP status', () => {
    expect(isRetryable({ networkCode: 'ETIMEDOUT' })).toBe(true);
    expect(isRetryable({ networkCode: 'ECONNRESET' })).toBe(true);
  });

  it('does not retry a statusless error with no recognised network code — this was the bug', () => {
    // Before the fix, every statusless error (including these two) fell through to `false` and
    // died on attempt 1 regardless of `maxAttempts`, logged as "status unknown".
    expect(isRetryable({})).toBe(false);
    expect(isRetryable({ reason: 'rateLimitExceeded' })).toBe(false);
  });
});
