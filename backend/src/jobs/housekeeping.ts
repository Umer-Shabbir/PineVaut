// The job runner's maintenance processor — the things ARCHITECTURE.md §8 listed as having no trigger,
// driven by the external cron ping in §9 (src/routes/cron.ts).
//
//   rebuild-scan       re-replicate chunks that have fallen below the replica count (§7 "loss")
//   token-check        find grants Google has stopped honouring, before an upload does (§5)
//   capacity-refresh   re-read how large each pooled Drive really is, and record the reading (§5, §11)
//   eol-lifecycle      start evacuating a Drive whose planned end of life is close (§7 "Drive lifecycle")
//   reservation-sweep  release `pending` nodes whose transfer never finished (§8)
//   trash-purge        remove trashed items past their retention window (DESIGN.md §4.6)
//   metadata-backup    seal the index a vault cannot be rebuilt without (§6, §9)
//   integrity-scan     confirm the pool still holds what `chunk_locations` says it does, and that a
//                      sample of it still opens (§8)
//   token-rewrap       re-seal pooled Drives' stored tokens and members' own data keys onto a new master
//                      key, if one is being rotated (§6) — file content itself is never touched, since
//                      chunk keys no longer rotate at all (decided with the user, 2026-08-01)
//
// Each is a separate job on one queue, so a failure retries that task alone on pg-boss's backoff
// without dragging the others with it. The work itself belongs to the services that own the data;
// this file is only the dispatch and what to say about the outcome.
//
// **Every task now says what it did, out loud and durably** (`maintenance_runs`, §8). Before this the
// only trace was a console line on a free instance nobody reads, which is why §9 could truthfully say
// the maintenance "simply never runs" and no screen would notice. `recordRun` wraps each pass, so a
// task that throws, hangs or is cut off mid-way is still visible afterwards — the outcome an admin
// needs is as often "this stopped happening" as "this went wrong".
//
// The three outcomes are load-bearing. `partial` means the pass completed and left work undone: a pool
// with no room, a Drive that wouldn't answer, chunks still on the old key. Calling that `ok` is the
// same silent-success problem in a smaller box.
import type { HousekeepingJobData } from '@/jobs/queue';
import { checkAccountGrants } from '@/services/accountLinks';
import { runEolLifecycle } from '@/services/accounts';
import { sendAlert } from '@/services/alerts';
import { trimAuditLog } from '@/services/audit';
import { deepVerifyChunks, verifyStoredCopies } from '@/services/integrity';
import { getRotationStatus, rewrapSecrets } from '@/services/keyRotation';
import { recordRun, trimRunHistory, type TaskResult } from '@/services/maintenance';
import { runMetadataBackup } from '@/services/metadataBackup';
import { purgeExpiredTrash } from '@/services/nodes';
import { rebuildUnderReplicatedChunks, refreshAccountCapacity } from '@/services/storage';
import { isSampleDue, recordStorageSample, trimStorageSamples } from '@/services/storageReport';
import { sweepAbandonedUploads } from '@/services/upload';

/** Plural without a second literal — these summaries are read by a person, not parsed. */
function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

async function runRebuildScan(): Promise<TaskResult> {
  const report = await rebuildUnderReplicatedChunks();

  // Both of these are conditions an admin has to act on — more space, or a file that is simply gone —
  // so they are said out loud rather than counted silently, and they make the pass `partial`.
  if (report.unrecoverable > 0) {
    // Genuine data loss, not a warning about capacity — this is the one condition on this whole task
    // list worth waking an admin up for outside the app (src/services/alerts.ts).
    void sendAlert(
      'critical',
      `${plural(report.unrecoverable, 'piece')} of a file in the pool has no copy left anywhere and cannot be rebuilt.`,
    );
    return {
      outcome: 'partial',
      summary: `${plural(report.unrecoverable, 'piece')} of some file has no copy left anywhere. ${
        report.repaired > 0 ? `Repaired ${plural(report.repaired, 'other piece')}.` : ''
      }`.trim(),
    };
  }
  if (report.noRoom > 0) {
    return {
      outcome: 'partial',
      summary: `${plural(report.noRoom, 'piece')} still needs another copy, but no Drive in the pool has room.`,
    };
  }
  return {
    outcome: 'ok',
    summary:
      report.repaired > 0
        ? `Restored a missing copy of ${plural(report.repaired, 'piece')}.`
        : 'Every file has all of its copies.',
  };
}

