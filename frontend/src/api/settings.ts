// /api/settings/* and /api/maintenance (ARCHITECTURE.md §8). Admin-only on the server; the routes
// that render these are behind RequireAdmin (App.tsx), which mirrors that gate rather than being it.
import { api } from '@/api/client';
import type { MaintenanceStatus, Setting } from '@/types/settings';

export function listSettings(): Promise<Setting[]> {
  return api.get<{ settings: Setting[] }>('/settings').then((res) => res.settings);
}

/**
 * Saves a partial map and returns the full set back, so the screen renders what the server actually
 * holds rather than what it hoped it saved. Refused as a whole if any value is out of range — the
 * server never clamps, so the number shown afterwards is always the number that is in force.
 */
export function updateSettings(changes: Record<string, number>): Promise<Setting[]> {
  return api.patch<{ settings: Setting[] }>('/settings', changes).then((res) => res.settings);
}

export function resetSetting(key: string): Promise<Setting[]> {
  return api.delete<{ settings: Setting[] }>(`/settings/${key}`).then((res) => res.settings);
}

export function getMaintenanceStatus(): Promise<MaintenanceStatus> {
  return api.get<MaintenanceStatus>('/maintenance');
}

/**
 * Queues one scheduled task now, or all of them when no task is named (ARCHITECTURE.md §8).
 *
 * The work still happens on the queue — this only puts it there, so the answer says what was queued and not
 * what it found. Refused outright when the job runner isn't attached, which is worth showing an admin
 * rather than reporting a success nothing will act on.
 */
export function runMaintenanceTask(task?: string): Promise<string[]> {
  return api.post<{ queued: string[] }>('/maintenance/run', task ? { task } : {}).then((res) => res.queued);
}

/** Starts the restore drill (ARCHITECTURE.md §7, §9 step 9). Refused if one is already running. */
export function startRestoreDrill(): Promise<void> {
  return api.post('/maintenance/restore-drill');
}

/**
 * The recovery file's download URL, used as a plain link rather than fetched.
 *
 * Deliberately not an `api.get`: the response is a binary attachment, and letting the browser navigate to it
 * means the file lands in the download folder with the server's own filename instead of being buffered
 * through JavaScript. `credentials: 'include'` is not needed for a top-level navigation — the session cookie
 * travels with it.
 */
export function metadataBackupUrl(): string {
  return `${import.meta.env.VITE_API_BASE_URL ?? '/api'}/maintenance/backup`;
}
