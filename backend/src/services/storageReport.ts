// The storage report (ARCHITECTURE.md §8 `GET /api/reports/storage`, §4 `storage_samples` /
// `redundancy_samples`, DESIGN.md §4.12).
//
// **Every storage figure in this product was instantaneous.** The Accounts screen says how full a Drive is
// *now*; the Overview says how many files are down to one copy *now*. Neither can answer the questions an
// admin actually has — is this filling up, and how fast; has that under-replicated file been sitting there
// for a fortnight; are uploads failing more than they used to; is Google slower than it was. Those are all
// the same question in different clothes ("is this getting better or worse") and none of them can be answered
// by a number with no history behind it.
//
// So four things, and each is deliberately drawn from a different source rather than from one blob:
//
//   bytes by Drive over time   sampled into `storage_samples` by the `capacity-refresh` task
//   redundancy over time       sampled into `redundancy_samples` by the same pass
//   upload success rate        derived from `activity_log`, which already records every upload's outcome
//   placement latency          derived from `chunk_locations.placed_ms`, one row per copy written
//
// The two derived ones need no storage of their own, and that is the point: a counter table for "uploads
// this week" would be a second source of truth for something the rows already say, and it would drift the
// first time a path forgot to increment it.
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  activityLog,
  chunkLocations,
  googleAccounts,
  redundancySamples,
  storageSamples,
} from '@/db/schema';
import { getSetting } from '@/services/settings';
import { countRedundancyGaps, measurePoolLoad } from '@/services/storage';

/**
 * Whether a fresh sample is due (`settings.capacityRefreshMinutes`).
 *
 * The housekeeping ping arrives every few minutes (ARCHITECTURE.md §9) and this pass costs one `about.get`
 * per Drive, so the window is what keeps the task cheap in the common case: one indexed query against the
 * newest sample, and out. It also keeps the series readable — a point every four minutes for a year is a
 * hundred thousand rows saying almost nothing, where a point every six hours is a chart.
 */
export async function isSampleDue(): Promise<boolean> {
  const windowMinutes = await getSetting('capacityRefreshMinutes');
  const [newest] = await db
    .select({ sampledAt: storageSamples.sampledAt })
    .from(storageSamples)
    .orderBy(desc(storageSamples.sampledAt))
    .limit(1);
  if (!newest) return true;
  return Date.now() - newest.sampledAt.getTime() >= windowMinutes * 60_000;
}

export interface SampleReport {
  drives: number;
  underReplicatedFiles: number;
  unrecoverableFiles: number;
}

/**
 * Writes one point per Drive plus one for the pool's redundancy.
 *
 * All the rows of one pass share a single `sampled_at` rather than each taking `now()`, so a chart can line
 * the Drives up against each other without having to bucket timestamps that are seconds apart. Written in one
 * transaction for the same reason: a pass that recorded three Drives out of four would draw a chart where one
 * line has a gap that means nothing.
 */
export async function recordStorageSample(): Promise<SampleReport> {
  const sampledAt = new Date();
  const load = await measurePoolLoad();
  const gaps = await countRedundancyGaps();

  const [totals] = await db
    .select({
      files: sql<string>`count(distinct ${chunkLocations.chunkId})`,
      copies: sql<string>`count(*)`,
    })
    .from(chunkLocations);

  await db.transaction(async (tx) => {
    for (const drive of load) {
      await tx.insert(storageSamples).values({
        sampledAt,
        googleAccountId: drive.googleAccountId,
        totalBytes: drive.totalBytes,
        usedBytes: drive.usedBytes,
        storedBytes: drive.storedBytes,
        copies: drive.copies,
      });
    }
    await tx.insert(redundancySamples).values({
      sampledAt,
      files: Number(totals?.files ?? 0),
      copies: Number(totals?.copies ?? 0),
      underReplicatedFiles: gaps.underReplicatedFiles,
      unrecoverableFiles: gaps.unrecoverableFiles,
    });
  });

  return {
    drives: load.length,
    underReplicatedFiles: gaps.underReplicatedFiles,
    unrecoverableFiles: gaps.unrecoverableFiles,
  };
}

/**
 * Keeps both sample tables bounded, exactly as `trimRunHistory` keeps the maintenance history bounded and
 * for the same reason: this is metadata about storage and must never become the largest thing in a free-tier
 * database.
 *
 * By **age** rather than by row count, unlike the maintenance history, because the shape of the data is
 * different: a chart is about a period, and "the last 400 points" means a different period depending on how
 * many Drives the pool has. A year of six-hourly points is around 1,500 rows per Drive, which is nothing.
 */
export async function trimStorageSamples(keepDays = 365): Promise<void> {
  const cutoff = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);
  await db.delete(storageSamples).where(sql`${storageSamples.sampledAt} < ${cutoff}`);
  await db.delete(redundancySamples).where(sql`${redundancySamples.sampledAt} < ${cutoff}`);
}

export interface DrivePoint {
  sampledAt: string;
  totalBytes: number;
  usedBytes: number;
  storedBytes: number;
}

export interface DriveSeries {
  googleAccountId: string;
  /** The Drive's address — an admin-only screen, and the label they already know it by. */
  googleEmail: string;
  points: DrivePoint[];
  /** Average milliseconds to write one copy here, over the window. Null when nothing was written. */
  averagePlacementMs: number | null;
  placements: number;
}

