// /api/jobs/* (ARCHITECTURE.md §4 `jobs`, §8) — job status/progress for the UI. Jobs mostly sit
// at 'queued' until the job runner (out of scope, ARCHITECTURE.md §8) exists to process them.
import { api } from '@/api/client';

export type JobStatus = 'queued' | 'active' | 'completed' | 'failed';

export interface Job {
  id: string;
  type: string;
  nodeId: string | null;
  nodeName: string | null;
  status: JobStatus;
  progress: number | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export function listJobs(): Promise<Job[]> {
  return api.get<{ jobs: Job[] }>('/jobs').then((res) => res.jobs);
}

export function getJob(id: string): Promise<Job> {
  return api.get<{ job: Job }>(`/jobs/${id}`).then((res) => res.job);
}

// ── The admin's pool-wide view (`/api/jobs/all`, admin-only) ────────────────────────────────────────

/** `unfinished` is queued-or-active — the filter an admin actually wants, in one word. */
export type JobStatusFilter = JobStatus | 'unfinished';

/**
 * One row of the pool-wide queue.
 *
 * **It carries no file name, and that is a rule rather than an omission.** {@link Job} has `nodeName` because
 * it is the member's own tray showing their own file. This is the same query across everybody, and
 * Screens.md Screen 14 forbids the admin's interface from revealing what a member has stored. So an upload row
 * says whose it is and how it is going, and nothing about the file; `subject` names the things that *aren't*
 * somebody's file — a pooled Drive's address, or the pool itself.
 */
export interface AdminJob {
  id: string;
  type: string;
  /** A Drive's address, or "the pool". Null for a member's upload or copy. Never a file name. */
  subject: string | null;
  /** Whose upload or copy it is, by display name. Null for a job belonging to the pool. */
  ownerName: string | null;
  status: JobStatus;
  progress: number | null;
  /** Why it failed, or the sentence a finished pool job left behind. */
  message: string | null;
  createdAt: string;
  updatedAt: string;
  canCancel: boolean;
  canRetry: boolean;
  /**
   * Why not, when it can't be retried — so the row can say so instead of offering a button that would fail.
   *
   * A failed upload genuinely cannot be retried from here: the scratch file is gone and the bytes only ever
   * existed in the browser that sent them, so the member has to choose the file again.
   */
  retryUnavailableReason: string | null;
}

/** Counts worth a badge: work needing attention now, without paging through the list to find it. */
export interface JobAttentionCounts {
  unfinished: number;
  failed: number;
  /** Failed jobs belonging to the pool rather than to a member — an evacuation or a rebalance that stopped. */
  poolFailed: number;
}

export function listAllJobs(status?: JobStatusFilter): Promise<{ jobs: AdminJob[]; counts: JobAttentionCounts }> {
  return api.get<{ jobs: AdminJob[]; counts: JobAttentionCounts }>(
    status ? `/jobs/all?status=${status}` : '/jobs/all',
  );
}

/**
 * Stops a job.
 *
 * **Cooperative, not an interrupt.** A pass already inside a Drive upload finishes that upload — pg-boss
 * cannot reach into it, and an evacuation cut off mid-write would delete a copy it hadn't finished rebuilding.
 * Cancelling an evacuation also calls off the Drive's departure, so the Drive stays in the pool rather than
 * waiting for the next pass to empty and remove it.
 */
export function cancelJob(id: string): Promise<void> {
  return api.post(`/jobs/${id}/cancel`);
}

/** Starts a failed pool job again, measuring the pool as it is now rather than replaying the failed attempt. */
export function retryJob(id: string): Promise<void> {
  return api.post(`/jobs/${id}/retry`);
}
