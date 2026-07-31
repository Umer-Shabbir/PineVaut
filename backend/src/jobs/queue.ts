// pg-boss bootstrap — the queue behind golden rule §2 #7 ("heavy work goes on the queue, never
// inline in an HTTP handler"). It lives in its own schema inside the same Neon database the app
// already uses, so there is no Redis and no second service (ARCHITECTURE.md §2, §9).
//
// The runner is in-process: the same Node process serves the API and drains the queue, because the
// free hosting tier has no second always-on service to put a worker in (ARCHITECTURE.md §9). That
// is also why polling is configured explicitly rather than relying on Postgres LISTEN/NOTIFY, which
// ARCHITECTURE.md §2 warns is unreliable behind Neon's connection pooler.
import PgBoss from 'pg-boss';
import { config } from '@/lib/config';

export const QUEUE_UPLOAD = 'upload';
export const QUEUE_CHUNK_CLEANUP = 'chunk-cleanup';
export const QUEUE_ACCOUNT_EVACUATION = 'account-evacuation';
export const QUEUE_HOUSEKEEPING = 'housekeeping';
/**
 * The admin-triggered restore drill (ARCHITECTURE.md §7, §9 step 9, src/services/restoreDrill.ts).
 *
 * Its own queue rather than a seventh `HousekeepingTask`, because that list is what the cron ping enqueues
 * on every pass — a drill on the housekeeping queue would run every few minutes, uploading and destroying a
 * test file on the household's real Drives forever. It is started by a person, once, on purpose.
 */
export const QUEUE_RESTORE_DRILL = 'restore-drill';
/**
 * Copying a file's bytes into a second, independent file (DESIGN.md §4.8, `src/jobs/nodeCopy.ts`).
 *
 * Its own queue rather than a variant of {@link QUEUE_UPLOAD}, because the two differ in where the
 * plaintext comes from and in nothing else that matters: an upload reads the scratch disk and deletes it
 * afterwards, a copy reads the pool through `fetchChunkBlob`. Keeping them apart means a household
 * copying a large folder cannot starve the queue an ordinary upload is waiting on, and each gets its own
 * retry history.
 */
export const QUEUE_NODE_COPY = 'node-copy';
/**
 * Evening out how full the pooled Drives are (ARCHITECTURE.md §7 "rebalancing",
 * `src/services/storage.ts` `rebalancePool`).
 *
 * Its own queue rather than a housekeeping task, on exactly the argument {@link QUEUE_RESTORE_DRILL}
 * makes: the housekeeping list is what the cron ping enqueues every few minutes, and a rebalance on it
 * would move copies between a household's real Drives forever, for as long as any imbalance existed at
 * all. It is started by an admin, on purpose, and re-queues itself until the pool is inside tolerance.
 */
export const QUEUE_POOL_REBALANCE = 'pool-rebalance';

export interface UploadJobData {
  nodeId: string;
  jobId: string;
  /** tus upload id — the key into the local file store holding the received bytes. */
  tusUploadId: string;
}

export interface ChunkCleanupJobData {
  /** Copies to remove from Drive, already detached from the (deleted) node they belonged to. */
  locations: { googleAccountId: string; remotePath: string; sizeBytes: number }[];
}

export interface NodeCopyJobData {
  /** The file being copied *from* — resolved when the job runs, so a delete in between is noticed. */
  sourceNodeId: string;
  /** The `pending` row waiting for the bytes, already holding its quota reservation. */
  targetNodeId: string;
  jobId: string;
  /** Both nodes belong to this member; the job re-checks rather than trusting the ids alone. */
  ownerUserId: string;
}

export interface AccountEvacuationJobData {
  /** The Drive leaving the pool. Its copies are re-replicated elsewhere before the row is deleted. */
  googleAccountId: string;
  /**
   * The `jobs` row mirroring this departure, so the admin queue view has something to show and the
   * evacuation has somewhere to report a failure (`src/services/poolJobs.ts`).
   *
   * Optional because a payload enqueued before this existed has to keep working: an instance that goes to
   * sleep mid-evacuation leaves the next pass queued, and that pass must not fail on a missing field
   * (ARCHITECTURE.md §9).
   */
  jobId?: string;
}

