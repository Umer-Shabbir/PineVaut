// The storage report (`GET /api/reports/storage`, Architecture.md §8, Design.md §4.12).
//
// **Every storage figure in this app used to be instantaneous.** The Accounts page says how full a Drive is
// *now*; the Overview says how many files are down to one copy *now*. Neither answers the question an admin
// actually has, which is always some version of "is this getting better or worse" — is it filling up, and how
// fast; has that under-replicated file been sitting there a fortnight; are uploads failing more than they
// used to; is Google slower than it was.
//
// Per *Drive* and pool-wide throughout. No per-member figure and no file name appears anywhere in it, so
// Screens.md Screen 14's rule holds by the shape of the data rather than by filtering.

/** One sample of one Drive, written by the `capacity-refresh` housekeeping task. */
export interface DrivePoint {
  sampledAt: string;
  totalBytes: number;
  usedBytes: number;
  /** What PineVault itself is holding here — the rest of `usedBytes` is the owner's own files. */
  storedBytes: number;
}

export interface DriveSeries {
  googleAccountId: string;
  /** The Drive's address. An admin-only screen, and the label they already know it by. */
  googleEmail: string;
  /** Oldest first, so a chart can draw them in order without sorting. */
  points: DrivePoint[];
  /** Average milliseconds to write one copy here, over the window. Null when nothing was written. */
  averagePlacementMs: number | null;
  placements: number;
}

/** One sample of the pool's redundancy, written by the same pass. */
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
  /** Null when nothing was attempted in the window — a rate over zero attempts is not 100%. */
  successPercent: number | null;
}

export interface StorageReport {
  windowDays: number;
  drives: DriveSeries[];
  redundancy: RedundancyPoint[];
  uploads: UploadOutcomes;
  /** Pool-wide, weighted by how many copies each Drive took rather than a mean of the per-Drive means. */
  averagePlacementMs: number | null;
  placements: number;
}
