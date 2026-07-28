// The landing pad for in-progress resumable uploads (ARCHITECTURE.md §9). One shared instance,
// because the tus endpoint (src/routes/upload.ts) writes into it and the job runner
// (src/jobs/uploadProcessor.ts) reads finished uploads back out of it — and importing one from the
// other would tie a route handler and a queue processor together for no reason.
//
// What lands here is plaintext, briefly. That is unavoidable in Model 2 (ARCHITECTURE.md §6: the
// backend holds keys and does the encrypting) and it is the reason the processor deletes the file
// the moment the chunks are committed, success or failure.
import path from 'node:path';
import { FileStore } from '@tus/file-store';
import { config } from '@/lib/config';

export const uploadStoreDirectory = path.resolve(process.cwd(), config.tusUploadDir);

/**
 * How long an unfinished transfer is kept before the housekeeping sweep gives up on it
 * (ARCHITECTURE.md §8 "Expiring abandoned reservations"). A chosen default, not a documented one.
 *
 * The whole point of resumable uploads is surviving a bad connection, so this has to be generous
 * enough that someone can close their laptop and finish tomorrow — while still bounded, because
 * until it expires the reservation keeps counting against that member's allowance. A day is the
 * compromise: long enough not to punish the case tus exists for, short enough that an abandoned
 * upload doesn't quietly hold someone's quota for a week.
 *
 * Setting this is also what enables the store's `expiration` extension, so `deleteExpired()` has
 * something to compare against — with it unset, that call is a no-op.
 *
 * **The default, not the setting.** It is admin-tunable now (`src/services/settings.ts`
 * `uploadExpiryMs`); the store is constructed with this value and {@link applyUploadExpiry} moves it
 * before each sweep. The constructor argument still matters: it is what turns the extension on at all.
 */
export const UPLOAD_EXPIRY_MS = 24 * 60 * 60 * 1000;

export const uploadStore = new FileStore({
  directory: uploadStoreDirectory,
  expirationPeriodInMilliseconds: UPLOAD_EXPIRY_MS,
});

/**
 * Points the store's own expiry at the configured value before `deleteExpired()` consults it.
 *
 * `expirationPeriodInMilliseconds` is a plain public field on `FileStore` (checked against the
 * installed `@tus/file-store@2.1.0` type declaration, not assumed — AGENTS.md §11), and the sweep is
 * the only thing that reads it. Assigning before the call is therefore enough, and avoids rebuilding
 * the datastore that both the tus route and the job runner hold a reference to.
 */
export function applyUploadExpiry(ms: number): void {
  uploadStore.expirationPeriodInMilliseconds = ms;
}