export interface RedundancyPoint {
  sampledAt: string;
  files: number;
  copies: number;
  underReplicatedFiles: number;
  unrecoverableFiles: number;
}

export interface UploadOutcomes {
  done: number;
  failed: number;
  /** Rounded percentage, or null when nothing was attempted — a rate over zero attempts is not 100%. */
  successPercent: number | null;
}

export interface StorageReport {
  windowDays: number;
  drives: DriveSeries[];
  redundancy: RedundancyPoint[];
  uploads: UploadOutcomes;
  /** Pool-wide average milliseconds to write one copy, over the window. Null when nothing was written. */
  averagePlacementMs: number | null;
  placements: number;
}

/**
 * The whole report for one window (`GET /api/reports/storage?days=`).
 *
 * One endpoint rather than four, on the argument `GET /api/maintenance` already makes: these are read
 * together, on one screen, and on a free-tier database whose first query after a quiet period is slow
 * (§10) four round trips to draw one card is the wrong shape.
 *
 * A **window** rather than everything, because the question is always "lately" and because the answer has to
 * stay a fixed size as the household's history grows.
 */
export async function getStorageReport(windowDays = 30): Promise<StorageReport> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const points = await db
    .select({
      googleAccountId: storageSamples.googleAccountId,
      googleEmail: googleAccounts.googleEmail,
      sampledAt: storageSamples.sampledAt,
      totalBytes: storageSamples.totalBytes,
      usedBytes: storageSamples.usedBytes,
      storedBytes: storageSamples.storedBytes,
    })
    .from(storageSamples)
    .innerJoin(googleAccounts, eq(googleAccounts.id, storageSamples.googleAccountId))
    .where(gte(storageSamples.sampledAt, since))
    .orderBy(asc(storageSamples.sampledAt));

  // Latency per Drive over the same window, from the copies actually written in it. `placed_ms` is null for
  // every copy written before that column existed (§4), and those rows are excluded rather than counted as
  // zero — a fast average made of unmeasured rows is worse than a smaller honest one.
  const latency = await db
    .select({
      googleAccountId: chunkLocations.googleAccountId,
      averageMs: sql<string | null>`avg(${chunkLocations.placedMs})`,
      placements: sql<string>`count(${chunkLocations.placedMs})`,
    })
    .from(chunkLocations)
    .where(gte(chunkLocations.createdAt, since))
    .groupBy(chunkLocations.googleAccountId);

  const latencyById = new Map(
    latency.map((row) => [
      row.googleAccountId,
      { averageMs: row.averageMs === null ? null : Math.round(Number(row.averageMs)), placements: Number(row.placements) },
    ]),
  );

  const byDrive = new Map<string, DriveSeries>();
  for (const point of points) {
    let series = byDrive.get(point.googleAccountId);
    if (!series) {
      const measured = latencyById.get(point.googleAccountId);
      series = {
        googleAccountId: point.googleAccountId,
        googleEmail: point.googleEmail,
        points: [],
        averagePlacementMs: measured?.averageMs ?? null,
        placements: measured?.placements ?? 0,
      };
      byDrive.set(point.googleAccountId, series);
    }
    series.points.push({
      sampledAt: point.sampledAt.toISOString(),
      totalBytes: point.totalBytes,
      usedBytes: point.usedBytes,
      storedBytes: point.storedBytes,
    });
  }

  const redundancy = await db
    .select()
    .from(redundancySamples)
    .where(gte(redundancySamples.sampledAt, since))
    .orderBy(asc(redundancySamples.sampledAt));

  // Upload outcomes from `activity_log`, which has recorded every upload's success or failure since the job
  // runner was built (§4) — and which by design carries no file name, so this is a rate and nothing else.
  const [outcomes] = await db
    .select({
      done: sql<string>`count(*) filter (where ${activityLog.status} = 'done')`,
      failed: sql<string>`count(*) filter (where ${activityLog.status} = 'failed')`,
    })
    .from(activityLog)
    .where(and(eq(activityLog.action, 'upload'), gte(activityLog.occurredAt, since)));

  const done = Number(outcomes?.done ?? 0);
  const failed = Number(outcomes?.failed ?? 0);
  const attempted = done + failed;

  const totalPlacements = [...latencyById.values()].reduce((sum, l) => sum + l.placements, 0);
  const weightedMs = [...latencyById.values()].reduce(
    (sum, l) => sum + (l.averageMs ?? 0) * l.placements,
    0,
  );

  return {
    windowDays,
    drives: [...byDrive.values()],
    redundancy: redundancy.map((row) => ({
      sampledAt: row.sampledAt.toISOString(),
      files: row.files,
      copies: row.copies,
      underReplicatedFiles: row.underReplicatedFiles,
      unrecoverableFiles: row.unrecoverableFiles,
    })),
    uploads: { done, failed, successPercent: attempted === 0 ? null : Math.round((done / attempted) * 100) },
    // Weighted by how many copies each Drive took, not a mean of the per-Drive means: a Drive that took two
    // copies and a Drive that took two thousand should not count equally toward "how fast is the pool".
    averagePlacementMs: totalPlacements === 0 ? null : Math.round(weightedMs / totalPlacements),
    placements: totalPlacements,
  };
}
