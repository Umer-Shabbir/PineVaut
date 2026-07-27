// The only thing standing in front of /api/cron/housekeeping (ARCHITECTURE.md §9). It runs with no
// session and no user, so this comparison is the whole of the authorization — worth testing the near
// misses, not just the happy path (AGENTS.md §12).
import { describe, expect, it } from 'vitest';
import { verifyCronSecret } from '@/lib/cronAuth';

const SECRET = 'a-long-random-cron-secret-value';

describe('verifyCronSecret', () => {
  it('accepts the configured secret as a bearer token', () => {
    expect(verifyCronSecret(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });

  it('accepts the scheme case-insensitively, as HTTP does', () => {
    expect(verifyCronSecret(`bearer ${SECRET}`, SECRET)).toBe(true);
    expect(verifyCronSecret(`BEARER ${SECRET}`, SECRET)).toBe(true);
  });

  it('rejects a wrong secret of the same length', () => {
    const wrong = 'b'.repeat(SECRET.length);
    expect(wrong).toHaveLength(SECRET.length);
    expect(verifyCronSecret(`Bearer ${wrong}`, SECRET)).toBe(false);
  });

  it('rejects a secret of a different length rather than throwing', () => {
    // timingSafeEqual throws on mismatched buffer sizes; hashing first is what keeps this a plain
    // false instead of a 500 that would also confirm the length was wrong.
    expect(() => verifyCronSecret('Bearer short', SECRET)).not.toThrow();
    expect(verifyCronSecret('Bearer short', SECRET)).toBe(false);
    expect(verifyCronSecret(`Bearer ${SECRET}${SECRET}`, SECRET)).toBe(false);
  });

  it('rejects a prefix of the real secret', () => {
    expect(verifyCronSecret(`Bearer ${SECRET.slice(0, -1)}`, SECRET)).toBe(false);
  });

  it('rejects a missing, empty or malformed header', () => {
    expect(verifyCronSecret(undefined, SECRET)).toBe(false);
    expect(verifyCronSecret('', SECRET)).toBe(false);
    expect(verifyCronSecret('Bearer', SECRET)).toBe(false);
    expect(verifyCronSecret(SECRET, SECRET)).toBe(false);
    expect(verifyCronSecret(`Basic ${SECRET}`, SECRET)).toBe(false);
    expect(verifyCronSecret(`Bearer ${SECRET} extra`, SECRET)).toBe(false);
  });

  it('refuses everything when no secret is configured, including an empty presented one', () => {
    // A server that never set CRON_SECRET must not be one where an empty token opens the endpoint.
    expect(verifyCronSecret('Bearer anything', '')).toBe(false);
    expect(verifyCronSecret('Bearer ', '')).toBe(false);
  });
});