async function runTokenCheck(): Promise<TaskResult> {
  const report = await checkAccountGrants();

  if (report.lapsed > 0) {
    // Best-effort and outside the `partial` outcome above: the Overview already raises this (Screen 10's
    // "permission expired" pill, ARCHITECTURE.md §5), and this is the same fact reaching an admin who
    // isn't looking at it right now (src/services/alerts.ts). One line per pass rather than per Drive —
    // a household with several Drives lapsing in one ping gets one message, not a flood.
    void sendAlert(
      'warning',
      `${plural(report.lapsed, 'pooled Drive')} lost permission and needs re-consent. Uploads to it are paused.`,
    );
    return {
      outcome: 'partial',
      summary: `${plural(report.lapsed, 'Drive')} needs permission renewed.`,
    };
  }
  return {
    outcome: 'ok',
    summary:
      report.restored > 0
        ? `${plural(report.restored, 'Drive')} is working again.`
        : 'Every pooled Drive is still reachable.',
  };
}

/**
 * Re-reads each pooled Drive's real capacity, and records the reading as a point in the storage report
 * (ARCHITECTURE.md §5, §8, `settings.capacityRefreshMinutes`).
 *
 * **Two jobs in one task, deliberately.** They ask Google the same question about the same Drives in the same
 * pass, and separating them would mean two tasks on Screen 18 for one concern plus a second round of
 * `about.get` calls per Drive. What each contributes is different, though, and both matter: the refresh is
 * what makes a member upgrading to Google One show up in the pool without a re-link (capacity was read at
 * link time and on renewal and nowhere else), and the sample is what turns every instantaneous storage figure
 * in the product into something with a history behind it.
 *
 * **Cheap in the common case**, which is what makes it safe on a list the cron ping enqueues every few
 * minutes: one indexed query establishes that the last reading is younger than the window and the pass ends
 * with no Google traffic at all.
 */
async function runCapacityRefresh(): Promise<TaskResult> {
  if (!(await isSampleDue())) {
    return { outcome: 'ok', summary: 'Drive capacity was checked recently; nothing to do.' };
  }

  const refresh = await refreshAccountCapacity();
  const sample = await recordStorageSample();
  await trimStorageSamples().catch(() => console.warn('Could not trim the storage history.'));

  if (refresh.checked === 0) {
    return { outcome: 'ok', summary: 'No pooled Drive to check yet.' };
  }

  // A Drive that could not be read is `partial` rather than `ok`, on this file's own rule: the pass finished
  // and left something undone, and reporting it as fine is how a pool's capacity figures quietly go stale.
  if (refresh.unreadable > 0) {
    return {
      outcome: 'partial',
      summary:
        `Re-checked ${plural(refresh.checked, 'Drive')}; ${refresh.unreadable} could not be read, ` +
        'so its capacity is still whatever it was last time.',
    };
  }

  if (refresh.changed === 0) {
    return {
      outcome: 'ok',
      summary: `Re-checked ${plural(refresh.checked, 'Drive')} — capacity is unchanged. Recorded a reading for ${plural(sample.drives, 'Drive')}.`,
    };
  }

  const delta = refresh.capacityDeltaBytes;
  const direction = delta === 0 ? 'a different amount in use' : delta > 0 ? 'more room' : 'less room';
  return {
    outcome: 'ok',
    summary: `${plural(refresh.changed, 'Drive')} reported ${direction} than last time. The pool has been updated.`,
  };
}

