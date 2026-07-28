// The job runner's restore-drill processor (ARCHITECTURE.md §7, §9 step 9).
//
// Thin on purpose, exactly like src/jobs/housekeeping.ts: the drill itself is in
// src/services/restoreDrill.ts, and this file is only what to record about it. Recording goes through the
// same `recordRun` the scheduled tasks use, so a drill shows up in `maintenance_runs` with a row opened
// before the work and closed after — which means a drill interrupted by a free instance going to sleep
// leaves the same unclosed-row signal, and the Settings screen can say "still running" honestly rather
// than by guessing from a timestamp.
import { runRestoreDrill } from '@/services/restoreDrill';
import { RESTORE_DRILL_TASK, recordRun } from '@/services/maintenance';
import type { RestoreDrillJobData } from '@/jobs/queue';

export async function processRestoreDrill(data: RestoreDrillJobData): Promise<void> {
  await recordRun(RESTORE_DRILL_TASK, async () => {
    const result = await runRestoreDrill(data.adminUserId);
    return {
      // `partial` rather than `failed` for a drill whose assertions did not hold: the drill itself ran to
      // completion and reported a true thing about the pool. `failed` is reserved for the drill being
      // unable to finish at all, which `recordRun` sets when this throws.
      outcome: result.ok ? 'ok' : 'partial',
      summary: result.summary,
    };
  });
}
