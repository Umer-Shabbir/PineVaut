// Every upload this browser has not finished with — the "queues uploads" half of offline support
// (Architecture.md §2), and since 2026-07-29 the reason a **page reload no longer cancels an upload**.
//
// *It began as the offline queue alone, and the name is kept because the docs reference the path.* What
// changed is which uploads belong here. An upload used to live entirely in React state and in one
// `Map<string, File>` held in a ref, which meant a refresh — a mis-clicked reload, a crash, a navigation
// away and back — destroyed the transfer and left the reservation on the server to be swept a day later.
// The bytes were already sitting in IndexedDB for the offline case; the file simply refused to hold them
// for any other reason. Now an entry is written for **every** unfinished upload and carries the phase it
// is in ({@link UploadPhase}), so a reload can put the tray back and either resume the transfer, keep
// following the server's side of it, or say plainly that it failed.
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

/**
 * Where an unfinished upload has got to, which is what decides what a reload should do with it.
 *
 * Four states rather than a boolean, because the three ways an upload can be unfinished need three
 * different things done about them, and getting that wrong is worse than not persisting at all — sending
 * a file the server already has would store it twice.
 *
 *   `offline`      chosen with no connection. Waits for one; {@link drain} is what sends it.
 *   `sending`      a transfer that was actually running. A reload resumes it from the offset the server
 *                  already has (tus keeps the upload URL, `api/upload.ts`), not from zero.
 *   `handed-over`  the bytes are all in and the server is chunking and replicating them. A reload has
 *                  nothing to send and only has to follow `jobId` again.
 *   `failed`       it ended badly. Kept so a reload still says so — this product has no email, so the
 *                  tray is the only place anybody finds out — and so Retry still has the bytes.
 */
export type UploadPhase = 'offline' | 'sending' | 'handed-over' | 'failed';

