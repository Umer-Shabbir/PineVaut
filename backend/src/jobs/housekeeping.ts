// The job runner's maintenance processor — the three things ARCHITECTURE.md §8 listed as having no
// trigger, now driven by the external cron ping in §9 (src/routes/cron.ts).
//
//   rebuild-scan       re-replicate chunks that have fallen below REPLICA_COUNT (§7 "loss")
//   token-check        find grants Google has stopped honouring, before an upload does (§5)
//   reservation-sweep  release `pending` nodes whose transfer never finished (§8)
//
// Each is a separate job on one queue, so a failure retries that task alone on pg-boss's backoff
// without dragging the other two with it. The work itself belongs to the services that own the data;
// this file is only the dispatch and what to say about the outcome.
import type { HousekeepingJobData } from '@/jobs/queue';
import { checkAccountGrants } from '@/services/accountLinks';
import { rebuildUnderReplicatedChunks } from '@/services/storage';
import { sweepAbandonedUploads } from '@/services/upload';

export async function processHousekeeping(data: HousekeepingJobData): Promise<void> {
  switch (data.task) {
    case 'rebuild-scan': {
      const report = await rebuildUnderReplicatedChunks();
      if (report.repaired > 0) {
        console.log(`Housekeeping: rebuilt ${report.repaired} chunk(s) back to full redundancy.`);
      }
      // Both of these are conditions an admin has to act on — more space, or a file that is simply
      // gone — so they are said out loud every pass rather than counted silently.
      if (report.noRoom > 0) {
        console.warn(`Housekeeping: ${report.noRoom} chunk(s) still short a copy — the pool has no room.`);
      }
      if (report.unrecoverable > 0) {
        console.error(`Housekeeping: ${report.unrecoverable} chunk(s) have no copy left anywhere.`);
      }
      return;
    }

    case 'token-check': {
      const report = await checkAccountGrants();
      if (report.lapsed > 0 || report.restored > 0) {
        console.log(
          `Housekeeping: ${report.lapsed} pooled Drive(s) need permission renewed, ${report.restored} working again.`,
        );
      }
      return;
    }

    case 'reservation-sweep': {
      const released = await sweepAbandonedUploads();
      if (released > 0) {
        console.log(`Housekeeping: released ${released} abandoned upload reservation(s).`);
      }
      return;
    }
  }
}
