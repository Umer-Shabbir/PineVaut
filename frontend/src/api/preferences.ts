// /api/me/preferences (backend/src/routes/me.ts, ARCHITECTURE.md §8; DESIGN.md §4.10).
//
// Under `/api/me` rather than in a group of its own, and that is the security argument for the shape rather
// than a filing decision: nothing under `/api/me` takes a user id, so none of it can be pointed at anybody
// else. A `/api/preferences/:userId` would have had to re-derive that property from an authorization check on
// every verb — the surface ARCHITECTURE.md §5 spent an audit closing on `/api/auth/admin/*`.
//
// Distinct from `api/settings.ts`, which is admin-only household policy. These are one member's own.
import { api } from '@/api/client';
import type { PreferencesResponse } from '@/types/preferences';

export function getPreferences(): Promise<PreferencesResponse> {
  return api.get<PreferencesResponse>('/me/preferences');
}

/**
 * Saves a partial map and gets the whole set back, so the screen renders what the server actually holds
 * rather than what it hoped it saved. Refused as a whole if any value is unacceptable — the server never
 * coerces, so the state shown afterwards is always the state that is in force.
 *
 * `null` is a real value here (`defaultSpace` uses it for "whichever space comes first"), so the map's value
 * type has to admit it rather than treating it as an omission.
 */
export function updatePreferences(changes: Record<string, string | null>): Promise<PreferencesResponse> {
  return api.patch<PreferencesResponse>('/me/preferences', changes);
}

/** Back to the built-in default, which deletes the row rather than writing the default into it. */
export function resetPreference(key: string): Promise<PreferencesResponse> {
  return api.delete<PreferencesResponse>(`/me/preferences/${key}`);
}