/** One unfinished upload. `file` is the real thing — the bytes have to survive the wait. */
export interface QueuedUpload {
  id: string;
  file: File;
  spaceId: string;
  parentId: string | null;
  /** Which member queued it. An entry is never drained or resumed under a different session. */
  ownerUserId: string;
  queuedAt: number;
  /** Failed attempts so far. Used only to give up, never to delay. */
  attempts: number;
  phase: UploadPhase;
  /**
   * What the tray row is labelled — the **path** for a folder upload (`Holiday/2024/IMG_0431.jpg`), which
   * `file.name` cannot give back, and which is the only thing telling forty photos apart (Screens.md
   * Screen 6).
   */
  name: string;
  /**
   * The file's real length, recorded rather than read from `file.size` — which goes to zero once the bytes
   * are given back at hand-over ({@link QueuedUpload.bytesHeld}), and a tray row reading "0 B" for a file
   * the server is busy storing would be the view lying about the one figure it is showing.
   */
  sizeBytes: number;
  /** Re-sent verbatim on a resume, because it is part of tus's fingerprint (`api/upload.ts`). */
  onConflict: 'reject' | 'replace' | 'keepBoth';
  /** Set at hand-over: the job whose progress the tray follows from then on. */
  jobId?: string;
  /** Set with `failed`: the sentence the row shows after a reload. */
  errorMessage?: string;
  /**
   * Whether `file` still holds the real bytes. False once the server has them all, at which point they are
   * replaced with an empty placeholder.
   *
   * This is the one place this feature spends a member's disk, and Architecture.md §2 is unusually
   * insistent about that: an entry here is "the heaviest thing this app puts on disk: a real `File`, meaning
   * the member's **plaintext** bytes". Holding a copy for the length of a transfer is what buys a reload
   * that resumes instead of restarting. Holding it for the length of the *server's* work buys nothing — a
   * resume has nothing left to send — so it is given back at hand-over, and the cost is bounded by the
   * transfer rather than by however long the household's pool takes to replicate.
   *
   * Absent means true, so an entry written before this existed reads as holding its bytes, which it does.
   */
  bytesHeld?: boolean;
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

/**
 * Fills in what an entry written before phases existed did not have.
 *
 * Read rather than migrated: this is one browser's own IndexedDB, so there is no schema to move and no
 * second reader to keep in step. An entry with no phase was, by definition, one waiting for a connection —
 * that was the only reason anything was ever written here.
 */
function normalise(entry: QueuedUpload): QueuedUpload {
  return {
    ...entry,
    phase: entry.phase ?? 'offline',
    name: entry.name ?? entry.file.name,
    sizeBytes: entry.sizeBytes ?? entry.file.size,
    onConflict: entry.onConflict ?? 'reject',
    bytesHeld: entry.bytesHeld ?? true,
  };
}

function forMember(entries: QueuedUpload[], ownerUserId: string): QueuedUpload[] {
  return entries
    .filter((entry) => entry.ownerUserId === ownerUserId)
    .map(normalise)
    .sort((a, b) => a.queuedAt - b.queuedAt);
}

/**
 * Everything one member has **waiting for a connection**, oldest first — the order they chose the files in.
 * This is {@link drain}'s source, so it is deliberately only the `offline` phase: a transfer that is
 * already running, or whose bytes the server already holds, must not be sent a second time.
 */
export async function queuedFor(store: UploadQueueStore, ownerUserId: string): Promise<QueuedUpload[]> {
  return forMember(await store.all(), ownerUserId).filter((entry) => entry.phase === 'offline');
}

/**
 * Everything one member has unfinished, in any phase — what a reload rebuilds the tray from.
 *
 * Scoped to the member for the reason {@link drain} is: a household browser can hold entries belonging to
 * whoever was signed in before, and putting their files back in *this* session's tray would both show one
 * member another's file names and, on resume, file the bytes in the wrong person's vault.
 */
export async function heldFor(store: UploadQueueStore, ownerUserId: string): Promise<QueuedUpload[]> {
  return forMember(await store.all(), ownerUserId);
}

export interface EnqueueInput {
  id: string;
  file: File;
  spaceId: string;
  parentId: string | null;
  ownerUserId: string;
  queuedAt: number;
  /** Omitted means `offline` — the phase this store originally existed for. */
  phase?: UploadPhase;
  /** Omitted means the file's own name; a folder upload passes its path. */
  name?: string;
  onConflict?: 'reject' | 'replace' | 'keepBoth';
}

export async function enqueue(store: UploadQueueStore, input: EnqueueInput): Promise<QueuedUpload> {
  const entry: QueuedUpload = {
    ...input,
    attempts: 0,
    phase: input.phase ?? 'offline',
    name: input.name ?? input.file.name,
    sizeBytes: input.file.size,
    onConflict: input.onConflict ?? 'reject',
    bytesHeld: true,
  };
  await store.put(entry);
  return entry;
}

/**
 * Moves an entry to another phase, in place.
 *
 * A no-op when the entry has already gone, which is the ordinary race rather than an error: the member can
 * cancel a row while the transfer it belongs to is still settling, and re-creating the entry to record
 * that it advanced would resurrect an upload they just stopped.
 */
export async function mark(
  store: UploadQueueStore,
  id: string,
  changes: Partial<Pick<QueuedUpload, 'phase' | 'jobId' | 'errorMessage' | 'onConflict'>>,
): Promise<void> {
  const existing = (await store.all()).find((entry) => entry.id === id);
  if (!existing) return;
  await store.put({ ...normalise(existing), ...changes });
}

/**
 * Records that the server now has every byte, and gives the local copy back.
 *
 * The placeholder keeps the entry's shape — name, size and destination all still read correctly for the
 * tray — while the bytes themselves stop occupying the member's disk. See {@link QueuedUpload.bytesHeld}.
 */
export async function releaseBytes(store: UploadQueueStore, id: string, jobId?: string): Promise<void> {
  const found = (await store.all()).find((entry) => entry.id === id);
  if (!found) return;
  const existing = normalise(found);
  await store.put({
    ...existing,
    phase: 'handed-over',
    jobId,
    bytesHeld: false,
    file: new File([], existing.name, { type: existing.file.type }),
  });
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
