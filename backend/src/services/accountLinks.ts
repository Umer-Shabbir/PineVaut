// Adding a Google Drive to the pool — the resource-OAuth token broker (ARCHITECTURE.md §5,
// DESIGN.md §4.2). Admin-only, always: there is no member-facing path into this file
// (AGENTS.md §2 #11).
//
// Shape of the flow, in two halves:
//   startAccountLink   → mints a signed state and returns Google's consent URL. The admin's
//                        browser opens it in a popup; the Drive's owner completes it at Google.
//   completeAccountLink → the return leg. Verifies the state against the same admin session,
//                        exchanges the code, reads the Drive's size, and stores the tokens
//                        encrypted in `google_accounts`.
//
// The refresh token never leaves this process and is never returned to a caller (AGENTS.md §2 #3);
// callers get an account id at most. Every failure is reported as one of the LinkOutcome codes
// below rather than an exception, because the return leg has to render an outcome page for the
// admin either way — a stack trace in a popup is not an answer.
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { googleAccounts, users } from '@/db/schema';
import { config } from '@/lib/config';
import { SealedSecretUnreadableError, openSecret, sealSecret } from '@/lib/crypto';
import { NotConfiguredError, NotFoundError } from '@/lib/errors';
import { signLinkState, verifyLinkState } from '@/lib/oauthState';
import {
  DRIVE_SCOPES,
  buildConsentUrl,
  checkGrant,
  exchangeConsentCode,
  readDriveSnapshot,
  revokeGrant,
} from '@/drive/client';
import type { GrantHealth, GrantedTokens } from '@/drive/client';

/**
 * What the admin is told happened. Screens.md Screen 11 asks for the plausible causes to be named
 * separately; these are the ones actually distinguishable from what Google returns:
 *   declined          — consent was refused, or the Drive permission was unticked on the screen.
 *   already_linked    — that Google account is in the pool already (the usual "wrong account" slip).
 *   wrong_account     — a *renewal* was completed as a different Google account than the one being
 *                       renewed. ARCHITECTURE.md §5 notes that "wrong Google account" isn't detectable
 *                       when adding a Drive, because nothing records which address to expect. Renewing
 *                       is the case where it is: the row names the address, so a mismatch is a fact
 *                       rather than a guess.
 *   no_offline_access — consent succeeded but Google issued no refresh token, so we can't keep working.
 *   unreadable_quota  — Google reports no storage limit for this Drive, so it can't contribute capacity.
 *   expired           — the link took longer than the state token's lifetime.
 *   error             — anything else, including Google being unreachable.
 */
export type LinkFailure =
  | 'declined'
  | 'already_linked'
  | 'wrong_account'
  | 'no_offline_access'
  | 'unreadable_quota'
  | 'expired'
  | 'error';

/**
 * `renewed` distinguishes the two successful shapes of the same consent leg, and it is here rather than
 * inferred by the caller because only the service knows: the return leg branches on the signed state's
 * `renewAccountId`, and an admin cannot tell an add from a renewal afterwards without guessing from
 * timestamps. The admin audit log needs the difference (`src/services/audit.ts`) — "linked a Drive" and
 * "renewed a Drive's permission" are not the same entry.
 */
export type LinkOutcome = { outcome: 'success'; accountId: string; renewed: boolean } | { outcome: LinkFailure };

export interface StartedLink {
  authUrl: string;
  /** Origin the popup's result message will arrive from, so the frontend can verify it. */
  callbackOrigin: string;
}

export interface CallbackParams {
  code?: string;
  state?: string;
  /** Google's own error parameter — present when the owner declined at the consent screen. */
  error?: string;
}

export async function startAccountLink(adminUserId: string, ownerUserId: string): Promise<StartedLink> {
  if (!config.google.configured) {
    throw new NotConfiguredError(
      "Google sign-in isn't set up on this server yet — GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET need to be configured.",
    );
  }

  // The owner must be a real household member: `google_accounts.owner_user_id` is an FK to
  // `users`, and a link is meaningless without someone to attribute the Drive to.
  const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.id, ownerUserId)).limit(1);
  if (!owner) throw new NotFoundError('That household member no longer exists.');

  const state = signLinkState({ adminUserId, ownerUserId });
  return { authUrl: buildConsentUrl(state), callbackOrigin: config.google.callbackOrigin };
}

/**
 * Starts re-consent for a Drive already in the pool (`POST /api/accounts/:id/renew`, Screens.md
 * Screen 10 "Renew permission"). Mechanically the same consent leg as {@link startAccountLink} — the
 * differences are that the state names the account being renewed, so the return leg updates that row
 * instead of inserting one, and that Google is given a `login_hint` so the owner isn't offered a
 * chooser full of accounts, only the one that needs renewing.
 *
 * Deliberately allowed for an account in *any* status, not just `revoked`: a grant can stop working
 * before the scheduled check has noticed (ARCHITECTURE.md §8 `token-check`), and refusing to renew an
 * account the app still believes is fine would leave the admin with nothing to do about it.
 */
