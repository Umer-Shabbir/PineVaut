// /api/maintenance — whether the scheduled housekeeping is actually running, what it last did, and the two
// things an admin can set going by hand (ARCHITECTURE.md §8). Admin-only: this is the operational state of
// the household's storage, and the one thing on the Overview that cannot be derived from the pool or the
// roster.
//
// Distinct from `/api/cron/housekeeping`, which is the machine-facing trigger and deliberately answers
// nothing about the system (see the note there — it authenticates on a shared secret, so it says as little
// as possible). This is the human-facing read, behind a real session.
//
// **Why "run now" exists at all.** ARCHITECTURE.md §9 makes the external pinger a required deployment step
// and admits nothing breaks without it. The maintenance report made that silence visible; a Run now button
// is what makes it *actionable* — an admin who has just linked a Drive, changed the replica count, or set up
// the scheduler can see the effect immediately instead of waiting out a poll interval to find out whether
// they configured it correctly. It enqueues; it never runs the work inline (golden rule §2 #7).
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireSession } from '@/auth/middleware';
import { ConflictError } from '@/lib/errors';
import { BACKUP_FILE_EXTENSION } from '@/lib/backupCrypto';
import { HOUSEKEEPING_TASKS, QUEUE_HOUSEKEEPING, QUEUE_RESTORE_DRILL, enqueue } from '@/jobs/queue';
import { recordAdminAction } from '@/services/audit';
import { getRotationStatus } from '@/services/keyRotation';
import { getMaintenanceStatus } from '@/services/maintenance';
import { createMetadataBackup, metadataBackupSubject } from '@/services/metadataBackup';
import { assertDrillCanStart, getDrillStatus } from '@/services/restoreDrill';
import { getSetting } from '@/services/settings';

export const maintenanceRouter = Router();

maintenanceRouter.use(requireSession, requireAdmin);

maintenanceRouter.get('/', async (_req, res, next) => {
  try {
    // Rotation travels with maintenance rather than on its own route: it is progress on a background
    // job the admin started, which is exactly what this screen is for, and it is read from the same
    // page in the same breath. Key *labels* only — never a key, never anything derived from one.
    const [status, rotation, drill, subject, backupCopies] = await Promise.all([
      getMaintenanceStatus(),
      getRotationStatus(),
      getDrillStatus(),
      metadataBackupSubject(),
      getSetting('metadataBackupCopies'),
    ]);

    res.json({
      ...status,
      // File-chunk keys no longer rotate at all (decided with the user, 2026-08-01) — what can still be
      // mid-rotation is the *master* key itself, which only ever touches two kinds of stored secret: a
      // pooled Drive's OAuth tokens and a member's own sealed data key. Neither ever moves any file
      // content, so this is cheap to report and cheap to finish.
      rotation: {
        activeKeyId: rotation.activeKeyId,
        accountsOnOldKeys: rotation.accountsOnOldKeys,
        userKeysOnOldKeys: rotation.userKeysOnOldKeys,
        inProgress: rotation.accountsOnOldKeys > 0 || rotation.userKeysOnOldKeys > 0,
      },
      drill,
      // What a backup would contain right now, so the screen can say what is at stake in the row counts an
      // admin recognises rather than in bytes they cannot judge (ARCHITECTURE.md §6).
      backup: { ...subject, poolCopies: backupCopies },
    });
  } catch (err) {
    next(err);
  }
});

const runSchema = z.object({ task: z.enum([...HOUSEKEEPING_TASKS] as [string, ...string[]]).optional() });

/**
 * Queues one scheduled task, or all of them when no task is named.
 *
 * Answers `202` with what it queued, exactly as the cron endpoint does, and for the same reason: nothing has
 * happened yet by the time this returns. An empty list means the job runner isn't attached, which is worth
 * an admin seeing rather than a bare success — so it is reported as a refusal with a plain reason instead of
 * a `202` that promises work nothing will do.
 */
maintenanceRouter.post('/run', async (req, res, next) => {
  try {
    const { task } = runSchema.parse(req.body ?? {});
    const tasks = task ? [task] : [...HOUSEKEEPING_TASKS];

    const queued: string[] = [];
    for (const name of tasks) {
      if ((await enqueue(QUEUE_HOUSEKEEPING, { task: name })) !== null) queued.push(name);
    }

    if (queued.length === 0) {
      throw new ConflictError("The background worker isn't running, so maintenance can't be started right now.");
    }
    // After the refusal, not before it: an admin action is a thing that happened, and a run nothing accepted
    // did not happen. `maintenance_runs` records what each *pass* did; this records that a person asked for it
    // out of schedule, which is the fact the pass itself cannot carry.
    await recordAdminAction(req.authUser!, {
      action: 'maintenance.run',
      subject: task ?? 'all tasks',
      detail: `Queued out of schedule: ${queued.join(', ')}.`,
    });
    res.status(202).json({ queued });
  } catch (err) {
    next(err);
  }
});

/**
 * Starts the restore drill (ARCHITECTURE.md §7, §9 step 9).
 *
 * Refused up front when one is already running or the pool cannot pass it, because the first thing a drill
 * does is create a file and spend Google traffic — learning afterwards that it never could have worked is
 * the expensive way to find out (`assertDrillCanStart`).
 */
maintenanceRouter.post('/restore-drill', async (req, res, next) => {
  try {
    await assertDrillCanStart();
    const queued = await enqueue(QUEUE_RESTORE_DRILL, { adminUserId: req.authUser!.id });
    if (queued === null) {
      throw new ConflictError("The background worker isn't running, so a restore drill can't be started yet.");
    }
    await recordAdminAction(req.authUser!, {
      action: 'maintenance.drill-run',
      subject: 'the pool',
      detail: 'A restore drill was started: one file written, read back and removed, end to end.',
    });
    res.status(202).json({ status: 'running' });
  } catch (err) {
    next(err);
  }
});

/**
 * Streams a freshly built, sealed metadata backup (ARCHITECTURE.md §6, §9 "Restoring from a metadata
 * backup").
 *
 * Built inline rather than on the queue, which is the one place this file departs from golden rule §2 #7 and
 * does so deliberately: the rule is about Drive transfers and chunk work, and this is a read of the metadata
 * tables plus a gzip — kilobytes, at this product's scale (AGENTS.md §1). More to the point, a queued job
 * has nowhere to stream a response, and the whole value of this endpoint is that the admin ends up with the
 * file in their hands. The scheduled `metadata-backup` task is the queued half, for the pool copies.
 *
 * `no-store`, like `/api/download/*`: this is the entire index of the household's vault, and it belongs in a
 * browser cache even less than a file does.
 */
maintenanceRouter.get('/backup', async (req, res, next) => {
  try {
    const { fileName, bytes } = await createMetadataBackup();
    // Worth a row on its own terms: what leaves here is the entire index of the household's vault, sealed but
    // complete, and it is the one admin action whose result outlives the app and travels off it. The file name
    // is stamped with the date it was built, so the log can say *which* backup somebody is holding — and it is
    // not a member's file name, which is the rule that matters (src/services/audit.ts).
    await recordAdminAction(req.authUser!, {
      action: 'backup.downloaded',
      subject: fileName,
      detail: `${bytes.length} sealed bytes were downloaded. Only the passphrase-derived key opens it.`,
    });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-PineVault-Backup-Format', BACKUP_FILE_EXTENSION);
    res.end(bytes);
  } catch (err) {
    next(err);
  }
});