/**
 * The scheduled maintenance the cron ping triggers (ARCHITECTURE.md §8, §9). One queue with a task
 * discriminator rather than three queues: each task is still a separate job with its own retries and
 * backoff, but the runner only needs one more poller — and on a free tier where the whole app shares a
 * two-connection pool, pollers are the scarce thing.
 */
export type HousekeepingTask =
  | 'rebuild-scan'
  | 'token-check'
  | 'capacity-refresh'
  | 'reservation-sweep'
  | 'trash-purge'
  | 'metadata-backup'
  | 'integrity-scan'
  | 'key-rewrap';

export interface HousekeepingJobData {
  task: HousekeepingTask;
}

/**
 * A rebalance pass. It carries nothing about the pool on purpose — the pool's state at the moment the pass
 * runs is the input, and capturing any of it here would be capturing a fact that has since changed.
 */
export interface PoolRebalanceJobData {
  /** The `jobs` row this rebalance reports into, and the row an admin cancels to stop it. Optional as above. */
  jobId?: string;
}

export interface RestoreDrillJobData {
  /** The admin who asked for it — the drill's test file lives in their own space while it runs. */
  adminUserId: string;
}

/**
 * Queued in this order on every ping, cheapest and most local first.
 *
 * It matters a little: the four at the front touch only the database or one Drive call per account, while
 * `integrity-scan` and `key-rewrap` are the two that spend real Google traffic. An instance that gets put
 * back to sleep part-way through a ping (ARCHITECTURE.md §9) therefore loses the passes that cost least
 * to redo, and the two expensive ones are both explicitly resumable.
 *
 * `metadata-backup` sits in the middle by the same measure: it is one read of the metadata tables and,
 * only if the admin has opted into pool copies, one small upload per Drive. It is deliberately ahead of
 * the two expensive tasks — a pass that only gets half way through should have taken the backup.
 */
export const HOUSEKEEPING_TASKS: readonly HousekeepingTask[] = [
  'rebuild-scan',
  'token-check',
  // Right after `token-check` because the two ask Google the same kind of question about the same set of
  // Drives, and one of them is already the reason a Drive gets marked. It is cheap in the common case: the
  // task no-ops unless the last reading is older than `capacityRefreshMinutes` (ARCHITECTURE.md §11), so
  // most passes cost one indexed query and no Google traffic at all.
  'capacity-refresh',
  'reservation-sweep',
  'trash-purge',
  'metadata-backup',
  'integrity-scan',
  'key-rewrap',
] as const;

let boss: PgBoss | null = null;

/**
 * Starts the queue and registers workers. Handlers are injected rather than imported so this module
 * stays free of anything that touches Drive or the file tree — that keeps the import graph acyclic
 * (services enqueue; the entrypoint wires the processors).
 */