export async function startAccountRenewal(adminUserId: string, accountId: string): Promise<StartedLink> {
  if (!config.google.configured) {
    throw new NotConfiguredError(
      "Google sign-in isn't set up on this server yet — GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET need to be configured.",
    );
  }

  const [account] = await db
    .select({
      id: googleAccounts.id,
      googleEmail: googleAccounts.googleEmail,
      ownerUserId: googleAccounts.ownerUserId,
    })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, accountId))
    .limit(1);
  if (!account) throw new NotFoundError('That pooled Drive no longer exists.');

  const state = signLinkState({
    adminUserId,
    ownerUserId: account.ownerUserId,
    renewAccountId: account.id,
  });
  return {
    authUrl: buildConsentUrl(state, account.googleEmail),
    callbackOrigin: config.google.callbackOrigin,
  };
}

/**
 * The return leg of a renewal: replaces the stored grant on an existing row rather than adding one.
 *
 * The check that matters is the address. Google's screen lets the owner sign in as anybody, so a
 * renewal can come back as the wrong account — and writing that grant onto this row would leave the
 * pool pointing a member's Drive at someone else's storage, with the capacity figures to match. So the
 * address is compared before anything is written, and a mismatch has its grant revoked rather than
 * stored (AGENTS.md §12 "fail safe").
 */
async function completeAccountRenewal(accountId: string, tokens: GrantedTokens): Promise<LinkOutcome> {
  const refreshToken = tokens.refreshToken;
  if (!refreshToken) return { outcome: 'no_offline_access' };

  const [account] = await db
    .select({ id: googleAccounts.id, googleEmail: googleAccounts.googleEmail, status: googleAccounts.status })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, accountId))
    .limit(1);
  if (!account) {
    // Removed from the pool while the owner was at Google's screen. The grant is unused either way.
    await revokeGrant(refreshToken);
    return { outcome: 'error' };
  }

  const snapshot = await readDriveSnapshot({ accessToken: tokens.accessToken, refreshToken });

  if (snapshot.googleEmail.toLowerCase() !== account.googleEmail.toLowerCase()) {
    await revokeGrant(refreshToken);
    return { outcome: 'wrong_account' };
  }
  if (snapshot.totalBytes === null) {
    await revokeGrant(refreshToken);
    return { outcome: 'unreadable_quota' };
  }

  // Capacity is re-read at the same time: a renewal is the one moment we are certainly talking to this
  // Drive, and the owner may have bought or given up storage since it joined.
  //
  // **Both** figures, not just the limit. `chooseTargets` (src/services/storage.ts) ranks candidates by
  // `total_bytes - used_bytes`, so writing a fresh limit next to a `used_bytes` last measured when the
  // account joined produces a free-space number that is wrong by however much the owner's own Drive has
  // grown since. Updating one of a pair that is only meaningful as a pair is worse than updating
  // neither, because the result looks freshly measured.
  //
  // `status` moves to `active` only from a status that is *about the grant*. A Drive mid-evacuation is
  // `leaving` (ARCHITECTURE.md §4), and that marker is what stops `chooseTargets` sending new copies to
  // a disk being emptied — clearing it here would hand the evacuation more work to undo with every
  // upload that happened to pick it, and the departure would never converge. Renewing a `leaving`
  // Drive's grant is legitimate (the evacuation needs to read through it), so the tokens are still
  // written; it just doesn't get promoted back into the allocator's candidate pool.
  await db
    .update(googleAccounts)
    .set({
      refreshTokenEncrypted: sealSecret(refreshToken),
      accessTokenEncrypted: tokens.accessToken ? sealSecret(tokens.accessToken) : null,
      tokenExpiresAt: tokens.accessTokenExpiresAt,
      totalBytes: snapshot.totalBytes,
      usedBytes: snapshot.usedBytes,
      // A renewal starts a *new* grant, and that is the fact the consent-screen heuristic is built on
      // (`grant_started_at`, migration `0011`): a Drive renewed on Monday whose access dies on the following
      // Monday is the signature of a consent screen still in Testing, and measuring from `linked_at` would
      // hide it behind however long the Drive had been in the pool. The lapse marker is cleared for the same
      // reason — the previous grant's lifetime has already been recorded.
      grantStartedAt: new Date(),
      grantLapsedAt: null,
      ...(account.status === 'leaving' ? {} : { status: 'active' as const }),
    })
    .where(eq(googleAccounts.id, account.id));

  return { outcome: 'success', accountId: account.id, renewed: true };
}

