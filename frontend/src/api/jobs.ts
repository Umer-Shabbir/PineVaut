// /api/jobs/* (ARCHITECTURE.md §4 `jobs`, §8) — job status/progress for the UI. Jobs mostly sit
// at 'queued' until the job runner (out of scope, ARCHITECTURE.md §8) exists to process them.
import { api } from '@/api/client';

export type JobStatus = 'queued' | 'active' | 'completed' | 'failed';

export interface Job {
  id: string;
  type: string;
  nodeId: string | null;
  nodeName: string;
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
