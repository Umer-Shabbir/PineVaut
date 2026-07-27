// CSRF protection for the admin-only Drive linking flow (ARCHITECTURE.md §5 "Resource OAuth").
//
// Google's consent leg leaves our app entirely and comes back as a plain browser navigation, so
// the `state` parameter is the only thing tying the return leg to the request that started it.
// This mints a short-lived, HMAC-signed token carrying who started the link and whose Drive it is
// for, and verifies it on the way back — nothing in it is secret, and nothing in it is trusted
// until the signature checks out.
//
// The signing key is derived from BETTER_AUTH_SECRET rather than adding another env var, with a
// purpose label so it can never collide with a session signature (standard key separation).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '@/lib/config';

const STATE_TTL_MS = 10 * 60 * 1000; // Long enough for two people to complete Google's screen.

const signingKey = createHmac('sha256', config.betterAuth.secret)
  .update('pinevault:account-link-state')
  .digest();

export interface LinkState {
  /** The admin who started the link — the return leg must be the same session. */
  adminUserId: string;
  /** The household member whose Drive is joining the pool (`google_accounts.owner_user_id`). */
  ownerUserId: string;
  /**
   * Set only when this consent is renewing an existing pooled Drive rather than adding a new one
   * (ARCHITECTURE.md §5 "Renewing a lapsed account"). Its presence is what makes the return leg update
   * a row instead of inserting one, so it has to be signed alongside everything else — an attacker who
   * could add it to someone else's state would be redirecting a fresh grant onto an existing account.
   */
  renewAccountId?: string;
  expiresAt: number;
}

export type LinkStateResult =
  | { ok: true; state: LinkState }
  | { ok: false; reason: 'expired' | 'invalid' };

function sign(payload: string): string {
  return createHmac('sha256', signingKey).update(payload).digest('base64url');
}

export function signLinkState(input: Omit<LinkState, 'expiresAt'>): string {
  const state: LinkState = { ...input, expiresAt: Date.now() + STATE_TTL_MS };
  const payload = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifyLinkState(token: string): LinkStateResult {
  const separator = token.lastIndexOf('.');
  if (separator <= 0) return { ok: false, reason: 'invalid' };

  const payload = token.slice(0, separator);
  const provided = Buffer.from(token.slice(separator + 1), 'base64url');
  const expected = Buffer.from(sign(payload), 'base64url');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: 'invalid' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (!isLinkState(parsed)) return { ok: false, reason: 'invalid' };
  if (parsed.expiresAt <= Date.now()) return { ok: false, reason: 'expired' };
  return { ok: true, state: parsed };
}

function isLinkState(value: unknown): value is LinkState {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  // `renewAccountId` is optional, but a present-and-malformed one is rejected rather than ignored:
  // silently dropping it would turn a renewal into a new link and try to insert a duplicate Drive.
  const renewAccountId = candidate.renewAccountId;
  if (renewAccountId !== undefined && (typeof renewAccountId !== 'string' || renewAccountId.length === 0)) {
    return false;
  }

  return (
    typeof candidate.adminUserId === 'string' &&
    candidate.adminUserId.length > 0 &&
    typeof candidate.ownerUserId === 'string' &&
    candidate.ownerUserId.length > 0 &&
    typeof candidate.expiresAt === 'number' &&
    Number.isFinite(candidate.expiresAt)
  );
}
