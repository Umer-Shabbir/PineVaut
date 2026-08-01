// A member's own file-encryption key (ARCHITECTURE.md §6 "Per-user data keys").
//
// One random 32-byte key per member, generated once at signup and never regenerated — keys do not
// rotate (decided with the user, 2026-08-01). Sealed under the master key in `users.data_key_sealed`
// (`src/lib/crypto.ts`), the same primitive that protects a pooled Drive's OAuth tokens, so a raw
// database leak alone is not a leak of file contents: the master key is still required to unseal any
// member's key. Everything that touches a member's files (upload, download, copy, the restore drill,
// the integrity scan) unseals it here and passes the raw key into `src/lib/chunkCrypto.ts` — never the
// sealed form, and the raw key never leaves this process's memory for the duration of one operation.
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { users } from '@/db/schema';
import { openSecret, sealSecret } from '@/lib/crypto';
import { NotFoundError } from '@/lib/errors';

const DATA_KEY_BYTES = 32;

/** A fresh, random per-member data key, sealed under the master key — what a new `users` row is given. */
export function generateSealedDataKey(): string {
  return sealSecret(randomBytes(DATA_KEY_BYTES).toString('base64'));
}

/**
 * Unseals one member's data key for the duration of one operation.
 *
 * Throws rather than returning null: every caller already knows the member exists (they resolved a
 * node, a job, or a session to get here), so a missing row or an unreadable key is a real fault, not a
 * normal "not found" a route should turn into a quiet 404.
 */
export async function dataKeyFor(userId: string): Promise<Buffer> {
  const [row] = await db.select({ dataKeySealed: users.dataKeySealed }).from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw new NotFoundError('That member no longer exists.');
  return Buffer.from(openSecret(row.dataKeySealed), 'base64');
}
