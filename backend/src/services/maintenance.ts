// What the scheduled maintenance did, and whether it is running at all (ARCHITECTURE.md §8, §9).
//
// The gap this closes, in ARCHITECTURE.md §9's own words: "Nothing breaks if the pinger is never set
// up; the maintenance simply never runs." True, and the reason it was safe to defer — but there was
// no last-run timestamp, no outcome, and nothing anywhere in the product that could tell a pool
// repairing itself from one that stopped months ago. Screen 9 read "healthy" either way, because
// health was computed from `chunk_locations` and silence has no row in that table.
//
// So: every task records a run, the Overview reads the newest per task, and a gap longer than the
// configured window becomes a reportable state rather than an absence of one. `partial` exists as a
// third outcome for the case that matters most — a pass that completed and still left work undone,
// which is what a full pool or an unreachable Drive produces, and which reporting as `ok` is how the
// silent failure comes back in a different shape.
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { maintenanceRuns } from '@/db/schema';
import { HOUSEKEEPING_TASKS, type HousekeepingTask } from '@/jobs/queue';
import { getSetting } from '@/services/settings';

export type MaintenanceOutcome = 'ok' | 'partial' | 'failed';

/**
 * The admin-triggered restore drill's task name (`src/services/restoreDrill.ts`).
 *
 * It shares `maintenance_runs` with the scheduled tasks because it wants exactly what that table gives —
 * a row opened before the work and closed after, so a drill cut off half way is visible as such — but it
 * is deliberately **not** a `HousekeepingTask`: that list is what the cron ping enqueues every few minutes,
 * and a drill belongs to a person pressing a button. Defined here rather than there so `recordRun` can name
 * it without importing the module that calls it.
 */
export const RESTORE_DRILL_TASK = 'restore-drill';

/** Anything that can own a `maintenance_runs` row: the scheduled tasks, plus the drill. */
export type MaintenanceTaskName = HousekeepingTask | typeof RESTORE_DRILL_TASK;

export interface TaskResult {
  outcome: MaintenanceOutcome;
  /** One already-worded sentence for the admin. Never a file name, an owner or a Drive address. */
  summary: string;
  error?: string;
}

/**
 * Runs one task and records the attempt whatever happens to it.
 *
 * The record is opened *before* the work and closed after, so a task that never returns — a process
 * put to sleep mid-pass, a hang — still leaves a row with a `started_at` and no `finished_at`. That
 * unclosed row is itself the signal, and it is one the alternative (write a row on success) cannot
 * produce: the failure mode being watched for here is precisely the one where nothing gets written.
 *
 * Never rethrows. The three tasks are independent and pg-boss retries a *job*, so letting one throw
 * would retry the whole ping rather than the task; the outcome is recorded as `failed` and the pass
 * moves on. The message is taken from the error only when it is one of ours — anything else could
 * carry internals into a row an admin reads (AGENTS.md §2 #5, §7).
 */
export async function recordRun(task: MaintenanceTaskName, work: () => Promise<TaskResult>): Promise<void> {
  const [run] = await db.insert(maintenanceRuns).values({ task, startedAt: new Date() }).returning();

  let result: TaskResult;
  try {
    result = await work();
  } catch (err) {
    console.error(`Housekeeping task ${task} failed:`, err instanceof Error ? err.stack : err);
    result = {
      outcome: 'failed',
      summary: 'This check could not finish.',
      error: 'Something went wrong running this check.',
    };
  }

  await db
    .update(maintenanceRuns)
    .set({
      finishedAt: new Date(),
      outcome: result.outcome,
      summary: result.summary,
      error: result.error ?? null,
    })
    .where(eq(maintenanceRuns.id, run.id));
}

export interface TaskStatus {
  task: HousekeepingTask;
  /** null when this task has never run — which is the state a household with no pinger is in. */
  lastRunAt: string | null;
  lastOutcome: MaintenanceOutcome | null;
  lastSummary: string | null;
  lastError: string | null;
  /** True when a run was started and never closed — see the note on {@link recordRun}. */
  lastRunUnfinished: boolean;
}