/**
 * Starts evacuating any Drive whose end-of-life date is now within `driveEolLeadDays`
 * (ARCHITECTURE.md §7 "Drive lifecycle", `services/accounts.ts` `runEolLifecycle`).
 *
 * `deferred` — a Drive that is due but the pool has nowhere to put its copies yet — is `partial` rather
 * than `ok`, on this file's own rule that a pass which left something undone is not a clean pass. It is
 * not urgent in the way `rebuild-scan`'s `noRoom` is (nothing is under-replicated), but it is exactly the
 * situation an admin needs to know about before the date arrives rather than after.
 */
async function runEolLifecycleTask(): Promise<TaskResult> {
  const report = await runEolLifecycle();

  if (report.deferred > 0) {
    return {
      outcome: 'partial',
      summary: `${plural(report.deferred, 'Drive')} past due for its end-of-life date, but the pool has nowhere to move its files yet.`,
    };
  }
  if (report.started === 0 && report.finished === 0) {
    return { outcome: 'ok', summary: 'No Drive has an end-of-life date coming up.' };
  }
  return {
    outcome: 'ok',
    summary:
      `${plural(report.started, 'Drive')} started emptying ahead of its end-of-life date` +
      (report.finished > 0 ? `; ${plural(report.finished, 'Drive')} finished and left the pool.` : '.'),
  };
}

async function runReservationSweep(): Promise<TaskResult> {
  const released = await sweepAbandonedUploads();
  return {
    outcome: 'ok',
    summary:
      released > 0
        ? `Released ${plural(released, 'abandoned upload')}, giving the space back.`
        : 'No abandoned uploads to clear.',
  };
}

async function runTrashPurge(): Promise<TaskResult> {
  const { purged, remaining } = await purgeExpiredTrash();

  // "More to do next time" is not a problem, so it stays `ok` — the sweep is batched by design and the
  // next ping continues it. Only an actual shortfall earns `partial`.
  return {
    outcome: 'ok',
    summary:
      purged > 0
        ? `Removed ${plural(purged, 'item')} from the trash for good${remaining > 0 ? ', with more still due' : ''}.`
        : 'Nothing in the trash is old enough to remove yet.',
  };
}

async function runIntegrityScan(): Promise<TaskResult> {
  // Two halves in one task: does Google still have the file, and does the file still open. They share a
  // report because they answer one question for an admin — "is what the pool says it holds really there"
  // — and splitting them would put two rows on Screen 18 for one concern.
  const report = await verifyStoredCopies();
  const deep = await deepVerifyChunks();

  // Ordered worst-first. Damage found by actually reading the bytes outranks a missing copy: a missing
  // copy is rebuildable from another one, and a chunk whose every copy failed to open is not.
  if (deep.damaged > 0) {
    return {
      outcome: 'partial',
      summary:
        `${plural(deep.damaged, 'piece')} of some file could not be read back from any Drive holding it. ` +
        'That file cannot be repaired automatically.',
    };
  }
  if (report.lastCopyKept > 0) {
    return {
      outcome: 'partial',
      summary:
        `${plural(report.lastCopyKept, 'piece')} of some file is missing from the Drive that was ` +
        'holding its only copy. That file cannot be rebuilt.',
    };
  }
  if (report.missing > 0 || deep.badCopiesRemoved > 0) {
    const gone = report.missing + deep.badCopiesRemoved;
    return {
      outcome: 'partial',
      summary:
        `${plural(gone, 'copy', 'copies')} ${gone === 1 ? 'was' : 'were'} missing or unreadable; queued to be rebuilt.`,
    };
  }
  if (report.checked === 0 && deep.verified === 0) {
    return { outcome: 'ok', summary: 'Nothing to check yet.' };
  }

  const deepClause = deep.verified > 0 ? `, and read ${plural(deep.verified, 'piece')} back in full` : '';
  return {
    outcome: report.inconclusive > 0 || deep.inconclusive > 0 ? 'partial' : 'ok',
    summary:
      report.inconclusive > 0 || deep.inconclusive > 0
        ? `Checked ${plural(report.checked, 'stored copy', 'stored copies')}${deepClause}; ` +
          `${report.inconclusive + deep.inconclusive} could not be reached.`
        : `Checked ${plural(report.checked, 'stored copy', 'stored copies')}${deepClause} — all present and readable.`,
  };
}