export async function startJobRunner(handlers: {
  onUpload: (data: UploadJobData) => Promise<void>;
  onChunkCleanup: (data: ChunkCleanupJobData) => Promise<void>;
  onAccountEvacuation: (data: AccountEvacuationJobData) => Promise<void>;
  onHousekeeping: (data: HousekeepingJobData) => Promise<void>;
  onRestoreDrill: (data: RestoreDrillJobData) => Promise<void>;
  onNodeCopy: (data: NodeCopyJobData) => Promise<void>;
  onPoolRebalance: (data: PoolRebalanceJobData) => Promise<void>;
}): Promise<void> {
  if (boss) return;

  const instance = new PgBoss({
    connectionString: config.databaseUrl,
    schema: 'pgboss',
    // A free instance idles to sleep and cold-starts (ARCHITECTURE.md §9); a small pool keeps the
    // queue from competing with the API for Neon connections.
    max: 2,
  });

  // pg-boss surfaces background failures as events. Logging the message only — job data can name a
  // file, and nothing here is worth risking a secret in a log line over (AGENTS.md §2 #5).
  instance.on('error', (error) => console.error('Job queue error:', error.message));

  await instance.start();
  await instance.createQueue(QUEUE_UPLOAD);
  await instance.createQueue(QUEUE_CHUNK_CLEANUP);
  await instance.createQueue(QUEUE_ACCOUNT_EVACUATION);
  await instance.createQueue(QUEUE_HOUSEKEEPING);
  await instance.createQueue(QUEUE_RESTORE_DRILL);
  await instance.createQueue(QUEUE_NODE_COPY);
  await instance.createQueue(QUEUE_POOL_REBALANCE);

  // One upload at a time. This process also serves HTTP on a 512 MB free tier, and an upload job
  // holds a chunk plus its ciphertext in memory (ARCHITECTURE.md §9).
  await instance.work<UploadJobData>(
    QUEUE_UPLOAD,
    { batchSize: 1, pollingIntervalSeconds: 2 },
    async (jobs) => {
      for (const job of jobs) await handlers.onUpload(job.data);
    },
  );

  // One at a time for the same reason uploads are: a copy holds one chunk's plaintext and its ciphertext
  // at once. Polled as slowly as the evacuation, because a copy is something a member starts and then
  // goes away from, not something they watch a progress bar for.
  await instance.work<NodeCopyJobData>(
    QUEUE_NODE_COPY,
    { batchSize: 1, pollingIntervalSeconds: 5 },
    async (jobs) => {
      for (const job of jobs) await handlers.onNodeCopy(job.data);
    },
  );

  await instance.work<ChunkCleanupJobData>(
    QUEUE_CHUNK_CLEANUP,
    { batchSize: 1, pollingIntervalSeconds: 10 },
    async (jobs) => {
      for (const job of jobs) await handlers.onChunkCleanup(job.data);
    },
  );

  // Same one-at-a-time reasoning as uploads: an evacuation pass holds a chunk's ciphertext in memory
  // while it moves it. It re-queues itself until the account is empty (src/jobs/accountEvacuation.ts),
  // so a slow poll costs nothing but a little wall-clock on an operation nobody is watching.
  await instance.work<AccountEvacuationJobData>(
    QUEUE_ACCOUNT_EVACUATION,
    { batchSize: 1, pollingIntervalSeconds: 5 },
    async (jobs) => {
      for (const job of jobs) await handlers.onAccountEvacuation(job.data);
    },
  );

  // Same one-at-a-time, slow-poll reasoning as the evacuation, which is the job a rebalance most closely
  // resembles: each pass holds one chunk's ciphertext in memory while it moves it, and it re-queues itself
  // until the pool is inside tolerance (src/jobs/poolRebalance.ts).
  await instance.work<PoolRebalanceJobData>(
    QUEUE_POOL_REBALANCE,
    { batchSize: 1, pollingIntervalSeconds: 5 },
    async (jobs) => {
      for (const job of jobs) await handlers.onPoolRebalance(job.data);
    },
  );

  // Nobody is waiting on maintenance, and the ping that queues it arrives every few minutes at most
  // (ARCHITECTURE.md §9), so this polls slowly on purpose — it exists to drain work, not to react.
  await instance.work<HousekeepingJobData>(
    QUEUE_HOUSEKEEPING,
    { batchSize: 1, pollingIntervalSeconds: 30 },
    async (jobs) => {
      for (const job of jobs) await handlers.onHousekeeping(job.data);
    },
  );

  // Polled quickly, unlike the maintenance beside it, because somebody *is* waiting on this one: an admin
  // pressed a button and is watching the screen for the result.
  await instance.work<RestoreDrillJobData>(
    QUEUE_RESTORE_DRILL,
    { batchSize: 1, pollingIntervalSeconds: 2 },
    async (jobs) => {
      for (const job of jobs) await handlers.onRestoreDrill(job.data);
    },
  );

  boss = instance;
}

export async function stopJobRunner(): Promise<void> {
  if (!boss) return;
  const instance = boss;
  boss = null;
  await instance.stop({ graceful: true });
}

/**
 * Hands work to the queue. Returns null when no runner is attached — which happens in unit tests
 * and would happen if the queue failed to start. Callers decide what that means for them: an upload
 * must report it as a failure, a cleanup can only log it.
 */
export async function enqueue(name: string, data: object): Promise<string | null> {
  if (!boss) return null;
  return boss.send(name, data);
}
