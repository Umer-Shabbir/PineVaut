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
 */
export const UPLOAD_EXPIRY_MS = 24 * 60 * 60 * 1000;

export const uploadStore = new FileStore({
  directory: uploadStoreDirectory,
  expirationPeriodInMilliseconds: UPLOAD_EXPIRY_MS,
});