export async function completeAccountLink(adminUserId: string, params: CallbackParams): Promise<LinkOutcome> {
  if (params.error) {
    return { outcome: params.error === 'access_denied' ? 'declined' : 'error' };
  }
  if (!params.state || !params.code) return { outcome: 'error' };

  const verified = verifyLinkState(params.state);
  if (!verified.ok) return { outcome: verified.reason === 'expired' ? 'expired' : 'error' };
  // The return leg must belong to the session that started it — a state token replayed into
  // another admin's browser gets nothing (AGENTS.md §2 #4 applied to the OAuth leg).
  if (verified.state.adminUserId !== adminUserId) return { outcome: 'error' };

  const tokens = await exchangeConsentCode(params.code);
  if (!tokens.refreshToken) return { outcome: 'no_offline_access' };

  // Google's consent screen lets the owner untick individual permissions. Without Drive access the
  // grant is useless to us, so treat a partial grant as a decline rather than storing a token that
  // can't do anything.
  if (!tokens.grantedScopes.includes(DRIVE_SCOPES[0])) {
    await revokeGrant(tokens.refreshToken);
    return { outcome: 'declined' };
  }

  // Everything above is common to both kinds of consent: a decline is a decline, and a grant with no
  // offline access is useless whether it was meant to add a Drive or restore one. What differs is what
  // happens to the tokens, so the split is here.
  if (verified.state.renewAccountId) {
    return completeAccountRenewal(verified.state.renewAccountId, tokens);
  }

  const snapshot = await readDriveSnapshot({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
  if (snapshot.totalBytes === null) {
    await revokeGrant(tokens.refreshToken);
    return { outcome: 'unreadable_quota' };
  }

  const [alreadyPooled] = await db
    .select({ id: googleAccounts.id })
    .from(googleAccounts)
    .where(eq(googleAccounts.googleEmail, snapshot.googleEmail))
    .limit(1);
  if (alreadyPooled) {
    await revokeGrant(tokens.refreshToken);
    return { outcome: 'already_linked' };
  }

  try {
    const [linked] = await db
      .insert(googleAccounts)
      .values({
        ownerUserId: verified.state.ownerUserId,
        googleEmail: snapshot.googleEmail,
        refreshTokenEncrypted: sealSecret(tokens.refreshToken),
        accessTokenEncrypted: tokens.accessToken ? sealSecret(tokens.accessToken) : null,
        tokenExpiresAt: tokens.accessTokenExpiresAt,
        totalBytes: snapshot.totalBytes,
        usedBytes: snapshot.usedBytes,
        status: 'active',
      })
      .returning({ id: googleAccounts.id });
    return { outcome: 'success', accountId: linked.id, renewed: false };
  } catch (err) {
    // Either the same Drive raced its way in between the check above and here (unique index on
    // google_email), or the owner was removed mid-flow (FK). Both mean the grant is unused.
    await revokeGrant(tokens.refreshToken);
    if (isUniqueViolation(err)) return { outcome: 'already_linked' };
    throw err;
  }
}

/**
 * Hands the grant back to Google when an account leaves the pool. Lives here rather than in
 * src/services/accounts.ts for the reason stated at the top of this file: the stored refresh token is
 * opened in exactly one module, and that module is this one.
 *
 * Best-effort on purpose. The row is going either way, and an account whose token Google has already
 * invalidated (the lapsed-permission case that prompts most removals) cannot be revoked twice. What
 * must not happen is the row surviving *because* Google was unreachable — that would leave a usable
 * refresh token in the database with no way for the admin to get rid of it.
 */
export async function revokeAccountGrant(accountId: string): Promise<void> {
  const [account] = await db
    .select({ refreshTokenEncrypted: googleAccounts.refreshTokenEncrypted })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, accountId))
    .limit(1);
  if (!account) return;

  try {
    await revokeGrant(openSecret(account.refreshTokenEncrypted));
  } catch {
    // Nothing from the error is safe to log here — it can carry the token (AGENTS.md §2 #5).
    console.warn('Could not revoke a departing Drive grant at Google; it will be dropped locally anyway.');
  }
}

export interface TokenCheckReport {
  checked: number;
  /** Accounts newly marked as needing re-consent — Screen 10's "permission expired". */
  lapsed: number;
  /** Accounts that had been marked lapsed and are working again. */
  restored: number;
  /** Accounts Google couldn't be asked about right now; deliberately left exactly as they were. */
  inconclusive: number;
}

