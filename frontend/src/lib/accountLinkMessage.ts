// Reads the result the Google OAuth pop-up posts back when a Drive link finishes
// (Architecture.md §5, backend/src/lib/oauthBridge.ts).
//
// This is a trust boundary: `window.addEventListener('message', ...)` hears from *any* page that
// has a handle on this window, so nothing here may be believed until both the origin and the shape
// check out. Kept out of the page component so it can be tested directly.
import { ACCOUNT_LINK_MESSAGE_SOURCE } from '@/api/accounts';
import type { AccountLinkOutcome } from '@/types/accounts';

const OUTCOMES = new Set<string>([
  'success',
  'declined',
  'already_linked',
  'wrong_account',
  'no_offline_access',
  'unreadable_quota',
  'expired',
  'error',
] satisfies AccountLinkOutcome[]);

export interface AccountLinkResult {
  outcome: AccountLinkOutcome;
  /** Present only on success, and only ever used to look the account up over the API. */
  accountId: string | null;
}

/** The fields of a MessageEvent this needs — structural, so it can be exercised without a real one. */
export interface IncomingMessage {
  origin: string;
  data: unknown;
}

/**
 * Returns the result, or null if this message isn't one of ours and should be ignored.
 *
 * An outcome we don't recognise is reported as `error` rather than ignored: it came from the right
 * origin bearing the right tag, so something did happen — treating it as silence would leave the
 * wizard waiting forever.
 */
export function readAccountLinkMessage(
  message: IncomingMessage,
  expectedOrigin: string,
): AccountLinkResult | null {
  if (message.origin !== expectedOrigin) return null;
  if (typeof message.data !== 'object' || message.data === null) return null;

  const payload = message.data as { source?: unknown; outcome?: unknown; accountId?: unknown };
  if (payload.source !== ACCOUNT_LINK_MESSAGE_SOURCE) return null;
  if (typeof payload.outcome !== 'string') return null;

  const outcome = (OUTCOMES.has(payload.outcome) ? payload.outcome : 'error') as AccountLinkOutcome;
  return {
    outcome,
    accountId: outcome === 'success' && typeof payload.accountId === 'string' ? payload.accountId : null,
  };
}
