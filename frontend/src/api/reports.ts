// /api/reports/* (Architecture.md §8, Design.md §4.12) — admin-only: storage over time.
//
// Nothing here triggers work. Every figure is either sampled by the scheduled housekeeping or derived from
// rows that already exist, so refreshing a chart never costs a Google API call.
import { api } from '@/api/client';
import type { StorageReport } from '@/types/reports';

/** `days` is bounded at a year on the server, which is also how long samples are kept. */
export function getStorageReport(days = 30): Promise<StorageReport> {
  return api.get<StorageReport>(`/reports/storage?days=${days}`);
}