export interface MaintenanceStatus {
  tasks: TaskStatus[];
  /** The most recent finish across all tasks — "when did maintenance last report in". */
  lastActivityAt: string | null;
  /**
   * Nothing has reported in for longer than the configured window (or ever). This is the flag the
   * Overview raises a banner on, and the whole point of the table.
   */
  stale: boolean;
  /** Never run at all — a different sentence to say than "hasn't run lately". */
  neverRun: boolean;
  staleAfterMinutes: number;
}

/**
 * The state of maintenance, for `GET /api/maintenance` and the Overview banner.
 *
 * One query for the newest row per task rather than one query per task: `distinct on` is the Postgres
 * idiom for it and this runs on every load of the admin's landing screen, on a free-tier database
 * whose first query after a quiet period is already slow (ARCHITECTURE.md §10).
 */
export async function getMaintenanceStatus(): Promise<MaintenanceStatus> {
  const staleAfterMinutes = await getSetting('maintenanceStaleAfterMinutes');

  const latest = await db
    .selectDistinctOn([maintenanceRuns.task])
    .from(maintenanceRuns)
    .orderBy(maintenanceRuns.task, desc(maintenanceRuns.startedAt));

  const byTask = new Map(latest.map((row) => [row.task, row]));

  const tasks: TaskStatus[] = HOUSEKEEPING_TASKS.map((task) => {
    const row = byTask.get(task);
    if (!row) {
      return {
        task,
        lastRunAt: null,
        lastOutcome: null,
        lastSummary: null,
        lastError: null,
        lastRunUnfinished: false,
      };
    }
    return {
      task,
      lastRunAt: (row.finishedAt ?? row.startedAt).toISOString(),
      lastOutcome: row.finishedAt ? row.outcome : null,
      lastSummary: row.finishedAt ? row.summary : null,
      lastError: row.error,
      lastRunUnfinished: row.finishedAt === null,
    };
  });

  const finishes = latest.map((row) => row.finishedAt ?? row.startedAt).filter((d): d is Date => d !== null);
  const lastActivity = finishes.length > 0 ? new Date(Math.max(...finishes.map((d) => d.getTime()))) : null;

  return {
    tasks,
    lastActivityAt: lastActivity?.toISOString() ?? null,
    // Never having run counts as stale. A household that never set the pinger up is exactly the case
    // ARCHITECTURE.md §9 says nothing breaks in, and exactly the one that should be told.
    stale: lastActivity === null || Date.now() - lastActivity.getTime() > staleAfterMinutes * 60_000,
    neverRun: lastActivity === null,
    staleAfterMinutes,
  };
}

/**
 * Keeps the table from growing without bound.
 *
 * A ping every few minutes is roughly a thousand rows a task per week, and nothing reads past the
 * newest one except a human glancing at recent history. Trimming to a fixed depth per task keeps that
 * history useful and the table small — this is metadata about maintenance, and it must never become
 * the largest thing in a free-tier database.
 */
export async function trimRunHistory(keepPerTask = 50): Promise<void> {
  await db.execute(sql`
    delete from ${maintenanceRuns}
    where ${maintenanceRuns.id} in (
      select id from (
        select ${maintenanceRuns.id} as id,
               row_number() over (partition by ${maintenanceRuns.task} order by ${maintenanceRuns.startedAt} desc) as rn
        from ${maintenanceRuns}
      ) ranked
      where ranked.rn > ${keepPerTask}
    )
  `);
}

/** Recent history for one task, newest first — the admin's "show me the last few runs". */
export async function listRecentRuns(task: HousekeepingTask, limit = 10) {
  return db
    .select()
    .from(maintenanceRuns)
    .where(and(eq(maintenanceRuns.task, task)))
    .orderBy(desc(maintenanceRuns.startedAt))
    .limit(limit);
}