/**
 * The scheduled token-expiry check (ARCHITECTURE.md §8, driven by the cron ping in §9). Without it an
 * admin only discovers a lapsed grant when an upload fails, which ARCHITECTURE.md §5's 7-day
 * refresh-token expiry in "Testing" publishing status makes a question of when, not if.
 *
 * Moves in both directions: a grant Google positively rejects becomes `revoked` (the frontend shows
 * that as "permission expired"), and one that starts working again — because the admin renewed it —
 * goes back to `active`. An inconclusive answer changes nothing at all, so a Google outage can't
 * flip the whole pool to "expired" (AGENTS.md §12 "fail safe").
 *
 * `error` accounts are left alone: that status means something other than the grant went wrong, and
 * this check has no opinion about it.
 */
export async function checkAccountGrants(): Promise<TokenCheckReport> {
  const accounts = await db
    .select({
      id: googleAccounts.id,
      status: googleAccounts.status,
      grantLapsedAt: googleAccounts.grantLapsedAt,
      refreshTokenEncrypted: googleAccounts.refreshTokenEncrypted,
    })
    .from(googleAccounts)
    .where(inArray(googleAccounts.status, ['active', 'revoked']));

  const report: TokenCheckReport = { checked: 0, lapsed: 0, restored: 0, inconclusive: 0 };

  for (const account of accounts) {
    report.checked += 1;

    let health: GrantHealth;
    try {
      health = await checkGrant(openSecret(account.refreshTokenEncrypted));
    } catch (err) {
      /**
       * **A token that will not decrypt is an answer, not the absence of one** (changed 2026-07-29).
       *
       * This used to count as `inconclusive` and leave the row exactly as it was, on the reasoning that a
       * local key problem "is not a statement about the grant". That reasoning was right about the cause
       * and wrong about what to do, and the consequence was the worst available: the Drive stayed
       * `active`, so `chooseTargets` kept picking it — it is usually the one with the most free space —
       * and **every** upload in the household failed, indefinitely, with a GCM error in the log. The one
       * job whose whole purpose is that a broken Drive "surfaces on the Accounts page instead of inside a
       * member's failed upload" (§8) was the job holding it open.
       *
       * A GCM tag either verifies or it does not, so unlike a Google outage there is nothing here that
       * a later pass could decide differently. It is reported as `revoked` — the same state, the same
       * pill and the same button as a grant Google has stopped honouring — because the remedy really is
       * identical: re-consent rewrites both tokens under the key that is current now. A fifth account
       * status would be a fifth way of saying "press Renew".
       *
       * The message is safe to log in full: `SealedSecretUnreadableError` names a key **label** and two
       * environment variables, never key material and never the token (golden rule §2 #5). Anything else
       * thrown here is not that, so it stays unlogged and inconclusive.
       */
      if (err instanceof SealedSecretUnreadableError) {
        console.warn(`Drive ${account.id} marked as needing re-consent. ${err.message}`);
        health = 'revoked';
      } else {
        console.warn('Could not read a stored Drive grant to check it; leaving its status unchanged.');
        report.inconclusive += 1;
        continue;
      }
    }

    if (health === 'unreachable') {
      report.inconclusive += 1;
      continue;
    }

    const shouldBe = health === 'ok' ? 'active' : 'revoked';
    if (account.status === shouldBe) continue;

    /**
     * **When a grant died is recorded, not just that it did** (`google_accounts.grant_lapsed_at`,
     * migration `0011`).
     *
     * This is the half of the consent-screen heuristic that only this job can supply. An OAuth consent
     * screen left in *Testing* publishing status expires every refresh token seven days after it is granted
     * (ARCHITECTURE.md §5), and §9 says outright that "nothing in the app can detect or compensate for it".
     * The app still cannot read Google's publishing status — but paired with `grant_started_at` this is the
     * one observable signature: grants dying roughly a week after they were obtained, on Drive after Drive.
     *
     * Only the **first** observation is kept — the `is null` guard — because the heuristic measures how long
     * a grant lasted, and overwriting this on every subsequent pass would turn a seven-day lifetime into
     * however long the admin took to press Renew.
     *
     * A grant coming back clears it, because a renewal starts a new grant and the old one's lifetime has
     * already been recorded or was never suspicious. Written here rather than only in
     * `completeAccountRenewal` so a Drive that starts working again on its own is treated the same way.
     */
    await db
      .update(googleAccounts)
      .set(
        shouldBe === 'revoked'
          ? { status: shouldBe, grantLapsedAt: account.grantLapsedAt ?? new Date() }
          : { status: shouldBe, grantLapsedAt: null },
      )
      .where(eq(googleAccounts.id, account.id));
    if (shouldBe === 'revoked') report.lapsed += 1;
    else report.restored += 1;
  }

  return report;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
}