async function runMetadataBackupTask(): Promise<TaskResult> {
  const report = await runMetadataBackup();
  const size = `${Math.max(1, Math.round(report.sizeBytes / 1024))} KB`;

  // Pool copies switched off is the default and not a shortfall, so it stays `ok` — but it says where the
  // file is *not*, because "a backup was taken" reads as "we are covered" and a dump nobody downloads is
  // not cover (ARCHITECTURE.md §9 "Restoring from a metadata backup").
  if (report.keep === 0) {
    return {
      outcome: 'ok',
      summary:
        `Recovery file prepared from ${plural(report.rows, 'row')} (${size}). It is not kept in the pool — ` +
        'download it from this screen and store it with your master key.',
    };
  }

  if (report.pool.written === 0) {
    return {
      outcome: 'partial',
      summary: `Recovery file prepared (${size}) but no pooled Drive would accept a copy of it.`,
    };
  }

  return {
    outcome: report.pool.failed > 0 ? 'partial' : 'ok',
    summary:
      `Recovery file (${size}) copied to ${plural(report.pool.written, 'Drive')}` +
      (report.pool.pruned > 0 ? `, replacing ${plural(report.pool.pruned, 'older copy', 'older copies')}` : '') +
      (report.pool.failed > 0 ? `; ${plural(report.pool.failed, 'Drive')} could not be reached` : '') +
      '.',
  };
}

/**
 * Re-seals pooled Drives' stored tokens and members' own data keys onto the current master key, if a
 * master-key rotation is in progress. A no-op the moment nothing is left on a retired key, which is the
 * common case and stays cheap: one indexed count per secret type, no Drive traffic and nothing decrypted
 * or re-uploaded. File content itself never appears here — chunk keys do not rotate (decided with the
 * user, 2026-08-01; see `src/services/keyRotation.ts`, `src/services/userKeys.ts`).
 */
async function runTokenRewrap(): Promise<TaskResult> {
  const status = await getRotationStatus();
  if (status.accountsOnOldKeys === 0 && status.userKeysOnOldKeys === 0) {
    return { outcome: 'ok', summary: 'Everything is sealed with the current key.' };
  }

  const report = await rewrapSecrets();
  return {
    outcome: 'ok',
    summary:
      `Re-keyed ${plural(report.tokensRewrapped, 'Drive’s credentials')} and ` +
      `${plural(report.userKeysRewrapped, 'member’s data key')}.`,
  };
}

const RUNNERS: Record<HousekeepingJobData['task'], () => Promise<TaskResult>> = {
  'rebuild-scan': runRebuildScan,
  'token-check': runTokenCheck,
  'capacity-refresh': runCapacityRefresh,
  'eol-lifecycle': runEolLifecycleTask,
  'reservation-sweep': runReservationSweep,
  'trash-purge': runTrashPurge,
  'metadata-backup': runMetadataBackupTask,
  'integrity-scan': runIntegrityScan,
  'token-rewrap': runTokenRewrap,
};

export async function processHousekeeping(data: HousekeepingJobData): Promise<void> {
  await recordRun(data.task, RUNNERS[data.task]);

  // Trimmed from the back of one task rather than on a timer of its own: this is the last task queued
  // on every ping, so the history is tidied exactly as often as it grows, with no extra job.
  if (data.task === 'token-rewrap') {
    await trimRunHistory().catch(() => console.warn('Could not trim the maintenance history.'));
    await trimAuditLog().catch(() => console.warn('Could not trim the admin audit log.'));
  }
}
