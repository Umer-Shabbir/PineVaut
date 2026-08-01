// Rotating the master key — the Google-token half only (ARCHITECTURE.md §6 "Rotating the master
// key", §9 "Secrets").
//
// File chunks no longer go through this at all: each member's file-encryption key is generated once at
// signup and never regenerated (decided with the user, 2026-08-01 — see `src/services/userKeys.ts`,
// `src/lib/chunkCrypto.ts`). What still can rotate is the *master* key that seals those per-member keys
// (and a pooled Drive's stored OAuth tokens) at rest — the keyring (`src/lib/keyring.ts`) still supports
// retiring one master key label for a new one, exactly as it always has:
//
//   1. Generate a new key, give it a new label, put the old key under its own label in
//      `MASTER_ENCRYPTION_KEYS_RETIRED`, set the new one as `MASTER_ENCRYPTION_KEY` with
//      `MASTER_ENCRYPTION_KEY_ID`, and restart. **Nothing is unreadable at this point.**
//   2. `token-rewrap` runs on the housekeeping ping and re-seals every stored secret still on a retired
//      key — pooled Drives' OAuth tokens and members' own data keys alike — onto the new one. Cheap: a
//      few short strings in Postgres, no Drive traffic.
//   3. When nothing is left on the old label, drop it from the environment.
import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { googleAccounts, users } from '@/db/schema';
import { resealSecret } from '@/lib/crypto';
import { ACTIVE_KEY_ID } from '@/lib/keyring';

export interface RotationStatus {
  activeKeyId: string;
  /** Stored Google tokens still on a retired key. Cheap to finish; always finishes first. */
  accountsOnOldKeys: number;
  /** Members' own data keys still sealed under a retired key. */
  userKeysOnOldKeys: number;
}

/**
 * Where the rotation has got to. Read by the admin Settings screen and by the rewrap job itself, which
 * uses these counts as its "am I done" test rather than tracking a cursor — the data is the progress
 * marker, which is what makes the job safe to interrupt at any point.
 */
export async function getRotationStatus(): Promise<RotationStatus> {
  // Tokens carry their label as a prefix rather than a column, so this is counted in SQL against the
  // stored string. `not like 'active.%'` rather than a scan-and-parse in JS: there is no index that
  // would help either way at this scale, and one round trip beats reading every token out of the
  // database to look at its first few characters.
  const [tokenRow] = await db
    .select({ count: sql<string>`count(*)` })
    .from(googleAccounts)
    .where(sql`${googleAccounts.refreshTokenEncrypted} not like ${ACTIVE_KEY_ID + '.%'}`);

  const [userKeyRow] = await db
    .select({ count: sql<string>`count(*)` })
    .from(users)
    .where(sql`${users.dataKeySealed} not like ${ACTIVE_KEY_ID + '.%'}`);

  return {
    activeKeyId: ACTIVE_KEY_ID,
    accountsOnOldKeys: Number(tokenRow?.count ?? 0),
    userKeysOnOldKeys: Number(userKeyRow?.count ?? 0),
  };
}

export interface RewrapReport {
  /** Google accounts whose tokens were moved onto the active key this pass. */
  tokensRewrapped: number;
  /** Members whose own data key was moved onto the active key this pass. */
  userKeysRewrapped: number;
}

/**
 * Re-seals the stored Google tokens under the active key.
 *
 * Both columns move together in one row update: the refresh token is the one that matters, but leaving
 * the cached access token behind on a retired key would keep that key required for no benefit, and
 * `resealSecret` is a no-op on anything already current so re-running costs nothing.
 *
 * A single account that can't be opened is skipped, not fatal. That happens when its key has already
 * been removed from the environment — a real mistake, but one that must not stop the *other* accounts
 * from being rotated, and one whose fix (put the label back) is in the log line.
 */
async function rewrapAccountTokens(): Promise<number> {
  const rows = await db
    .select({
      id: googleAccounts.id,
      refreshTokenEncrypted: googleAccounts.refreshTokenEncrypted,
      accessTokenEncrypted: googleAccounts.accessTokenEncrypted,
    })
    .from(googleAccounts)
    .where(sql`${googleAccounts.refreshTokenEncrypted} not like ${ACTIVE_KEY_ID + '.%'}`);

  let rewrapped = 0;
  for (const row of rows) {
    try {
      await db
        .update(googleAccounts)
        .set({
          refreshTokenEncrypted: resealSecret(row.refreshTokenEncrypted),
          accessTokenEncrypted: row.accessTokenEncrypted ? resealSecret(row.accessTokenEncrypted) : null,
        })
        .where(eq(googleAccounts.id, row.id));
      rewrapped += 1;
    } catch (err) {
      // Names neither the account nor anything from the token (AGENTS.md §2 #5).
      console.warn(
        'Could not re-seal one pooled Drive’s stored credentials:',
        err instanceof Error ? err.message : 'unknown error',
      );
    }
  }
  return rewrapped;
}

/**
 * Re-seals members' own data keys under the active key — the same move as {@link rewrapAccountTokens},
 * for the other secret this layer protects (`users.data_key_sealed`, `src/services/userKeys.ts`). This
 * never touches file content: only the sealed key itself moves onto the new master key, so no chunk is
 * read, re-encrypted or re-uploaded.
 */
async function rewrapUserKeys(): Promise<number> {
  const rows = await db
    .select({ id: users.id, dataKeySealed: users.dataKeySealed })
    .from(users)
    .where(sql`${users.dataKeySealed} not like ${ACTIVE_KEY_ID + '.%'}`);

  let rewrapped = 0;
  for (const row of rows) {
    try {
      await db.update(users).set({ dataKeySealed: resealSecret(row.dataKeySealed) }).where(eq(users.id, row.id));
      rewrapped += 1;
    } catch (err) {
      console.warn('Could not re-seal one member’s stored data key:', err instanceof Error ? err.message : 'unknown error');
    }
  }
  return rewrapped;
}

/** The `token-rewrap` housekeeping task's one pass — cheap enough to just do the whole thing every time. */
export async function rewrapSecrets(): Promise<RewrapReport> {
  const tokensRewrapped = await rewrapAccountTokens();
  const userKeysRewrapped = await rewrapUserKeys();
  return { tokensRewrapped, userKeysRewrapped };
}
