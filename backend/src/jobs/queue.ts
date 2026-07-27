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

export interface AccountEvacuationJobData {
  /** The Drive leaving the pool. Its copies are re-replicated elsewhere before the row is deleted. */
  googleAccountId: string;
}

/**
 * The scheduled maintenance the cron ping triggers (ARCHITECTURE.md §8, §9). One queue with a task
 * discriminator rather than three queues: each task is still a separate job with its own retries and
 * backoff, but the runner only needs one more poller — and on a free tier where the whole app shares a
 * two-connection pool, pollers are the scarce thing.
 */
export type HousekeepingTask = 'rebuild-scan' | 'token-check' | 'reservation-sweep';

export interface HousekeepingJobData {
  task: HousekeepingTask;
}

export const HOUSEKEEPING_TASKS: readonly HousekeepingTask[] = [
  'rebuild-scan',
  'token-check',
  'reservation-sweep',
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

  // One upload at a time. This process also serves HTTP on a 512 MB free tier, and an upload job
  // holds a chunk plus its ciphertext in memory (ARCHITECTURE.md §9).
  await instance.work<UploadJobData>(
    QUEUE_UPLOAD,
    { batchSize: 1, pollingIntervalSeconds: 2 },
    async (jobs) => {
      for (const job of jobs) await handlers.onUpload(job.data);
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

  // Nobody is waiting on maintenance, and the ping that queues it arrives every few minutes at most
  // (ARCHITECTURE.md §9), so this polls slowly on purpose — it exists to drain work, not to react.
  await instance.work<HousekeepingJobData>(
    QUEUE_HOUSEKEEPING,
    { batchSize: 1, pollingIntervalSeconds: 30 },
    async (jobs) => {
      for (const job of jobs) await handlers.onHousekeeping(job.data);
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
