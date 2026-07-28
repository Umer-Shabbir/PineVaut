// The "queues uploads" half of offline support (Architecture.md §2).
//
// **Why this is not Workbox Background Sync.** Architecture.md §2 said "background-sync uploads ... via
// Workbox", and that turns out to be the wrong tool for this app's uploads, which is reconciled in that
// doc rather than left to disagree with the code. Workbox's Background Sync replays *individual failed
// requests*. A PineVault upload is a tus session: a `POST` that creates the upload, then a series of
// `PATCH`es carrying bytes (src/api/upload.ts). Replaying one failed `PATCH` later, out of sequence and
// without the file, cannot resume anything — and the request body is a stream that the sync queue has no
// way to store. So the queue holds the *file and its destination* and starts a genuine tus upload on
// reconnect, which is also what makes the transfer resumable once it is running.
//
// This module is deliberately free of IndexedDB and of the upload client: it is the ordering, draining
// and retry rules, and nothing else. That keeps the part where the bugs would live testable without a
// browser (src/lib/indexedDbUploadStore.ts is the adapter, exercised in one).

/** One upload waiting for a connection. `file` is the real thing — the bytes have to survive the wait. */
export interface QueuedUpload {
  id: string;
  file: File;
  spaceId: string;
  parentId: string | null;
  /** Which member queued it. A queue entry is never drained under a different session. */
  ownerUserId: string;
  queuedAt: number;
  /** Failed attempts so far. Used only to give up, never to delay. */
  attempts: number;
}

/** What the queue needs from storage. Implemented over IndexedDB in the browser, in memory in tests. */
export interface UploadQueueStore {
  all(): Promise<QueuedUpload[]>;
  put(entry: QueuedUpload): Promise<void>;
  remove(id: string): Promise<void>;
  /** Empties the whole store. Used by sign-out — see {@link forgetQueuedUploads}. */
  clear(): Promise<void>;
}

/**
 * Drops every queued upload, whoever queued it. Called on sign-out.
 *
 * This exists because a queued entry is the heaviest thing this app keeps on disk: a real `File`, so the
 * member's **plaintext bytes**, plus its name and the space and folder it was headed for. ARCHITECTURE.md
 * §2 promises cached member data is "cleared on sign-out — including when the sign-out request itself
 * fails, because 'their file names stop being readable on this device' is the half of that promise which
 * needs no network". That promise was kept for `localStorage` and silently not kept here, so on the shared
 * household browser the §2 scenario played out exactly as written: member A signs out, member B signs in,
 * and A's queued files are still sitting there — with a far larger quota than `localStorage` ever had.
 *
 * Unscoped, like `forgetEverything`, and for the same reason: sign-out is precisely when we may not know
 * whose data is lying around (an expired session, a member removed while signed in). Losing a queued
 * upload is a cost — it has to be re-picked after signing back in — but it is the right side of
 * AGENTS.md §12 "fail safe", because the alternative is one member's file bytes surviving into another
 * member's session.
 */
export async function forgetQueuedUploads(store: UploadQueueStore): Promise<void> {
  await store.clear();
}

/**
 * Attempts before an entry is abandoned. A queued upload that keeps failing is usually failing for a
 * reason a retry cannot fix — over allowance, a file the server refuses — and retrying it forever would
 * mean the queue never empties and the member is never told.
 */
export const MAX_ATTEMPTS = 3;

export type DrainOutcome =
  /** Uploaded, and gone from the queue. */
  | { id: string; result: 'sent' }
  /** Failed but will be tried again on the next reconnect. */
  | { id: string; result: 'retry'; attempts: number; message: string }
  /** Failed once too often; dropped from the queue so the member can be told. */
  | { id: string; result: 'abandoned'; message: string };

export interface DrainReport {
  outcomes: DrainOutcome[];
  /** Entries still queued afterwards. */
  remaining: number;
}

/** Everything one member has waiting, oldest first — the order they chose the files in. */
export async function queuedFor(store: UploadQueueStore, ownerUserId: string): Promise<QueuedUpload[]> {
  const all = await store.all();
  return all.filter((entry) => entry.ownerUserId === ownerUserId).sort((a, b) => a.queuedAt - b.queuedAt);
}

export interface EnqueueInput {
  id: string;
  file: File;
  spaceId: string;
  parentId: string | null;
  ownerUserId: string;
  queuedAt: number;
}

export async function enqueue(store: UploadQueueStore, input: EnqueueInput): Promise<QueuedUpload> {
  const entry: QueuedUpload = { ...input, attempts: 0 };
  await store.put(entry);
  return entry;
}

/** Called when the member cancels one from the tray rather than waiting for it. */
export async function forget(store: UploadQueueStore, id: string): Promise<void> {
  await store.remove(id);
}

/**
 * Sends everything the signed-in member has queued, one at a time.
 *
 * **Scoped to one member on purpose.** Entries belonging to anybody else are left untouched, not drained
 * and not deleted: a shared browser can hold a queue from a member who is no longer signed in, and
 * uploading their file under this session's credentials would file it in the wrong person's vault. Golden
 * rule §2 #4 has an equivalent on the way out.
 *
 * One at a time because these are large files on a household connection, and because the server's own
 * allowance check is sequential — firing five at once makes "which one was refused" arbitrary.
 */
export async function drain(
  store: UploadQueueStore,
  ownerUserId: string,
  send: (entry: QueuedUpload) => Promise<void>,
): Promise<DrainReport> {
  const outcomes: DrainOutcome[] = [];

  for (const entry of await queuedFor(store, ownerUserId)) {
    try {
      await send(entry);
      await store.remove(entry.id);
      outcomes.push({ id: entry.id, result: 'sent' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'This upload could not be sent.';
      const attempts = entry.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await store.remove(entry.id);
        outcomes.push({ id: entry.id, result: 'abandoned', message });
      } else {
        await store.put({ ...entry, attempts });
        outcomes.push({ id: entry.id, result: 'retry', attempts, message });
      }
    }
  }

  return { outcomes, remaining: (await store.all()).length };
}
