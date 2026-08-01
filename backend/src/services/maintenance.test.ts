// Covers whether anyone can tell the scheduled maintenance is running (ARCHITECTURE.md §8).
//
// §9 could truthfully say "nothing breaks if the pinger is never set up; the maintenance simply never
// runs" — and there was nothing to notice that with. No timestamp, no outcome, no banner. A pool that
// silently stopped repairing itself and an Overview that kept saying it was healthy were the same
// picture. So the property under test is not "a run is recorded" but **silence is a reportable state**,
// including the case a success-only design cannot see: a task that starts and never comes back.
//
// No Drive and no queue here — this is bookkeeping over one table. The database is real.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { maintenanceRuns } from '@/db/schema';
import {
  getMaintenanceStatus,
  listRecentRuns,
  recordRun,
  trimRunHistory,
} from '@/services/maintenance';
import { getSetting } from '@/services/settings';

beforeEach(async () => {
  // Pool-wide state, like the redundancy figures next door: every test owns the whole table.
  await db.delete(maintenanceRuns);
});

afterAll(async () => {
  await db.delete(maintenanceRuns);
  await pool.end();
});

describe('maintenance status — never having run is a finding, not a blank', () => {
  it('reports never-run as stale rather than as healthy', async () => {
    const status = await getMaintenanceStatus();

    expect(status.neverRun).toBe(true);
    expect(status.stale).toBe(true);
    expect(status.lastActivityAt).toBeNull();
  });

  it('lists every task even with no history, so the screen can say "this has never run"', async () => {
    const status = await getMaintenanceStatus();

    expect(status.tasks.map((t) => t.task)).toEqual(
      expect.arrayContaining(['rebuild-scan', 'token-check', 'reservation-sweep', 'trash-purge', 'integrity-scan', 'token-rewrap']),
    );
    expect(status.tasks.every((t) => t.lastRunAt === null && t.lastOutcome === null)).toBe(true);
  });

  it('goes stale once nothing has reported in for longer than the configured window', async () => {
    const staleAfter = await getSetting('maintenanceStaleAfterMinutes');
    const longAgo = new Date(Date.now() - (staleAfter + 60) * 60_000);

    await db.insert(maintenanceRuns).values({
      task: 'rebuild-scan',
      startedAt: longAgo,
      finishedAt: longAgo,
      outcome: 'ok',
      summary: 'Every file has all of its copies.',
    });

    const status = await getMaintenanceStatus();

    // The last thing it said was "healthy", and it must still be reported stale. A pool that stopped
    // being checked months ago and reports healthy is the exact failure this table exists to prevent.
    expect(status.stale).toBe(true);
    expect(status.neverRun).toBe(false);
  });

  it('is not stale straight after a run', async () => {
    await recordRun('token-check', async () => ({ outcome: 'ok', summary: 'All reachable.' }));

    const status = await getMaintenanceStatus();
    expect(status.stale).toBe(false);
    expect(status.lastActivityAt).not.toBeNull();
  });
});

describe('maintenance status — recording a pass', () => {
  it('keeps the outcome and the already-worded summary', async () => {
    await recordRun('rebuild-scan', async () => ({
      outcome: 'partial',
      summary: '1 piece still needs another copy, but no Drive in the pool has room.',
    }));

    const task = (await getMaintenanceStatus()).tasks.find((t) => t.task === 'rebuild-scan');
    expect(task?.lastOutcome).toBe('partial');
    expect(task?.lastSummary).toMatch(/no Drive in the pool has room/);
    expect(task?.lastRunUnfinished).toBe(false);
  });

  it('records a throwing task as failed rather than letting it fail the whole ping', async () => {
    // The six tasks are independent and pg-boss retries a *job*, so one throwing would put the others
    // on a backoff with it.
    await expect(
      recordRun('token-check', async () => {
        throw new Error('boom: postgres connection string in the message');
      }),
    ).resolves.toBeUndefined();

    const task = (await getMaintenanceStatus()).tasks.find((t) => t.task === 'token-check');
    expect(task?.lastOutcome).toBe('failed');
    // The thrown message never reaches a row an admin reads — it can carry internals (AGENTS.md §2 #5).
    expect(task?.lastError).not.toMatch(/postgres/);
    expect(task?.lastError).toBeTruthy();
  });

  it('leaves an unfinished row behind when a pass never returns, which is itself the signal', async () => {
    // Opening the row *before* the work is what makes a hang, or a free instance being put to sleep
    // mid-pass, visible afterwards. Written directly, because the real case is the process going away.
    await db.insert(maintenanceRuns).values({ task: 'integrity-scan', startedAt: new Date() });

    const task = (await getMaintenanceStatus()).tasks.find((t) => t.task === 'integrity-scan');
    expect(task?.lastRunUnfinished).toBe(true);
    expect(task?.lastOutcome).toBeNull();
  });

  it('reports the newest run per task, not the first', async () => {
    await recordRun('trash-purge', async () => ({ outcome: 'ok', summary: 'first' }));
    await recordRun('trash-purge', async () => ({ outcome: 'partial', summary: 'second' }));

    const task = (await getMaintenanceStatus()).tasks.find((t) => t.task === 'trash-purge');
    expect(task?.lastSummary).toBe('second');
    expect(task?.lastOutcome).toBe('partial');
  });
});

describe('maintenance history — bounded', () => {
  it('keeps only the most recent runs per task', async () => {
    for (let i = 0; i < 8; i += 1) {
      await db.insert(maintenanceRuns).values({
        task: 'trash-purge',
        startedAt: new Date(Date.now() - i * 60_000),
        finishedAt: new Date(Date.now() - i * 60_000),
        outcome: 'ok',
        summary: `pass ${i}`,
      });
    }

    await trimRunHistory(3);

    // A ping every few minutes is thousands of rows a week, and this is metadata *about* maintenance —
    // it must never become the largest thing in a free-tier database.
    const rows = await listRecentRuns('trash-purge', 50);
    expect(rows).toHaveLength(3);
    expect(rows[0].summary).toBe('pass 0');
  });

  it('trims each task independently', async () => {
    for (const task of ['rebuild-scan', 'token-check'] as const) {
      for (let i = 0; i < 4; i += 1) {
        await db.insert(maintenanceRuns).values({
          task,
          startedAt: new Date(Date.now() - i * 60_000),
          finishedAt: new Date(Date.now() - i * 60_000),
          outcome: 'ok',
          summary: `${task} ${i}`,
        });
      }
    }

    await trimRunHistory(2);

    expect(await listRecentRuns('rebuild-scan', 50)).toHaveLength(2);
    expect(await listRecentRuns('token-check', 50)).toHaveLength(2);
    expect(await db.select().from(maintenanceRuns).where(eq(maintenanceRuns.task, randomUUID()))).toHaveLength(0);
  });
});
