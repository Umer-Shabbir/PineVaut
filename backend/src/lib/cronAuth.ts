// Authenticating the one caller that has no session: the external cron pinger (ARCHITECTURE.md §9).
// Its own module rather than private to src/routes/cron.ts so the comparison can be tested directly —
// it is the whole of the protection on that endpoint (AGENTS.md §12 "test the risky parts").
import { createHash, timingSafeEqual } from 'node:crypto';

function bearerValue(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value, ...rest] = header.trim().split(/\s+/);
  // Exactly two parts: "Bearer <secret>". Anything else is malformed, not a near miss to be forgiven.
  if (rest.length > 0) return null;
  return scheme?.toLowerCase() === 'bearer' && value ? value : null;
}

/**
 * Whether an `Authorization: Bearer …` header carries the configured cron secret.
 *
 * Both sides are hashed to a fixed 32 bytes before comparison: `timingSafeEqual` throws on
 * differently-sized buffers, and hashing first is the standard way to make it usable on arbitrary
 * strings without leaking the secret's length through either an exception or a fast path. Nothing
 * homemade is happening here (AGENTS.md §2 #9) — it is SHA-256 and a constant-time compare.
 */
export function verifyCronSecret(authorizationHeader: string | undefined, expected: string): boolean {
  const presented = bearerValue(authorizationHeader);
  if (!presented || expected.length === 0) return false;

  return timingSafeEqual(
    createHash('sha256').update(presented).digest(),
    createHash('sha256').update(expected).digest(),
  );
}
